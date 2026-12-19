# Zelith 設計: Bazel ルートと実行記録の集計範囲

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

Bazel ルートごとに Workspace を開けるようにする。
History と Analytics では、同じ取得 URL の実行記録をまとめ、Bazel ルートの相対パスと実行元の Workspace で絞り込めるようにする。

### Non Goals

Git のブランチ判定、clone と worktree の区別、SSH と HTTPS の URL の名寄せ、別端末との記録の共有は行わない。

## Background

**Workspace** は Zelith で開く 1 つの Bazel ルート、**Invocation** は Bazel コマンド 1 回分の記録である。
同じリポジトリの `app` と `tools` がそれぞれ Bazel ルートなら、両方に `//:test` があっても別のターゲットを指す。

## Overview

[現行の集計範囲](../../src-tauri/src/store/database.rs) を維持する。
選択中の Workspace 自身と、Git の `origin` の取得 URL（`repo_url`）が既知で完全一致する Workspace の記録を含める。

既存の **Workspace** フィルター（実行元）に **Bazel root**（Git ルートからの相対パス）を追加する。
両画面で照合規則を共用し、選択値は独立して保持する。

```mermaid
flowchart LR
  W[選択中の Workspace] --> E[Bazel の実行先]
  W -->|同じ ID または既知の取得 URL が一致| R[対象の実行記録]
  R -->|History の条件| H[実行一覧]
  R -->|Analytics の条件| A[集計]
```

絞り込みを変えても実行先は変わらない。
[画面の移動履歴](./navigation.md) はリポジトリをまたいで保持する。

## Detailed Design

### Workspace の識別

[現行のルート判定](../../src-tauri/src/workspace.rs) に [`REPO.bazel`](https://bazel.build/versions/9.0.0/external/overview) を追加する。
ルートが入れ子でも選択した場所で Bazel を呼び、親の検索結果から子を独自に除外しない。

[SQLite](../../src-tauri/src/store/database.rs) の正規化済み絶対パスごとに既存の Workspace ID を使い、`workspace.root_relpath TEXT` を追加する。
登録時とビルドイベントの受信時に、Bazel ルートを起点に次の値を取得する。
端末からの実行では `workspace_directory` を使う。`query` で欠けた場合は[既存の処理](../../src-tauri/src/store/events.rs)でコマンドラインから復元する。

| 列             | Git コマンド                  | 保存規則                                      |
| -------------- | ----------------------------- | --------------------------------------------- |
| `repo_url`     | `git remote get-url origin`   | 行末の改行だけを除き、完全一致で比較する      |
| `root_relpath` | `git rev-parse --show-prefix` | 直下は `.`、配下は末尾の `/` を除いた相対パス |

同じパスを再登録すると、ID を維持したまま両列を更新する。
取得できない値は `NULL` に更新する。
`repo_url` が不明なら選択中の Workspace だけを表示する。
相対パスだけが不明なら全体集計には含め、特定ルートの絞り込みから外す。

### 一覧と集計

[Analytics](./m5-analytics.md) と History で両条件を指定した場合は、両方を満たす記録だけを件数制限や集計の前に選ぶ。
ルート変更で選択中の実行元が候補から外れたら、Workspace フィルターを All に戻す。

ランキングでは相対パスとラベルまたは入力パターンの組で集計し、行を選ぶとそのルートも条件に加える。
相対パスが不明なら実行元ごとに分け、行を選ぶと実行元で絞る。
`:test` などの相対入力で作業ディレクトリを特定できない場合は総件数に残し、ランキングと自動比較から外す。

### Compare

[現在の自動選択](../../src/lib/invocation-diff.ts) はコマンドと入力が一致する直前の成功を探す。
別の作業場所の結果を暗黙に選ばないよう、実行元の一致も求める。
手動では worktree 間の比較を可能にするため、取得 URL と相対パスが両方とも既知で一致する別の Workspace も許可する。
[比較相手](./invocation-diff.md) の復元時も左右の実行 ID から実行元を再検証する。

## Alternatives Considered

相対パスまで一致する記録だけを既定でまとめると同名ターゲットを区別しやすいが、同じ取得 URL に属する全ルートの集計には別の操作が必要になる。

## Caveats

同じパスで origin を変更しても実行記録の Workspace ID は変わらず、過去の記録も新しい取得 URL で分類される。
一時的な Git エラーで `repo_url` が `NULL` になると、再取得まで他の Workspace から過去の記録を参照できない。
スキーマを v5 に上げると、現行のバージョン検査では v4 の DB を読み書きできない。

## Security Concerns

実行詳細と比較対象の閲覧範囲を Rust 側で検証する。Git ルートからの相対パスからファイルを開かない。

## Privacy Concerns

取得 URL は画面に渡さない。保存時に認証情報を含む URL を除外し、その Workspace 単独で扱う方針とする。

## Test Plan

同じ取得 URL の `main/app`、`feature/app`、`main/tools`、別 URL の `other/app`、URL 不明の Workspace で各 1 回 `//:test` を実行する。

1. `main/app` では既定で 3 件、ルート `app` で 2 件、実行元も `main/app` に絞ると 1 件になる。ランキングでは `app` と `tools` が別の行になる。
2. 実行元だけを `main/tools` に絞ると 1 件になり、実行先は `main/app` のままとなる。
3. 同じ取得 URL で相対パス不明の記録を 1 件加えると、既定は 4 件、`app` は 2 件のままとなる。URL 不明の Workspace を開くと自身の 1 件だけが見える。
