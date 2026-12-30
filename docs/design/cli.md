# Zelith CLI 設計

_Codex_
_Last update: 2026/12/30_
_Status: PoC_

## Goal

AI エージェントが Bash から Zelith の保存記録を調べ、根拠にした画面をユーザーに見せる。
**GUI と同じデータを JSON でたどり、必要なときだけ保存済みの BEP や execution log を直接読む。**

### Non Goals

実行中のプロセス、Console、メモリ上の診断は GUI が扱う。Modules、Targets、Query の調査には Bazel CLI を使う。

## Background

[GUI](../../src/lib/pages.ts) では Analytics の日付を選ぶと、その日の Invocations が開く。行を選ぶと詳細が開く。
[Destination](../../src/lib/navigation.ts) が Workspace、画面、絞り込み条件、選択した実行とタブを表す。
CLI はこの移動先を URI にして返す。エージェントは次のコマンドに URI を渡せば、同じ条件で調査を続けられる。

## Overview

```mermaid
flowchart LR
  G[GUI 操作] --> D[Destination]
  C[CLI 引数または URI] --> D
  D --> R[Rust の読み取り処理]
  R --> V[GUI 表示]
  R --> J[list / view で JSON]
  R --> F[raw で保存ファイル]
  O[open URI] --> G
```

CLI は呼び出し間で状態を持たない。GUI と共有するのは移動先の規則と [Rust の読み取り処理](../../src-tauri/src/store/database.rs)。
`open` だけが GUI を使う。現在位置と「戻る」「進む」は [GUI の Session](../../src/lib/session.ts) が管理する。

### PoC を試す

[開発環境](../development.md)を用意し、リポジトリのルートで実行する。GUI と CLI は同じ実行ファイルに入っている。

```bash
pnpm install --frozen-lockfile
pnpm build
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
export PATH="$PWD/src-tauri/target/debug:$PATH"
zelith workspaces list
```

既存の Zelith の保存先を使う。初回は引数なしで `zelith` を起動し、GUI に実行記録を残す。
以下の例では `/repo/app` を一覧にあるパスに置き換える。

### 失敗した `bazel test` の出力を確認する

```bash
set -eo pipefail

ws=$(zelith workspaces list | jq -er '.workspaces[] | select(.path == "/repo/app") | .id')

# Analytics で直近の該当日を選ぶ。
day=$(zelith analytics view --workspace "$ws" --command test --result failed |
  jq -er '[.days[] | select(.count > 0)] | last | .invocationsUri')

# その日の一覧で先頭の実行を選び、ログ末尾だけをエージェントに渡す。
run=$(zelith invocations list "$day" | jq -er '.rows[0].uri')
zelith invocations view "$run" --tab logs |
  jq '{status: .log.status, tail: .log.data[-2000:]}'

# 同じ実行の Logs タブをユーザーに見せる。
zelith open "$run" --tab logs
```

日別の件数は該当する全件を数える。一覧は [GUI と同じ新着 100 件](../../src-tauri/src/store/database.rs)まで。
単日のときだけ、その中で[所要時間の長い順](../../src/lib/invocation.ts)に並べる。上の例では表示範囲で最も時間がかかった実行を選んでいる。

### 保存したイベントやアクションを調べる

同じ `$run` を使って保存ファイルをパイプに流す。以下は Bazel のスキーマを登録した `unpb` を使う例。

```bash
# BEP からテストのラベルと結果を読む。
zelith invocations raw "$run" bep |
  zstd -dc | unpb -f id.test_summary.label,test_summary.overall_status

# compact execution log で終了コードが 0 以外の spawn を探す。
zelith invocations raw "$run" execution-log |
  zstd -dc | unpb -f spawn.mnemonic,spawn.status,spawn.exit_code |
  jq -c 'select((.spawn.exitCode // 0) != 0)'
```

## Detailed Design

### コマンド

