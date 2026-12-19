# Zelith 設計: 画面と Workspace をまたぐ「戻る」「進む」

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

Zelith の全画面で「戻る」「進む」を使い、Workspace をまたいでも訪問順に画面をたどれるようにする。

### Non Goals

外部 URL からの移動、終了後の履歴復元、Workspace ごとの Query 下書き保存は対象外とする。

## Background

**Workspace** は Zelith で開く Bazel ルートを指す。
現在の [移動履歴](../../src/lib/explorer-history.ts) は Targets 画面専用で、Workspace を切り替えると消える。
History 画面には [Bazel の実行記録](./workspace-model.md) が並ぶ。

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

移動先の一致判定には Workspace ID を含める。同じラベルでも worktree が違えば別の訪問になる。

## Detailed Design

### 訪問の内容

訪問には Workspace ID、**Destination**（画面と対象）、**RestoreState**（その訪問に固有の補足情報）を記録する。
同じ実行でも開いた一覧の条件は異なり得るため、実行 ID は `Destination`、横に表示する一覧の条件は `RestoreState` に持たせる。

| 画面               | 復元する内容                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Workspace、Modules | セクション、またはモジュールのキー                                                       |
| Targets            | パッケージまたはラベル、タブ、ソース表示                                                 |
| Query              | エディタのみ。同じ Workspace 内では編集中の入力と結果を維持する                          |
| History            | 一覧条件、自動選択行、明示した実行の ID と実行元、詳細タブ、比較相手、展開したテストログ |
| Analytics          | 期間、絞り込み、グラフの内訳                                                             |

同じ実行内のテスト集計と失敗ログは、保存から復元までラベルと構成 ID の組で識別する。
ログが欠けても別構成のログで代用しない。
Compare では初回に確定した右側の実行 ID を記録し、復元時に最新の成功例で置き換えない。

### 履歴の更新

- `push` は画面、対象、Workspace、比較相手を明示的に変えたときに訪問を追加し、進む先を消す。同じ移動先の再選択では履歴を変えない。
- `replace` はタブ、ログの開閉、絞り込みを現在の訪問に反映し、進む先を保つ。先頭行の自動選択、その行を明示的に開く操作、比較相手の初回確定もこの扱いとする。
- `move` は「戻る」「進む」で現在位置だけを変える。Workspace が変わっても訪問を追加せず、build、test、run を再実行しない。

### History と Analytics の条件

[現行の共有方式](./m5-analytics.md) では、Analytics で Result を選ぶと History の Status が All に戻る。
各画面の条件を独立させ、左メニューから開くときは現在位置以前の同じ Workspace、同じ画面の直近の条件を使う。初回は既定値を使う。
グラフの日付を押したときだけ、表示中の集計条件をコピーし、期間を当日、Status を All にした History を追加する。

### Workspace の切り替え

切り替えが確定したら、上部の実行先と画面を同時に更新する。
取り消した場合は入力と履歴を保つ。切り替えが確定すると Query の入力は消える。
過去の訪問へ移動しても探索範囲や次回起動先を書き換えない。
移動ごとに要求を識別し、A → B → A と往復した際に最初の A の応答を破棄する。

## Alternatives Considered

Workspace ごとに履歴を分ければ各画面の状態を独立して管理できるが、別の worktree へ移った直後に元の場所へ戻れない。

## Caveats

履歴は [Targets の上限](../../src/lib/explorer-history.ts) を引き継ぎ、現在位置を含めて最大 101 件とする。
対象が消えた場合は理由を表示し、別の clone に自動で切り替えない。

## Security Concerns

復元時に Workspace の登録を確認する。Console と Stop は実行 ID と所有元が一致する処理に限る。

## Privacy Concerns

訪問はウィンドウを閉じると破棄する。ログ本文や Query の入力を訪問に複製しない。

## Test Plan

1. 履歴を「A の Targets → B の Targets → B の Analytics」とする。A と B は同じラベルを表示した別の worktree とし、2 回戻って 2 回進むと画面と実行先が順に復元される。
2. 途中で戻ってタブを変えても進める。別の対象を開くと進めなくなる。
3. History の Running 一覧から Analytics で失敗を絞り、日付を押す。2 回戻ると元の Running、2 回進むと選択日の失敗一覧が開く。
4. 構成 B の失敗ログから定義を開いて戻ると、同名の構成 A と区別して B のログが開く。
5. 実行開始の応答より先に戻ると、実行は続き、遅れた応答で Console に移動しない。
