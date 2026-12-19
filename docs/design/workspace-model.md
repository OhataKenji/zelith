# Zelith 設計: Bazel ルートと実行記録の集計範囲

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

複数の作業場所で実行したビルドをリポジトリ全体で調査し、必要に応じて Bazel ルートや実行元で絞り込めるようにする。

### Non Goals

Git のブランチや worktree の識別、SSH と HTTPS の URL の名寄せ、別端末との記録の共有は行わない。

## Background

**Workspace** は Zelith で開く 1 つの Bazel ルート、**Invocation** は Bazel コマンド 1 回分の記録である。
同じリポジトリの `app` と `tools` がそれぞれ Bazel ルートなら、両方に `//:test` があっても別のターゲットを指す。

## Overview

実行先は 1 つの Workspace とする。
History と Analytics は Git の `origin` の取得 URL（`repo_url`）が一致する Workspace の実行をまとめる。

表示範囲は **Bazel root**（Git ルートからの相対パス）と **Workspace**（個別の実行元）で絞り込める。

```mermaid
flowchart LR
  W[選択中の Workspace] --> E[Bazel の実行先]
  W -->|同じ ID または同じ origin| R[実行記録]
  R --> F[Bazel root と Workspace で絞り込み]
  F --> H[History]
  F --> A[Analytics]
```

絞り込みを変えても実行先は変わらない。
[画面の移動履歴](./navigation.md) はリポジトリをまたいで保持する。

## Detailed Design

### Workspace の識別

[境界ファイル](https://bazel.build/versions/9.0.0/external/overview) が直下にあるディレクトリを開く。
`MODULE.bazel`、`REPO.bazel`、`WORKSPACE`、`WORKSPACE.bazel` を認識する。
入れ子の場合も選択したルートで Bazel を呼び、親の検索結果から子を独自に除外しない。

[SQLite](../../src-tauri/src/store/database.rs) の正規化済み絶対パスごとに既存の Workspace ID を使い、`workspace.root_relpath TEXT` を追加する。
登録時とビルドイベントの受信時に、Bazel ルートを起点に次の値を取得する。
端末からの実行では、イベントの `workspace_directory` を使う。

| 列             | Git コマンド                  | 保存規則                                      |
| -------------- | ----------------------------- | --------------------------------------------- |
| `repo_url`     | `git remote get-url origin`   | 行末の改行だけを除き、完全一致で比較する      |
| `root_relpath` | `git rev-parse --show-prefix` | 直下は `.`、配下は末尾の `/` を除いた相対パス |

同じパスを再登録すると、ID を維持したまま両列を更新する。
取得できない値は `NULL` とする。
`repo_url` が不明なら選択中の Workspace だけを表示する。
相対パスだけが不明なら全体集計には含め、特定ルートの絞り込みから外す。

### 一覧と集計

[Analytics](./m5-analytics.md) と History で両条件を指定した場合は、両方を満たす記録だけを件数制限や集計の前に選ぶ。
ルート変更で選択中の実行元が候補から外れたら、Workspace フィルターを All に戻す。

ランキングでは相対パスとラベルまたは入力パターンの組で集計し、行を選ぶとそのルートも条件に加える。
相対パスが不明なら実行元ごとに分ける。
`:test` などの相対入力で作業ディレクトリを特定できない場合は総件数に残し、ランキングと自動比較から外す。

### Compare

自動選択は同じ実行元、コマンド、入力の直前の成功に限る。
手動では同じリポジトリで既知の相対パスが一致する別の Workspace も選べる。
[比較相手](./invocation-diff.md) の復元時も、保存した左右の実行 ID で再検証する。

## Alternatives Considered

相対パスまで一致する記録だけを既定でまとめると同名ターゲットを区別しやすいが、リポジトリ全体の集計には別の操作が必要になる。

## Caveats

同じパスで origin を変えると、過去の実行も更新後の Workspace の属性で分類される。
スキーマを v5 に上げると、現行のバージョン検査では v4 の DB を読み書きできない。

## Security Concerns

実行詳細と比較対象の閲覧範囲を Rust 側で検証する。Git の相対パスからファイルを開かない。

## Privacy Concerns

取得 URL を画面に渡さない。認証情報を含む URL は保存せず、その Workspace 単独で扱う。

## Test Plan

同じ origin の `main/app`、`feature/app`、`main/tools` と、別の origin の `other/app` で `//:test` を 1 回ずつ実行する。
`main/app` から見た件数は既定で 3 件、`app` に絞ると 2 件、実行元も `main/app` に絞ると 1 件になる。
全体のランキングでは `app` と `tools` が別の行になる。