```text
zelith workspaces list
zelith analytics view   --workspace UUID [条件] [--breakdown result|workspace]
zelith invocations list --workspace UUID [条件]
zelith invocations view ID --workspace UUID [詳細の選択]
zelith invocations raw  ID <bep|execution-log> --workspace UUID
zelith open URI [詳細の選択]
```

`--workspace UUID` は GUI の [Workspace](./workspace-model.md) フィルターで 1 件を選ぶ操作に対応する。
現在のディレクトリや GUI の選択から推測しない。ID が分かっている実行は新着 100 件の外でも直接指定できる。

URI があれば集計、一覧、詳細、`raw` の対象としてそのまま渡す。実行 ID、`--workspace`、絞り込み条件との二重指定はエラー。
`invocations view` と `open` では、詳細 URI のタブ、テストログ、比較相手を上書きできる。

### JSON でたどる範囲

`list` と `view` は、GUI に渡している Rust の値に移動先の URI を付けて JSON で標準出力に返す。
既存のフィールド名や欠損・部分取得を示す `status` を保ち、必要な項目の抽出は `jq` に任せる。

| 操作               | 既存のデータ                                                                                         | 移動先                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `workspaces list`  | `workspaces[]` に [Workspace](../../src-tauri/src/store/analytics.rs) の `id`、`path`、`rootRelpath` | 選んだ ID を `--workspace` に渡す                   |
| `analytics view`   | [Analytics](../../src/lib/analytics.ts) の日付昇順の `days[]` とランキング                           | 件数のある日の `days[].invocationsUri` は当日の一覧 |
| `invocations list` | `rows[].record` に [InvocationRecord](../../src-tauri/src/store/database.rs)                         | `rows[].uri` は一覧条件を引き継いだ詳細             |
| `invocations view` | [InvocationDetail](../../src-tauri/src/detail.rs) の `record`、`bep`、`artifacts`、`log`             | `.uri` は選んだ実行とタブ                           |

集計と一覧も現在の移動先を `.uri` に返す。
一覧が 100 件に達したら「新着 100 件を表示。さらに古い記録がある可能性があります」と標準エラーに出す。総件数を数える問い合わせは増やさない。

### GUI と共有する操作

[Invocations と Analytics の条件](../../src/lib/InvocationFilters.svelte)は `--start`、`--end`、`--root-relpath`、`--command`、`--result`、`--command-arguments`。
既定は直近 30 日の build / test / run。`--command '*'` は全コマンド。
Result は BEP の結果（`ok`、`failed`、`interrupted`、`unknown`）。プロセスの状態を含む Status は GUI だけで扱う。
Command arguments は一覧と日別集計に完全一致で適用し、ランキングには適用しない。

- [Analytics の日付を選ぶ](../../src/lib/session.ts)と、集計条件を引き継ぎ、開始日と終了日を選択日にする。Status は All、詳細は未選択に戻す。`--breakdown` はグラフの内訳だけを変える。
- 一覧の行を選ぶと [All タブ](../../src/lib/InvocationView.svelte)を開く。ID から直接開く場合も Workspace を固定し、必要に応じて GUI の検索と同じようにコマンドや期間を合わせる。
- `--tab` は `all`、`targets`、`artifacts`、`details`、`logs`、`timing`、`compare`。通常の詳細は一度取得し、指定したタブで使う部分だけを返す。Timing の表示は GUI に任せる。
- [テストログ](../../src/lib/invocation/TargetsPanel.svelte)は All と Targets で `--test-log LABEL [--configuration ID]` を使う。[Compare](./invocation-diff.md) は `--compare-with ID`、URI で確定済みの相手、直前の成功記録の順で選ぶ。テストの選択と確定した比較相手は同じ実行の URI に残す。

### 保存ファイルを直接読む

`raw` は DB の同じ行で Workspace ID と現在の `attempt` を確認する。[既存のファイル検査](../../src-tauri/src/store/database.rs)を通ったファイルから標準出力へ、圧縮したままバイト列をコピーする。
詳細の JSON 化、解凍、protobuf の解析は行わない。ファイルの種類は次の 2 つに限る。

