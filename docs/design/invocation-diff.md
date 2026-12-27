# Zelith 設計: 二回の invocation の diff

_Devin_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

二件の invocation を並べ、記録済みの条件と結果の違いを項目ごとに確認できる。
差がないことと、差を判定できないことを区別して表示する。

### Non Goals

- 差の原因推定と、取るべき action の提示
- cache miss の原因の断定
- target/test の結果を configuration 単位で対応付けること
- phase/profile の比較と、コンソールログの diff
- Git の状態や commit など、比較のための追加収集
- 実装の細部はコードレビューで扱う

## Background

- SQLite の record が command、ターゲットパターンまたはクエリ式、開始終了時刻、exit code を持つ。[Build Event Protocol (**BEP**)](https://bazel.build/remote/bep) に従って、保存したビルドイベントから options、command line、target/test を読み取る([M4](./m4-invocation-history.md)、[detail.rs](../../src-tauri/src/detail.rs)、[types.ts](../../src/lib/types.ts))。これは [PRD](../prd.md) が次版に挙げる「二回のinvocationを選ぶdiff」への提案である。
- `get_invocation` は `record` と状態付きの `log`、`bep`(ok、incomplete、missing、parse_error、read_error)を返す([session.ts](../../src/lib/session.ts)、[lib.rs](../../src-tauri/src/lib.rs))。`InvocationView` は All、Targets、Details、Logs、Timing の表示切替を既に持つ([InvocationView.svelte](../../src/lib/InvocationView.svelte))。
- 先行例の BuildBuddy は compare view で command line と startup options を facet として並べ([compare_invocations.tsx](https://github.com/buildbuddy-io/buildbuddy/blob/0ca572258f0eecd479a7a4df644ccdbae4c94cca/app/compare/compare_invocations.tsx))、項目内の文字列差分に diff-match-patch を使う([diff.tsx](https://github.com/buildbuddy-io/buildbuddy/blob/0ca572258f0eecd479a7a4df644ccdbae4c94cca/app/util/diff.tsx))。

## Overview

Invocations の Compare タブでは、選択中の invocation を左に表示する。
右の比較相手は、[左の実行元と同じリポジトリ](./workspace-model.md#compare) から選ぶ。絞り込み条件や一覧の100件制限は適用しない。
例えば二つの worktree の同じ Bazel ルートで同じテストを実行した場合、どちらで成功したかにかかわらず、直前の成功を使う。

## Detailed Design

### 比較相手の選択

- **自動選択**。右 ID が未指定なら、左と [Bazel ルートの相対パス](./workspace-model.md#compare)、コマンド、引数が完全に一致し、左より前に開始した成功記録（終了コード 0）を探す。実行中のものを除き、開始時刻が最も新しい一件を使う。相対パスが不明なら不明な記録だけを探す。左のコマンド、引数、開始時刻が不明な場合や候補がない場合は、右を空欄にする。
- **手動選択**。候補には開いているリポジトリの Recent を使う。候補にない実行は ID を入力して Enter で確定する。Bazel ルートが異なっても不明でも選べる。左と同じ ID も指定できる。
- **復元**。移動先に右 ID があれば手動選択と同じ条件で再確認する。読み込めない場合は右側にエラーを表示し、別の相手を自動選択しない。

`ComparisonPanel` は左の詳細を再利用し、`get_comparison({ workspace, leftId, rightId })` で右の詳細を取得する。
SQLite は一つの問い合わせで、左右の記録が現在の閲覧範囲にあることと、自動選択の場合は右が選択条件を満たすことを確認する。
`rightId` が `null` なら自動選択し、該当なしの場合だけ `null` を返す。

### 比較項目

列見出しに左右の invocation ID を表示する。コマンド、引数、作業場所、開始日時と実行結果は同じ表に残す。
Command options、Startup options、Execution log は最初は閉じておき、それぞれ独立して開閉できる。
オプションに既知の差分があれば、閉じていても見出しに Changed と表示する。

| 項目                      | 値の由来                                                         |
| ------------------------- | ---------------------------------------------------------------- |
| Workspace                 | `record.workspace`                                               |
| Spawn cache hits          | cache hit 数と全 spawn 数                                        |
| Tests                     | ビルドイベントにテスト結果がある場合の成功数と失敗一覧           |
| Invocation ID             | `record.id`                                                      |
| Command                   | `record.cmd`                                                     |
| Command arguments         | `record.commandArguments`                                        |
| Exit code                 | `record.exitCode`                                                |
| Start date                | `record.startedAt`                                               |
| Duration                  | `record.finishedAt − record.startedAt`(両端が記録され非負のとき) |
| Explicit command options  | `bep.options.explicitCmdLine`                                    |
| Effective command options | `bep.options.cmdLine`                                            |
| Explicit startup options  | `bep.options.explicitStartupOptions`                             |
| Effective startup options | `bep.options.startupOptions`                                     |

`originalCommandLine` と `canonicalCommandLine` は上の options 配列とは別の文字列で、対応する facet がないため行に出さない。

### 表示と欠損

- 表は項目名、左、右の三列で、値が変わった行全体を強調する。既知の値どうしには BuildBuddy と同じ diff-match-patch で項目内の文字列 diff を示し、正規化はしない。options は一引数一行で順序と重複を保つ。
- 等価は raw な値で比較し、map 化や sort などの正規化はしない。delta や増減率は出さず、duration も左右に並べるだけとする。
- 値がない項目は「Not recorded」と表示し、その行の比較は unknown とする。空の options 配列は既知の空として扱う。
- ビルドイベントのセクションが `ok` 以外のときは options 由来の行を比較不可とし、セクションの状態を併記する(record 由来の行は独立して比較する)。右側の request 全体の失敗は右側の error であり、欠損項目を捏造しない。

### Execution log

両方の invocation が確定し、Execution log を開いたときだけ、保存済みの [compact execution log](https://bazel.build/remote/cache-remote#comparing-the-execution-logs) を読み込む。
Rust は [Bazel 9.3.1 の ExecLogEntry](../../src-tauri/proto/bazel/src/main/protobuf/spawn.proto) が定義する全 9 種類のレコードを、全フィールドを含む 1 行ずつの JSON に変換する。
ログ内の数値 ID とその参照は、同じ内容なら左右で同じ番号になるように振り直す。入力の一覧は参照先に一度だけ記録し、各 spawn には展開しない。
重複と配列内の順序を保つ。invocation ID、時刻、環境変数の値も差分に含む。

引数が変わっても同じ出力を作る spawn を比較できるように、[Bazel の execlog:parser](https://github.com/bazelbuild/bazel/blob/fee2bf2d1c14bc2096068a4d46f1842472092044/src/tools/execlog/src/main/java/com/google/devtools/build/execlog/ExecLogParser.java) と同じく、出力予定のパスのうち辞書順で最初のものをキーにする。
左右のログをそれぞれこのキーで並べる。キーがないレコードは先頭にまとめ、同じキーのレコードと同様に JSON の辞書順で並べる。

変更行とその前後 3 行を残し、左右に共通する残りの区間を `…` で示す。重なる範囲は一度だけ表示する。Compare は既存の文字列 diff で変更箇所を強調する。
片側の展開後のサイズが 64 MiB、1 レコードが 4 MiB、または省略前の JSON が 4 MiB を超えると比較を中止する。ログを読み込めない場合も他の項目は比較できる。

### 状態と寿命

- 詳細タブを変えると、[現在の移動先](./navigation.md) にタブと左の invocation ID、実行元の Workspace を記録する。別の行を開くと All から始める。
- 自動選択でも手動入力でも、右の読込に初めて成功した時点で現在の移動先に右 ID を記録する。別の右 ID の読込に成功したら移動先を追加する。失敗と同じ ID の再読込では履歴を変えない。
- 「戻る」「進む」で詳細タブと左右の ID を復元する。右の入力値、record、ビルドイベント、loading、error は Compare 表示を離れると破棄する。同じ組に戻っても移動前の応答は捨てる。
- 左の detail が選択中の ID と一致し、loading でも error でもないときだけ diff を計算する。それ以外は既存の loading、error、待機表示を使う。active と分かる invocation が左右のどちらかにあるときは、完了まで比較できない旨を既存の known-active 情報で示す。polling や網羅的な完了判定はしない。

## Alternatives Considered

直近の履歴だけで自動選択すると、別のコマンドを100回実行するだけで比較相手を見失う。
右 ID だけを読み直すと、タブを離れている間に左の記録が閲覧範囲から外れても気づけない。

## Caveats

並べた差は記録された値の違いであり、原因や実行環境の同一性は分からない。projection にない項目(Host、Git、cache など)の差は推測しない。

## Security Concerns

- ID は既存の UUID 検証と workspace 確認を通り、表示は text のみで shell 実行や外部 URL を増やさない。
- options には秘密情報が含まれ得る。値は local に留め、log や telemetry に出さない。

## Privacy Concerns

- 比較は local の保存済みデータの読取だけで、新しい外部送信を増やさない([overview](./overview.md#privacy-concerns)の既存方針を維持する)。
- この文書は公開リポジトリに置くため、機微情報を含めない。

## Test Plan

- 行の対応と等価: 各項目の mapping、配列の順序と重複、欠損と空、duration の負と零、raw な値での比較を確認する。
- 自動選択と復元: 実行元をまたいで直近100件より古い成功を選べることと、ルート不明と Git ルート直下が区別されることを確認する。別のルートとの組を復元し、片方が閲覧範囲から外れた場合は復元できないことを確認する。
- 右 ID フォーム: Enter 確定で keystroke ごとの読込がなく左の選択が維持されること、同一 ID でも比較できること、busy、未知、不正で inline error になり再 submit できることを確認する。
- 移動履歴: 同じ左に対して右を二度選び、画面と Workspace をまたいで戻る。先に選んだ組と後に選んだ組を往復できることを確認する。
- 状態の安全性: 左の切替、workspace 切替、Compare 離脱、遅れた応答で右側が消えて古い値を出さないこと、左の読込中は submit が無効なことを確認する。
- UI: キーボードでの左右操作と、長い options 文字列が既存 styling で読めることを確認する。
