# Zelith 設計: 二回の invocation の diff

_Devin_
_Last update: 2026/12/19_
_Status: Draft_

## Goal

利用者が二件の invocation を明示的に選び、記録済みの条件と結果の違いを項目ごとに確認できる。
差がないことと、差を判定できないことを区別して表示する。

### Non Goals

- 差の原因推定と、取るべき action の提示
- action と execution log の比較、cache miss の原因説明
- target/test の結果比較。データは保存済みだが、configuration 単位の対応付けが未設計のため初期対象外とする
- phase/profile の比較と、ログの diff
- Git の状態や commit など、比較のための追加収集
- 実装の細部はコードレビューで扱う

## Background

- SQLite の record が command、pattern、開始終了時刻、exit code を持つ。**BEP** (Build Event Protocol) は Bazel が報告するイベント列であり、保存した event file から options、command line、target/test を読み取る([M4](./m4-invocation-history.md)、[detail.rs](../../src-tauri/src/detail.rs)、[types.ts](../../src/lib/types.ts))。これは [PRD](../prd.md) が次版に挙げる「二回のinvocationを選ぶdiff」への提案である。
- `get_invocation` は `record` と状態付きの `log`、`bep`(ok、incomplete、missing、parse_error、read_error)を返す([session.ts](../../src/lib/session.ts)、[lib.rs](../../src-tauri/src/lib.rs))。`InvocationView` は All、Targets、Details、Logs、Timing の表示切替を既に持つ([InvocationView.svelte](../../src/lib/InvocationView.svelte))。
- 先行例の BuildBuddy は compare view で command line と startup options を facet として並べ([compare_invocations.tsx](https://github.com/buildbuddy-io/buildbuddy/blob/0ca572258f0eecd479a7a4df644ccdbae4c94cca/app/compare/compare_invocations.tsx))、項目内の文字列差分に diff-match-patch を使う([diff.tsx](https://github.com/buildbuddy-io/buildbuddy/blob/0ca572258f0eecd479a7a4df644ccdbae4c94cca/app/util/diff.tsx))。

## Overview

比較相手の検索は SQLite、左右の比較は frontend が担当する。項目内の文字列 diff には BuildBuddy と同じ diff-match-patch を使う。

```mermaid
flowchart LR
    LEFT["現在選択中の詳細(左)"] --> ROWS["比較行"]
    AUTO["手動選択なし"] --> PREV["get_previous_success"] --> RIGHT
    INPUT["右 ID(Enter)"] --> IPC["get_invocation"] --> RIGHT["右 record+BEP"] --> ROWS
    ROWS --> PANEL["項目名、左、右"]
```

## Detailed Design

### Compare view

- `InvocationView` の表示ボタン行(All、Targets、Details、Logs、Timing)に `Compare` を足す独立した表示で、All section の描画には含めない。左には現在選択中の invocation の詳細をそのまま使い、比較のために左を再読込しない。

### 右側の ID 入力と読込

- Compare を開くと、左の実行に対して以前選んだ ID を優先する。未選択なら `get_previous_success` が保存済みの全履歴を検索する。
- 自動選択の条件は、左の実行と同じ worktree、コマンド、対象パターンで、開始時刻が左より前、かつ `exitCode === 0` であること。実行中のものを除き、開始時刻が最も新しい1件を返す。候補がなければ手動入力を待つ。
- 手動選択の候補はコマンドパレットと同じ `list_recent_invocations` で取得する。History の絞り込みに関係なく、同じリポジトリの最新100件から左の実行と実行中のものを除く。
- 候補を選ぶか、ID を入力して Enter を押すと、`get_invocation` で右側だけを読み込む。候補にない ID や同じ ID も指定できる。入力中は検索リクエストを送らない。
- 読込中は入力を無効にする。取得に失敗したら右側にエラーを表示し、再入力を受け付ける。

### 比較項目

比較行は BuildBuddy の compare view の FACETS に合わせ、項目名と値の対応は次の通り。

| 項目                     | 値の由来                                                         |
| ------------------------ | ---------------------------------------------------------------- |
| Invocation ID            | `record.id`                                                      |
| Command                  | `record.cmd`                                                     |
| Pattern                  | `record.pattern`                                                 |
| Exit code                | `record.exitCode`                                                |
| Start date               | `record.startedAt`                                               |
| Duration                 | `record.finishedAt − record.startedAt`(両端が記録され非負のとき) |
| Explicit command line    | `bep.options.explicitCmdLine`                                    |
| Full command line        | `bep.options.cmdLine`                                            |
| Explicit startup options | `bep.options.explicitStartupOptions`                             |
| Full startup options     | `bep.options.startupOptions`                                     |

`originalCommandLine` と `canonicalCommandLine` は explicit/full の options 配列とは別の文字列で、対応する facet がないため行に出さない。
Host、Git、cache、remote execution、metrics など BuildBuddy にある項目は Zelith の現在の projection にないため対象外とし、target/test の件数も Non Goals のままとする。

### 表示と欠損

- 表は項目名、左、右の三列で全行を表示し、値が変わった行全体を強調する。既知の値どうしには BuildBuddy と同じ diff-match-patch で項目内の文字列 diff を示し、正規化はしない。options は一引数一行で順序と重複を保つ。
- 等価は raw な値で比較し、map 化や sort などの正規化はしない。delta や増減率は出さず、duration も左右に並べるだけとする。
- 値がない項目は「Not recorded」と表示し、その行の比較は unknown とする。空の options 配列は既知の空として扱う。
- BEP section が ok 以外のときは options 由来の行を比較不可とし、section の状態を併記する(record 由来の行は独立して比較する)。右側の request 全体の失敗は右側の error であり、欠損項目を捏造しない。

### 状態と寿命

- 右側の状態は Compare 表示に閉じ、入力値、読込済みの record と BEP、loading、error だけを持つ。workspace と左 invocation の組で作り直し、Compare からの離脱や破棄で消し、遅れた応答は捨てる。
- 左の detail が選択中の ID と一致し、loading でも error でもないときだけ diff を計算する。それ以外は既存の loading、error、待機表示を使う。active と分かる invocation が左右のどちらかにあるときは、完了まで比較できない旨を既存の known-active 情報で示す。polling や網羅的な完了判定はしない。
- 手動で選んだ ID は、現在の workspace と左の実行 ID の組ごとにセッション内で記憶する。自動選択の結果は記憶しない。

## Alternatives Considered

History の検索結果だけを候補にすると、失敗に絞ったときに成功した実行を選べない。
最新100件を加えても、間に100件以上の実行があると直前の成功を見つけられない。

## Caveats

並べた差は記録された値の違いであり、原因や実行環境の同一性は分からない。projection にない項目(Host、Git、cache など)の差は推測しない。

## Security Concerns

- ID は既存の UUID 検証と workspace 確認を通り、表示は text のみで shell 実行や外部 URL を増やさない。
- options には秘密情報が含まれ得る。値は local に留め、log や telemetry に出さない。

## Privacy Concerns

- 比較は local の保存済みデータの読取だけで、新しい外部送信を増やさない([overview](./overview.md#privacy-concerns)の既存方針を維持する)。
- この文書は公開リポジトリに置くため、機微情報を含めない。

## Test Plan

- 行の対応と等価: 10 項目の mapping、配列の順序と重複、欠損と空、duration の負と零、raw な値での比較を確認する。
- 右 ID フォーム: Enter 確定で keystroke ごとの読込がなく左の選択が維持されること、同一 ID でも比較できること、busy、未知、不正で inline error になり再 submit できることを確認する。
- 状態の安全性: 左の切替、workspace 切替、Compare 離脱、遅れた応答で右側が消えて古い値を出さないこと、左の読込中は submit が無効なことを確認する。
- UI: キーボードでの左右操作と、長い options 文字列が既存 styling で読めることを確認する。
