# Zelith 設計: 画面と Workspace をまたぐ「戻る」「進む」

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

全画面で「戻る」「進む」を使い、Workspace をまたいで訪問順に移動できるようにする。

### Non Goals

移動履歴は次回の起動に引き継がない。

## Background

**Workspace** は Zelith で開く Bazel ルートを指す。
現在は [Targets の移動履歴](../../src/lib/explorer-history.ts) だけがあり、Workspace の切り替えで消える。
Bazel コマンド 1 回の呼び出しを **invocation** と呼び、**invocation ID** で識別する。
History 画面には [invocation の記録](./workspace-model.md) が並ぶ。

## Overview

ウィンドウごとに 1 本の移動履歴を持ち、全 6 画面とすべての Workspace で共有する。
移動履歴の 1 件を **訪問** と呼ぶ。各訪問には実行先の Workspace ID と **Destination**（画面、対象、表示条件）を記録する。

[Session](../../src/lib/session.ts) は、直接開くときも「戻る」「進む」のときも、現在位置の Workspace ID と Destination を使って画面を表示する。

```mermaid
flowchart LR
  A[別の画面、対象、Workspace を開く] -->|push| H[訪問の列と現在位置]
  B[タブや条件を変更] -->|replace| H
  C[戻る・進む] -->|move| H
  H --> V[現在の訪問]
  V --> W[Workspace ID]
  V --> D[Destination]
```

Workspace ID が異なれば、同じ画面で同じラベルを開いても別の訪問になる。

## Detailed Design

### Destination

同じ invocation の Logs を開いても、横に表示する一覧の条件が「今日の失敗」と「直近 30 日の全件」なら、異なる Destination になる。

| 画面         | Destination に含める情報                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| Workspace    | セクション                                                                                                          |
| Targets      | パッケージまたはラベル、タブ、ソース表示                                                                            |
| Modules      | モジュール                                                                                                          |
| Query        | 画面の指定のみ                                                                                                      |
| History 一覧 | 絞り込み条件                                                                                                        |
| History 詳細 | invocation ID、実行元の Workspace ID、一覧条件、タブ、比較相手の invocation ID、展開したテストログのラベルと構成 ID |
| Analytics    | 期間、絞り込み条件、グラフの内訳                                                                                    |

### 履歴の更新

- `push` は別の画面、対象、Workspace への移動を追加し、進む先を消す。
- `replace` はタブ、ログの開閉、絞り込みを現在の Destination に反映し、進む先を保つ。
- `move` は「戻る」「進む」で現在位置だけを変える。Workspace が変わっても訪問を追加せず、ビルドやテストを再実行しない。

History の先頭行が自動選択されても、訪問先は一覧のままとする。その行を開くときは `replace`、別の行なら `push` とする。
Compare では自動でも手動でも最初の相手の確定は `replace`、別の相手への変更は `push` とする。
Workspace ID と Destination がどちらも変わらなければ履歴は変わらない。

### History と Analytics の条件

[現行の共有方式](./m5-analytics.md) では、Analytics で **Result**（実行結果）を選ぶと History の **Status**（実行状態）が解除される。
両画面の条件を独立させる。

左メニューから開くときは、現在位置からさかのぼり、同じ Workspace でその画面を最後に開いたときの条件を使う。履歴にない場合は既定値を使う。
グラフの日付を押すと、Result を含む集計条件を引き継いだ History を追加する。期間は選択日、Status は All とする。

### Workspace の切り替え

実行先と画面は同時に切り替える。別の Workspace の実行記録から定義を見るには、先に実行元を明示的に開く。
Query の入力と結果は同じ Workspace 内で維持し、Workspace が変わると消える。切り替えを取り消すと入力と履歴は残る。
履歴移動で探索範囲や次回起動先は変えない。

移動前の応答で現在の画面を更新しない。実行開始の応答が遅れたら、実行の追跡は続け、Console への自動移動だけを取り消す。

## Alternatives Considered

Workspace ごとに履歴を分けると、切り替え直後に「戻る」で元の場所に戻れない。

## Caveats

履歴は [Targets の上限](../../src/lib/explorer-history.ts) を引き継ぎ、現在位置を含めて最大 101 件とする。
対象が消えた場合は理由を表示し、別の clone に自動で切り替えない。

## Security Concerns

移動先の Workspace が登録済みか確認する。Console と Stop は invocation ID と所有元が一致する処理に限る。

## Privacy Concerns

訪問はウィンドウを閉じると破棄する。ログ本文や Query の入力を訪問に複製しない。

## Test Plan

1. 2 つの worktree で同じラベルを開いて往復し、定義と実行先が一致することを確かめる。
2. 途中で戻ってタブを変えても進める。別の対象を開くと進めなくなる。
3. History の Running 一覧から Analytics で失敗を絞り、日付を押す。2 回戻ると元の Running、2 回進むと選択日の失敗一覧が開く。
4. 同じラベルのテストで構成 B のログから定義へ移って戻ると、B のログが開く。
5. 自動選択行を 2 回押しても、1 回の「戻る」で一覧を開く前の画面に戻れる。
6. 一覧条件を変えて同じ invocation の Logs を開き、履歴を往復すると、それぞれの条件で一覧が表示される。
