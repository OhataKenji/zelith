# Zelith 設計: Bazel の execution log の保存

_Codex_
_Last update: 2026/12/26_
_Status: Approved_
_Reviewer: Devin CLI / SWE-2.1 Max_

## Goal

順に実行したビルドの execution log を実行ごとに残す。
次のビルドが元ファイルを上書きした後も、キャッシュミスの原因を調べるために実行条件を比較できるようにする。

### Non Goals

- ワークスペースをまたぐ場合も含め、並行ビルドのログをすべて保存すること
- ワークスペース単位でのログの一括削除
- Zelith から Bazel の設定を変更すること
- リモートのログの取得、手動インポート、compact 形式以外のログの保存
- Invocation Detail の画面設計、Compare で同じ処理を対応付ける方法

## Background

Bazel コマンドの 1 回の実行を **invocation** と呼ぶ。
Zelith はローカルの **Build Event Service（BES）** で [**Build Event Protocol（BEP）**](https://bazel.build/remote/bep) のイベントを受信し、invocation ごとに履歴を作る。

Bazel がビルド中にコマンドの実行を依頼する単位を **spawn** と呼ぶ。
現在の [Compare](./invocation-diff.md) では、BEP の集計値からキャッシュにヒットした spawn の件数が分かる。
ヒット数が減ったとき、どの spawn の入力や実行条件が変わったかは集計値から分からない。

Bazel の **execution log** には、spawn ごとに入力ファイルのダイジェスト、引数、環境変数、キャッシュのヒット有無などが記録される。
**compact 形式**は、複数の spawn で入力情報を共有し、Zstandard で圧縮する形式である。
[Bazel の調査手順](https://bazel.build/remote/cache-remote)では、2 回のビルドのログを比較する。
同じ出力先を使い回すと、調査を始める頃には前回のログが失われている。

## Overview

利用者はログを残したいワークスペースで一度だけ、Bazel の出力先に Zelith 専用のパスを指定する。
GUI と CLI で同じ設定を使い、他の用途で出力したログは取り込まない。

Zelith は execution log を BEP、プロファイルと同じ受信回のディレクトリに保存する。
履歴の閲覧範囲と受信完了の判定には、プロファイルと同じ仕組みを使う。

設定した全ワークスペースで Bazel の元ファイルを 1 つ共有する。
次のビルドが上書きする前にコピーを終えるため、Zelith はコピー後に受信確認を返す。
コピーに失敗しても BEP の記録は続ける。

引数や環境変数の変化を調べられるように、圧縮された原文をそのまま残す。
認証情報も残り得るため、設定時にリスクとログだけを削除する方法を示す。

```mermaid
flowchart LR
    B["Bazel"] -->|"ビルドイベント"| R["ローカル BES"]
    B -->|"ビルドごとに上書き"| F["共通の current.binpb.zst"]
    R -->|"専用パスと一致"| C["コピーして実行 ID を照合"]
    F --> C
    subgraph D["同じ受信回のディレクトリ"]
        E["bep.binpb.zst"]
        P["profile.json.gz"]
        L["execution_log.binpb.zst"]
    end
    R -->|"既存のマスク処理"| E
    R -->|"既存のコピー処理"| P
    C -->|"一致"| L
```

## Detailed Design

### 保存を始める条件

[Settings](../../src/lib/BesSetup.svelte) で、通常の BES 設定とは別に次の注意書きと [.bazelrc の追記例](https://bazel.build/versions/8.7.0/reference/command-line-reference#flag--execution_log_compact_file)を示す。

> この設定を追加すると、Zelith は実行ごとのログをこの端末に暗号化せずに保存します。
> 引数や環境変数に含まれる認証情報も、詳細や比較を開くと表示されます。
> 同じ Git 取得 URL を持つ別のワークスペースからも読めます。
> 設定を外してもログは残ります。実行記録のフォルダを共有する前に、ログの内容を確認してください。

```bazelrc
build --experimental_build_event_upload_strategy=local
build --bes_upload_mode=wait_for_upload_complete
build "--execution_log_compact_file=<アプリデータの絶対パス>/execution-logs/current.binpb.zst"
```

Zelith はアプリデータ内に `execution-logs/` を作り、Settings の 3 行目に実際の絶対パスを埋め込む。
ここには Bazel が上書きする元ファイルだけを置く。

利用者は対象ワークスペースだけで読む個人用の `.bazelrc` に不足する行を加える。
[GUI](../../src-tauri/src/runner.rs) と [CLI](../../README.md#record-cli-invocations-optional) で設定を共有し、Zelith は出力オプションを追加しない。
全体設定に書くと、保存するつもりのないワークスペースにも適用される。
個人用の絶対パスはリポジトリにコミットしない。

### 受信と保存

[`Receipt::begin`](../../src-tauri/src/store/events.rs#L137-L168) は受信回（**attempt**）ごとに保存先を用意する。
そのディレクトリを使い、1 回の受信につき最大 1 件の execution log を残す。

```text
invocations/<invocation_id>/attempt/<number>/
├── bep.binpb.zst
├── profile.json.gz
├── execution_log.binpb.zst
└── test_logs/
```

1. [`Receipt`](../../src-tauri/src/store/events.rs) は BEP をマスクする前に `BuildToolLogs.log` から `name=execution_log.binpb.zst` の URI を取り出す。
   異なる参照が複数あれば保存を見送る。
2. 新規記録（`Recording`）で最終イベントまで受信し、ストリームが正常に閉じたら `Receipt::finish` で保存する。
   実行元のワークスペースが不明な場合や、受信済みのイベントの再送時には元ファイルを開かない。
   `file://` URI が共通の `execution-logs/current.binpb.zst` を指す場合だけ元ファイルを開く。
   ビルドの成否は問わない。
3. [テストログと同じ手順](../../src-tauri/src/store/events.rs#L533-L558)で、`Recording` が持つディレクトリ内に `execution_log.binpb.zst.tmp` を作り、圧縮データをコピーする。
   コピーの先頭だけを展開し、[`ExecLogEntry.Invocation.id`](https://github.com/bazelbuild/bazel/blob/9.3.1/src/main/protobuf/spawn.proto#L193-L230) を受信中の ID と照合する。
   ID の欠落や不一致、読み取り前後のサイズや更新時刻の変化があれば破棄する。
4. 検証に通った一時ファイルを同じディレクトリ内で `execution_log.binpb.zst` に改名する。
   既存の処理で SQLite に受信完了を記録し、[Bazel に受信確認を返す](../../src-tauri/src/bes.rs)。
   コピーは書き込みトランザクションの開始前に終える。

BEP の受信完了だけでは、ログのコピーが成功したかは分からない。
正式名に直接書くと、[サイズ超過で途中まで書かれたファイル](../../src-tauri/src/store/events.rs#L841-L858)まで読めてしまう。
コピーや検証の失敗時は一時ファイルを、DB 更新失敗時は今回のコピーを削除する。
診断ログには失敗の種類だけを記録する。

### 履歴から読み出す

[`artifact`](../../src-tauri/src/store/database.rs#L510-L518) が許可するファイル名に `execution_log.binpb.zst` を加え、プロファイルと同じく `require_complete = true` とする。
既存の [`attempt_dir`](../../src-tauri/src/store/database.rs#L565-L583) が [History の閲覧範囲](./workspace-model.md#overview)と現在の受信回の完了を確認する。
SQLite のスキーマや問い合わせは変更しない。
ファイルがなくても元ファイルや古い受信回には戻らない。

今回の実装範囲は、保存した圧縮ファイルを開くところまでとする。
今後、Invocation Detail で必要になったときに全体を展開する。
ファイルなし、解析失敗、正常なログで spawn が 0 件の 3 つは区別する。

### Compare

今後、[Compare](./invocation-diff.md) は同じ読み出し処理を 2 件の履歴に使う。
原文の値は対象の spawn の詳細や差分を開いたときだけ表示する。
ログが欠けても BEP の集計値は比較できる。

### 保存を止める、保存したログを消す

保存を止めるには、対象のワークスペースで `--execution_log_compact_file` の指定を外す。
既存のコピーは自動削除しない。

Settings に[アプリデータの場所](../security.md#where-history-is-stored-and-who-can-read-it)と次の手順を示す。
すべてのビルドと Zelith を終了し、アプリデータを起点に次の glob に一致するファイルだけを削除する。

```text
invocations/*/attempt/*/execution_log.binpb.zst
invocations/*/attempt/*/execution_log.binpb.zst.tmp
```

対象は全ワークスペースの全受信回のコピーと、異常終了時に残った一時ファイルである。
BEP、プロファイル、テストログは残る。
最後の元ファイルも不要なら `execution-logs/current.binpb.zst` を別途削除する。

## Alternatives Considered

| 案                                 | 利点                                                   | 採用しない理由                                                                       |
| ---------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| ワークスペースごとに保存先を分ける | 別々に削除でき、他のワークスペースと上書きが競合しない | 設定例の生成、保存、読み出しのすべてでワークスペース ID が必要になる                 |
| 実行ログ専用の履歴を別に作る       | ディレクトリごと削除できる                             | 既存の受信回ディレクトリを使えば保存先の管理を共用でき、削除時だけ glob で絞り込める |
| 任意の出力先から自動保存する       | 既存設定のまま使える                                   | 一時的に出力しただけのログまで無期限に複製する                                       |
| URI だけを保存する                 | コピーが不要になる                                     | 次のビルドで上書きされる                                                             |
| 受信確認後にコピーする             | 待ち時間を減らせる                                     | 次のビルドの開始と競合する                                                           |
| 値をハッシュに置き換える           | 原文を残さず変更を検出できる                           | どの設定値に変わったかを調べられず、短い値は候補から推測できる                       |
| 実行ごとに異なる出力先を指定する   | 並行実行でも競合しない                                 | CLI にも実行ごとの指定やラッパーが必要になる                                         |

## Caveats

- コピー時間が Bazel の待ち時間に加わる。
- 別のワークスペースでも同じ元ファイルを上書きする。例えば A の受信中に B が書き込むと、A のログを残せない場合がある。
- 受信確認を待たない設定やタイムアウト時は、コピー完了前に次のビルドが始まり得る。サイズと更新時刻だけではすべての競合を検出できない。取り違えを検出した場合は保存しない。
- 受信時に検証するのは先頭のメッセージまでとする。後続の破損は読み出し時に判明する。

## Security Concerns

[ローカル BES は送信元を認証しない](../security.md#2-local-build-event-service-bes)。
別のローカルプロセスが任意のパスを通知できる。
ID の照合は取り違えを検出するためのもので、送信者の身元は保証しない。

通知されたパスを直接開かず、[`securefs`](../../src-tauri/src/securefs.rs) でアプリデータから専用ディレクトリをたどり、固定名の元ファイルを非ブロッキングで開く。
リンクをたどらず、開いたファイル記述子で実行ユーザー所有の通常ファイルかつハードリンク数が 1 であることを確認する。
ディレクトリは `0700`、Zelith が作る一時ファイルとコピーは `0600` にする。

保存時の暫定上限は圧縮時 64 MiB、先頭メッセージ 64 KiB とする。
今後、ログ全体を読み出す際の展開量は 512 MiB を上限とする。
実際に読み取ったバイト数と Zstandard の展開に使うメモリを制限し、上限を超えたら処理を打ち切る。

## Privacy Concerns

[BEP のマスク規則](../../src-tauri/src/store/redact.rs)を execution log にも適用すると、`MODE=dev` と `MODE=prod` はともに `MODE=<REDACTED>` になる。
変更後の値まで分かれば、意図しないビルド設定を特定できる。
名前だけでは調査に必要な値と認証情報を確実に区別できないため、専用パスに出力したログは全体を原文のまま保存する。

この判断により、BEP で伏せた値も別ファイルに残り得る。
Zelith の閲覧制限はディスク上のファイルには及ばない。
同じ OS ユーザーで動くプログラムは全件を読める。
受信回のディレクトリを共有すると、マスク済みの BEP と一緒に execution log の原文も渡る。
リリース前に[セキュリティガイド](../security.md#3-storage-and-redaction)へ保存条件、閲覧範囲、削除手順を追記する。

BEP の既存のマスク処理は維持する。
ログの参照を取り出した後、部分受信も含めて BEP の保存前に該当の `BuildToolLogs.log` 項目を取り除く。
出力先のパスは Bazel のコマンドラインにも含まれるため、履歴に残り得る。
Zelith はログを外部に送信せず、内容やパスを診断ログやトレースに出さない。

## Test Plan

macOS で Bazel 8.7.0 と 9.3.1 を使い、指定した出力ファイル名にかかわらず `BuildToolLogs.log` の名前が `execution_log.binpb.zst` になることを確認した。
9.3.1 では検証用 BES を使い、同じ出力先で 2 回続けてビルドした。
両回とも受信確認前にログを末尾まで展開でき、ログの ID は受信中の invocation ID と一致した。
受信確認前に読んだファイルと Bazel 終了後のファイルはバイト単位で一致した。

9.3.1 では空白を含む絶対パスでも URI を元のパスに戻せた。
`--action_env` で渡した `MODE` と調査に無関係なダミーの値はどちらもログに残った。

実装時は以下を検証する。

- GUI と CLI で専用パスの設定を共有し、未設定時や他の出力先では元ファイルを開かない。
- 同じ出力先で `MODE` を変えて 2 回ビルドし、元ファイルを削除しても各履歴から当時の値が読める。
- 受信中断、再送、同じ ID の並行受信、SQLite 更新失敗の各ケースで別の attempt のログを返さない。この条件を [TLA+ の仕様](../../specs/README.md)にも反映する。
- 不正な URI、リンク、所有者違い、ID 不一致、サイズ超過、コピー失敗があっても BEP を保存でき、失敗したログが正式名で残らない。
- ファイルなし、途中で破損したログ、正常な 0 件を区別できる。ログの値がトレースに残らない。
- 異なるワークスペース A、B で順に同じ元ファイルに出力しても、各履歴から当時の値が読める。A の受信時に B の ID を持つログがあれば破棄する。
- 同じ Git 取得 URL の別のワークスペースから実行元のログを読める。閲覧範囲外のログは ID を指定しても読めない。
- 各受信回で BEP、プロファイル、execution log が同じディレクトリにあることを確認する。
- 削除用の glob が A、B の全受信回でコピーと一時ファイルだけに一致する。削除後も BEP とプロファイルを読め、元ファイルからの復元は起きない。
- 実際の大規模ビルドで圧縮サイズ、展開量、受信確認までの追加時間を測り、上限を見直す。