| 指定            | 保存ファイル              | 内容                                                                                                                                          |
| --------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `bep`           | `bep.binpb.zst`           | [保存時に一部をマスク](../../src-tauri/src/store/redact.rs)した BuildEvent 列。受信未完了なら標準エラーで知らせる。末尾が欠けている場合がある |
| `execution-log` | `execution_log.binpb.zst` | [受信完了後に読めるコピー](../../src-tauri/src/store/events.rs)。保存されていない場合もある                                                   |

Logs タブは BEP の出力を表示する。compact execution log は別のファイル。
ファイルがなければエラーを返す。過去の `attempt` は探さない。標準出力が端末ならバイナリの出力を断る。

### GUI で開く

```text
zelith://local/workspaces/<workspaceId>/invocations/<invocationId>?start=2026-12-01&end=2026-12-01&command=test&result=failed&tab=logs
```

[`open`](../../src-tauri/src/cli/open.rs) は集計・一覧・詳細の URI を検証し、`--tab` などの指定を反映する。
起動中の GUI にはユーザー専用の保存ディレクトリ内の Unix ソケットで URI を渡す。待ち受けていなければ同じ実行ファイルを URI 付きで起動する。
PoC では OS に URI スキームを登録しない。送信またはプロセス起動で成功とし、画面表示の完了は待たない。

GUI は未処理の URI を最新の 1 件だけ保持する。受け取り時に再検証し、Workspace ID を保存済みのパスに解決して [1 件の移動先](./navigation.md)を開く。
Bazel の実行先として未登録の Workspace では、Invocations と Analytics を表示する。

## Alternatives Considered

起動中の GUI に問い合わせると、その起動状態と通信に依存する。保存記録は GUI と CLI から同じ Rust の処理で読む。
保存先のパスを渡す案では呼び出し元がファイルを開き直す。`raw` なら [検査したファイル](../../src-tauri/src/securefs.rs)を直接読め、保存先の構造を CLI に公開せずに済む。

## Caveats

URI は条件と選択を固定する。記録の更新や日付の変化で結果は変わる。期間を固定するには両端を明示する。
該当行が 0 件なら成功。指定の誤り、不明な ID、読み取りや GUI への引き渡しの失敗は標準エラーに出し、非ゼロで終了する。

## Security Concerns

CLI は [既存の DB](../../src-tauri/src/store/database.rs) を読み取り専用で開く。DB 本体の作成・移行、権限変更、Workspace の登録、Bazel の探索は行わない。GUI が書き込み中でも確定した履歴を読めるよう、SQLite による `-wal` と `-shm` の管理は通常どおり許す。
起点のパスとフィルターの ID は同じ Workspace 行から得る。詳細とファイルは `invocation.workspace_id` を照合する。
Compare の右側だけは同じリポジトリの別の Workspace も対象になる。

## Privacy Concerns

[execution log の引数や環境変数には秘密情報が残り得る](../security.md)。必要な項目だけを抽出する。
URI にログ本文や保存先を含めない。`--command-arguments` で明示した条件は URI に残る。

## Test Plan

1. 同じ DB と時刻で、GUI の状態や作業ディレクトリを変えても結果が一致することを確かめる。未作成・旧版の DB や不正な権限を読み取り時に変更しない。
2. [GUI](../../tests/session.test.ts) と冒頭の例で日付、行、タブを照合する。同日の該当件数が 101 件で最古の実行が最長のとき、集計は 101 件、一覧は新着 100 件になることを確認する。
3. 各 URI を別プロセスで読み直す。GUI の起動中と終了中に `open` し、条件、選択した実行、テストログ、比較相手が復元されることを確認する。
4. `raw` の出力を保存ファイルとバイト単位で照合する。未完了、欠損、別の Workspace、リンクに差し替えたファイルも試す。

[TLA+ モデル](../../specs/CliHistory.tla)では Workspace の範囲と GUI への受け渡しを検証する。GUI の `zelith::operations` に引数、URI、取得内容は記録しない。
