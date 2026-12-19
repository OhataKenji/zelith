# Zelith 設計: 画面と Workspace をまたぐ「戻る」「進む」

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

全画面で「戻る」「進む」を使い、Workspace をまたいで訪問順に移動できるようにする。

### Non Goals

再起動後に前回の移動履歴を復元することは対象外とする。

## Background

**Workspace** は Zelith で開く Bazel ルートを指す。
現在は [Targets の移動履歴](../../src/lib/explorer-history.ts) だけがあり、Workspace の切り替えで消える。
Bazel コマンド 1 回の呼び出しを **invocation** と呼び、**invocation ID** で識別する。
History 画面には [invocation の記録](./workspace-model.md) が並ぶ。

## Overview

ウィンドウごとに 1 本の移動履歴を持ち、全 6 画面とすべての Workspace で共有する。
移動履歴の 1 件を **訪問** と呼ぶ。

[Session](../../src/lib/session.ts) は、訪問の列と現在位置から表示する画面を決める。

```mermaid
flowchart LR
  A[別の画面、対象、Workspace を開く] -->|push| H[訪問の列と現在位置]
  B[タブや条件を変更] -->|replace| H
  C[戻る・進む] -->|move| H
  H --> V[現在の訪問]
  V --> W[実行先の Workspace]
  V --> D[画面と選択対象]
```

Workspace ID が異なれば、同じ画面で同じラベルを開いても別の訪問になる。

## Detailed Design

### 訪問の内容

**Destination** は、直接開きたい画面と対象を表す。History の一覧なら絞り込み条件、詳細なら invocation ID とタブで移動先を指定する。

訪問には実行先の Workspace ID と Destination に加え、その訪問に戻るときだけ必要な情報を残す。
例えば、同じ invocation の Logs を「今日の失敗」と「直近 30 日の全件」から開くと、Destination は同じでも、横に表示する一覧の条件は訪問ごとに異なる。

| 画面               | 戻ったときの表示                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| Workspace、Modules | 選択したセクション、またはモジュール                                                              |
| Targets            | パッケージまたはラベル、タブ、ソース表示                                                          |
| Query              | エディタ。同じ Workspace 内では入力と結果を維持する                                               |
| History            | 一覧条件と選択行、実行元、詳細タブ、比較相手の invocation ID、展開したテストログのラベルと構成 ID |
| Analytics          | 期間、絞り込み、グラフの内訳                                                                      |

### 履歴の更新

- `push` は別の画面、対象、Workspace への移動を追加し、進む先を消す。
- `replace` はタブ、ログの開閉、絞り込みを現在の訪問に反映し、進む先を保つ。
- `move` は「戻る」「進む」で現在位置だけを変える。Workspace が変わっても訪問を追加せず、ビルドやテストを再実行しない。

History の先頭行が自動選択されても、訪問先は一覧のままとする。その行を開くときは `replace`、別の行なら `push` とする。
Compare では自動でも手動でも最初の相手の確定は `replace`、別の相手への変更は `push` とする。
同じ移動先を再選択しても履歴は変わらない。

### History と Analytics の条件

[現行の共有方式](./m5-analytics.md) では、Analytics で **Result**（実行結果）を選ぶと History の **Status**（実行状態）が解除される。
両画面の条件を独立させる。

左メニューでは同じ Workspace と画面の直近の訪問を現在位置からさかのぼって探し、条件を復元する。初回は既定値を使う。
グラフの日付を押すと、Result を含む集計条件を引き継いだ History を追加する。期間は選択日、Status は All とする。

### Workspace の切り替え

実行先と画面は同時に切り替える。別の Workspace の実行記録から定義を見るには、先に実行元を明示的に開く。
「戻る」「進む」でも Workspace が変われば Query の入力と結果は消える。切り替えを取り消すと入力と履歴は残る。
履歴移動で探索範囲や次回起動先は変えない。

移動前の応答で現在の画面を更新しない。実行開始の応答が遅れたら、実行の追跡は続け、Console への自動移動だけを取り消す。

## Alternatives Considered

Workspace ごとに履歴を分けると、切り替え直後に「戻る」で元の場所に戻れない。

## Caveats

履歴は [Targets の上限](../../src/lib/explorer-history.ts) を引き継ぎ、現在位置を含めて最大 101 件とする。
対象が消えた場合は理由を表示し、別の clone に自動で切り替えない。

## Security Concerns

復元時に Workspace の登録を確認する。Console と Stop は invocation ID と所有元が一致する処理に限る。

## Privacy Concerns

訪問はウィンドウを閉じると破棄する。ログ本文や Query の入力を訪問に複製しない。

## Test Plan

1. 2 つの worktree で同じラベルを開いて往復し、定義と実行先が一致することを確かめる。
2. 途中で戻ってタブを変えても進める。別の対象を開くと進めなくなる。
3. History の Running 一覧から Analytics で失敗を絞り、日付を押す。2 回戻ると元の Running、2 回進むと選択日の失敗一覧が開く。
4. 同じラベルのテストで構成 B のログから定義へ移って戻ると、B のログが開く。
5. 自動選択行を 2 回押しても、1 回の「戻る」で一覧を開く前の画面に戻れる。
