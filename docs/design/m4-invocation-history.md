# Zelith 設計: M4 実行履歴の保存と再表示

_OhataKenji_
_Last update: 2026/10/31_
_Status: 過去の仕様。現行の設計は [overview](./overview.md) を参照。_

履歴の入力とビルド結果はDBから表示し、詳細は保存したイベントから読む。
受信の扱いは[正常受信](#正常受信)、詳細表示は[詳細の読込](#詳細の読込)を参照する。

## Goal

一回のBazel呼び出し(**invocation**)を保存し、入力、ビルド結果、ログ、BEP、profileを再表示する([PRD](../prd.md)シナリオ4とM4)。
詳細fileが欠けても、DBの入力とビルド結果を維持する。

### Non Goals

- 自動修復、未完了invocationの復旧
- 容量監視、自動整理、共有、同期、export、invocation同士のdiff
- profile parserの変更、cloud保存、remote execution

## Overview

Bazelは入力、時刻、結果をBuild Event Protocol(**BEP**)のイベントとして報告する。
アプリや端末が起動したBazelは、Zelith内のBuild Event Service(**BES**) receiverへ送る。
保存と表示は同じinvocation IDを使い、起動元を分類しない。
receiverはBEPの入力、時刻、build exitをDBへ保存し、ログを含むイベントをfileへ書く。
一覧、結果表示、所要時間、集計用データはapplicationがDBの事実から組み立てる。

```mermaid
flowchart LR
    BAZEL["Bazel"] --> BES["共通BES receiver"]
    BES --> DB[("workspace / invocation")]
    BES --> EVENTS["ログ込みevent file"]
    DB --> VIEW["一覧 / 詳細 / Analytics"]
    EVENTS -->|"詳細要求時に一度parse"| VIEW
```

## Detailed Design

### 保存する事実

DBはアプリ全体で一つの `<app data dir>/zelith.db` とする。
WAL、`synchronous=FULL`、foreign keyを有効にし、`PRAGMA user_version` で管理する。
初回アクセス時に [v3〜v5 から v6 へ自動移行](./database-migration.md)する。
表は次の2つだけとする。

```text
workspace(id TEXT NOT NULL PRIMARY KEY, canonical_path BLOB NOT NULL UNIQUE, repo_url TEXT, root_relpath TEXT)
invocation(
  id TEXT NOT NULL PRIMARY KEY,
  workspace_id TEXT REFERENCES workspace(id),
  cmd TEXT, target_pattern TEXT,
  started_at_ms INTEGER, finished_at_ms INTEGER, exit_code INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  received_complete INTEGER NOT NULL DEFAULT 0 CHECK(received_complete IN (0, 1)),
  spawn_cache_hits INTEGER, spawn_total INTEGER, analysis_ms INTEGER, execution_ms INTEGER,
  failed_test_count INTEGER
)
```

workspaceは可能ならcanonicalizeしたpathで照合し、不可能ならBEPの絶対pathを使う。
invocationの入力と時刻はBEPで観測するまでNULLとする。
`attempt` は現在の受信回、`received_complete` は最後のイベントと正常EOFを確認し保存した事実である。
`failed_test_count` は TestSummary が FAILED または TIMEOUT のテストをラベルと構成 ID の組ごとに数える。移行前の記録では NULL とする。

成功表示や所要時間、画面へ返すデータ(**DTO**)、イベント本体はSQLへ保存しない。
indexは `workspace(repo_url)` と `invocation(workspace_id, started_at_ms DESC, id)` とする。

#### 起動と履歴の作成

起動時はランダムなinvocation IDをBazelへ渡す。
`build`、`test`、`run` と、探索用を含む `query`、`cquery`、`aquery` は同じ起動経路を通る。
受信先と ID は通常の Bazel オプションとして渡す。`info` と `mod` はこの経路を通らない。
履歴と保存先はBESが作り、Consoleの入力はメモリだけに保持する。
`query` の開始イベントに UUID や workspace がない場合、受信側はストリームの ID と canonical command line の workspace を使う。
保存障害はBES受信時に検出し、Bazelも非ゼロで終了する場合がある。

### event fileと受信

保存先は `<app data dir>/invocations/<invocation_id>/attempt/<number>/bep.binpb.zst` とする。

マスク処理は Bazel が生成する BEP を対象とする。他のクライアントが独自の形式で送る値のマスクは保証しない。
`OptionsParsed` では、値付きオプションを `--name=value` の 1 要素として扱う。
構造化オプションは `option_name` と `option_value` で判定する。
`original` の起動オプションは `combined_form` しかない場合にも対応する。

受信側はイベントごとに、次の項目のうち存在するものをすべて `<REDACTED>` に置き換える。
処理後の同じイベントから SQLite に記録する項目を取り出し、BEP ファイルに保存する。

- `Started.options_description` の原文
- `UnstructuredCommandLine.args` の引数全体
- `StructuredCommandLine` のラベルまたはイベント ID のラベルが `tool` の場合、全セクション
- `BuildMetadata` と `WorkspaceStatus` の `EXPLICIT_COMMAND_LINE` の値
- `OptionsParsed` と構造化コマンドラインの環境変数オプションの値、`ExecRequest` の環境変数の値
- 認証ヘッダーや秘密鍵のパスなど、既知の認証オプションの値

既知の接続先や Git リポジトリの URL はユーザー情報をマスクする。
マスクした URL は `url` クレートの正規化でホスト名の大文字や既定のポート番号などの表記が変わる。
Git の `user@host:path` 形式ではユーザー名だけを隠す。
認証情報の範囲が曖昧な値と、`@` を含む `--module_mirrors` は値全体を隠す。
URL のクエリとフラグメント、取得イベントの `id.fetch.url` と親の `children[].fetch.url` はマスク対象に含めない。

部分保存でも、保存するすべてのイベントをマスク処理後に再エンコードする。
そのため、Zelith が同梱する Bazel の BEP 定義にないフィールドは残らない。

Re-run は `explicitCmdLine` から前回の `--invocation_id` を除いて Run ダイアログの入力欄に入れる。起動オプションは復元しない。
Run ダイアログは、オプションと引数の入力欄に `<REDACTED>` が残っている間だけ、欄の上に警告を表示する。警告が出ていても実行できる。
`--test_env=NAME=<REDACTED>` を編集せずに実行すると、Bazel には `<REDACTED>` という文字列が渡る。
マスク済みのヘッダーや URL は、実行前に値を入れ直すかオプションを削除する必要がある。
たとえば `--remote_cache=https://<REDACTED>@cache.example` をそのまま渡すと、Bazel 8.7.0 と 9.3.1 は異常終了する。

BuildEvent を length-delimited protobuf で順に書き、Progress の stdout/stderr もそのまま残す。
ログはevent内に一度だけ保存し、`log.txt` や `bep.json` は作らない。
任意の `profile.json.gz` も同じattemptに保存し、DBが選ぶ現在のattemptの受信完了後だけ読む。
完了済みの再送では成果物を書き換えない。取り込み条件は[M2](./m2-invocation-detail.md)に従う。
端末出力はConsole表示用の一時file `terminal.log` へ書き、永続化しない。履歴のログ表示はevent内のProgressから復元する。

### 正常受信

**EOF**は、この接続での送信終了を示す。
受取確認を**ACK**と呼ぶ。

`received_complete=1` にするには、最後のBEPイベントを示す `last_message` も必要である。
last_messageがなければ、正常EOFをACKしても `received_complete=0` とする。

| 報告          | 意味                  |
| ------------- | --------------------- |
| BuildFinished | ビルド終了とexit code |
| last_message  | BEPの最後のイベント   |
| EOF           | この接続での送信終了  |

BuildFinishedがなければビルド結果は不明である。

### 保存通知

Started または query の workspace 判明時に受信中の行を保存し、受信を閉じるときはイベントファイルを flush して確定または部分保存する。
BES は workspace に属する保存をコミットした後だけ、一意な invocation ID を持つ `invocations-changed` を送る。行の概要が同じでも、部分保存や確定で成果物が変わるため通知する。
完了済みの再送は保存通知を出さず ACK できる。プロセス診断による同名の通知には payload がない。

### 失敗と再送

| 状態                         | 受信動作                                                |
| ---------------------------- | ------------------------------------------------------- |
| 未確定invocationの再送       | 新しいattemptへ番号1から全部送る                        |
| 受信確定済みinvocationの再送 | 保存を繰り返さずACKする。末尾だけの再送も受け付ける     |
| fileやDBの失敗               | ACKしない                                               |
| 切断やidle期限切れ           | 可能な範囲を保存するがACKしない。次の接続の全送に委ねる |

古いattemptからの更新が拒否された場合もACKしない。
接続内の受信番号は連続昇順とする。
同じIDの既知のworkspaceや入力と矛盾する報告は拒否する。
途中更新と確定はすべて現在のattemptを確認し、古い接続が新しい記録を変更することを防ぐ。

lifecycle unaryはBEPとは別の通知APIであり、保存せず成功応答だけを返す。

### 詳細の読込

`get_invocation` は、DBのworkspace所属を確認して現在のattemptのfileを一度だけ逐次parseする。
同じ走査でBEPの表示データとログを組み立て、全イベントや全ログをメモリへためない。
Progressのログはstderr、stdoutの順に取り込む。
任意のprofileは `prepare_invocation_timing` でワンショットURLを発行して読む。

#### 解析処理

一つのイベントを長さ付きで格納した単位を**frame**と呼ぶ。

詳細と profile は要求ごとに独立して読み取り、各解析量の上限を守る。
解析結果のfile、永続cache、offset表は作らない。

#### 読めない場合

file欠損、読込失敗、解析失敗は該当sectionへ表示する。
読めた部分を返す場合も不完全と示す。
DBの入力やビルド結果は維持する。

### 履歴とlive process

一覧はworkspaceが判明したinvocationをBEP開始時刻の新しい順に返す。
未観測の入力や時刻は表示でも不明のままにする。
成功はBuildFinishedのexit、所要時間はBEP開始終了時刻から求める。
子processのexitや停止操作からビルド結果を補わない。

`bazel run` のプログラムは、ビルド結果の送信後も動き続ける場合がある。
Console、stdin、停止はCoreがメモリで保持するlive processを使う。
履歴が確定してもその操作を続けられる。

実行終了と出力の取得完了後、Console を解放する。
表示中なら同じ invocation の BEP 結果に切り替え、別画面の選択は変えない。

履歴がまだ一覧に出ない間も、live processからConsoleを開ける。
再起動後の以前のprocessへのsignal送信は行わない。

### DB障害

未対応の DB は、保存した記録・スキーマ・版番号を変更せずに拒否する。
SQLite が確定済みの変更を WAL から DB 本体へ反映することがあるため、ファイルのバイト列や補助ファイルの有無は変わり得る。
自動削除、再作成、fileからの履歴復元は行わない。
DBがなくWAL/SHMの補助file(sidecar)だけ残る場合も初期化しない。

破損、permission、disk full、新しすぎるschema、busyは区別する。
DBを利用できなくても、生存するprocessのstopは維持する。

過去attemptや孤児fileの自動整理も行わない。

## Security and Privacy

UUIDと正整数だけを保存先名に使う。
保存領域は所有者を確認し、dirfdとnofollowでsymlinkと特殊fileを拒否する。
dirは0700、新規DBとevent fileは0600とする。
SQLはbound parameter、UIはtext表示を使う。
入力と成果物はlocalに保存し、公開fixtureへ秘密値を含めない。
Bazelの通信設定とアプリ起動時のBES上書きは[overview](./overview.md#privacy-concerns)に従う。

## Test Plan

### 保存と再表示

- 同じBEPから同じDB事実、詳細、DTO、Analyticsが得られること。
- ログ込みeventだけを保存し、一度の走査でBEPとUnicode末尾ログを返すこと。
- データの省略、巨大frame、欠損、不完全なfileが一覧と集計を変えないこと。
- BEP結果確定後もプログラムのstdinとstopが動き、process終了だけでは結果を補完しないこと。

### 失敗と安全性

- 全送retry、確定済み再送を確認する。
- 並行attemptで古い接続が更新できず、file/DB失敗時にACKしないこと。
- 保存先の権限、symlink、特殊file、非対応schemaの非破壊拒否を確認する。
