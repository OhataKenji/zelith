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
Bazel コマンド 1 回の呼び出しを **invocation** と呼び、**invocation ID** で識別する。

## Overview

ウィンドウごとに 1 本の移動履歴を持ち、全画面とすべての Workspace で共有する。
移動先を表す **Destination** に、実行先の Workspace、画面、対象、表示条件を含める。

[Session](../../src/lib/session.ts) は、直接開くときも「戻る」「進む」のときも、現在位置の Destination に従って画面を表示する。

```mermaid
flowchart LR
  A[別の画面、対象、Workspace を開く] -->|push| H[Destination の列と現在位置]
  B[タブや条件を変更] -->|replace| H
  C[戻る・進む] -->|move| H
  H --> D[現在の Destination]
  D --> W[実行先の Workspace]
  D --> V[画面、対象、表示条件]
```

## Detailed Design

### Destination

Workspace は [`open_workspace` が返す正規化済みの絶対パス](../../src/lib/types.ts) で識別する。
同じラベルでもパスが違えば別の Destination になる。

| 画面        | 画面ごとに指定する情報                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Workspace   | なし                                                                                                         |
| Targets     | パッケージまたはラベル、タブ、ソース表示                                                                     |
| Modules     | モジュールのキー                                                                                             |
| Query       | コマンドの種類（`query`、`cquery`、`aquery`）                                                                |
| Invocations | 絞り込み条件、並び順、実行 ID と実行元の Workspace、タブ、比較相手の ID、展開したテストログのラベルと構成 ID |
| Analytics   | 期間、絞り込み条件、グラフの内訳                                                                             |
| Settings    | なし                                                                                                         |

Invocations は ID がなければ一覧、あれば詳細を表示する。絞り込み条件が違えば同じ ID でも別の Destination になる。

[Modules](./overview.md) では、グラフが未取得なら利用者が読み込んだ後に指定のモジュールを選択する。

### 履歴の更新

- `push` は別の画面、対象、Workspace への移動を追加し、進む先を消す。
- `replace` はタブ、Query のコマンドの種類、ログの開閉、絞り込みを現在の Destination に反映し、進む先を保つ。
- `move` は「戻る」「進む」で現在位置だけを変える。ビルドやテストは再実行しない。

Invocations の行を選ぶと詳細を `push` する。詳細で別の実行を選んでもタブは変わらない。
Compare では自動でも手動でも最初の相手の確定は `replace`、別の相手への変更は `push` とする。
同じ Destination を選び直しても履歴は変わらない。

### Invocations と Analytics の条件

左メニューの Invocations は一覧を開く。「戻る」「進む」は表示していた詳細も復元する。
各画面の絞り込み条件は Workspace を切り替えるまで保つ。
Analytics で日付を選ぶと、集計条件を引き継いでその日の一覧を `push` する。Status は All に戻す。

### Workspace の切り替え

実行先と画面は同時に切り替える。別の Workspace の実行記録から定義を見るには、先に実行元を明示的に開く。
切り替えを取り消すと入力と履歴は残る。
履歴移動で探索範囲や次回起動先は変えない。

Query の入力と結果は同じ Workspace 内で維持し、Workspace が変わると消える。
履歴移動でコマンドの種類が変わる場合も、手動変更と同じく入力を再検証し、前の結果を消す。

移動前の応答で現在の画面を更新しない。実行開始の応答が遅れたら、実行の追跡は続け、Console への自動移動だけを取り消す。

## Alternatives Considered

Workspace ごとに履歴を分けると、切り替え直後に「戻る」で元の場所に戻れない。

## Caveats

履歴は [Targets の上限](../../src/lib/navigation.ts) を引き継ぎ、現在位置を含めて最大 101 件とする。
移動先が見つからない場合は `Not Found` を表示し、別の clone に自動で切り替えない。

## Security Concerns

移動先の Workspace が登録済みか確認する。Console と Stop は invocation ID と所有元が一致する処理に限る。

## Privacy Concerns

ウィンドウを閉じると移動履歴を破棄する。ログ本文や Query の入力は Destination に含めない。

## Test Plan

1. 2 つの worktree で同じラベルを開いて往復し、定義と実行先が一致することを確かめる。
2. 途中で戻ってタブを変えても進める。別の対象を開くと進めなくなる。
3. Invocations の Running 一覧から Analytics で失敗を絞り、日付を押す。2 回戻ると元の Running、2 回進むと選択日の失敗一覧が開く。
4. 同じラベルのテストで構成 B のログから定義へ移って戻ると、B のログが開く。
5. 同じ実行を 2 回選んでも、1 回の「戻る」で元の一覧に戻れる。
6. 一覧条件を変えて同じ invocation の Logs を開き、履歴を往復すると、それぞれの条件で一覧が表示される。
7. Targets から Invocations を開いて Running に絞り、「戻る」で Targets に戻る。左メニューから Invocations を開くと Running のままになる。
