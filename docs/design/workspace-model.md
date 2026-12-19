# Zelith 設計: Bazel ルートと実行記録の集計範囲

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

Bazel ルートごとに Workspace を開けるようにする。
History と Analytics では、Git の `origin` の取得 URL が一致する実行記録をまとめ、Bazel ルートの相対パスと実行元の Workspace で絞り込めるようにする。

### Non Goals

異なる取得 URL が同じリポジトリを指すかは判定しない。

## Background

**Workspace** は Zelith で開く 1 つの Bazel ルートを指す。
Bazel コマンド 1 回の呼び出しを **invocation** と呼ぶ。**invocation ID** は [SQLite](../../src-tauri/src/store/database.rs) の `invocation.id` に対応する。
同じリポジトリの `app` と `tools` がそれぞれ Bazel ルートなら、両方に `//:test` があっても別のターゲットを指す。

## Overview

[現行どおり](../../src-tauri/src/store/database.rs)、選択中の Workspace と、取得 URL（`repo_url`）が既知で完全一致する他の Workspace を対象とする。

**Workspace**（実行元）に加えて **Bazel root**（Git ルートからの相対パス）でも絞り込めるようにする。
History と Analytics は同じ規則で照合し、条件は別々に持つ。

```mermaid
flowchart LR
  W[選択中の Workspace] --> E[Bazel の実行先]
  W -->|同じ ID または既知の取得 URL が一致| R[対象の実行記録]
  R -->|History の条件| H[実行一覧]
  R -->|Analytics の条件| A[集計]
```

絞り込みを変えても実行先は変わらない。

## Detailed Design

### Workspace の識別

[現行のルート判定](../../src-tauri/src/workspace.rs) に [`REPO.bazel`](https://bazel.build/versions/9.0.0/external/overview) を追加する。
ルートが入れ子でも選択した場所で Bazel を呼び、親の検索結果から子を独自に除外しない。

正規化した絶対パスごとに既存の Workspace ID を使う。SQLite には `workspace.root_relpath TEXT` だけを追加する。
登録時とビルドイベントの受信時に、Bazel ルートを起点に次の値を取得する。
端末からの実行では `workspace_directory` を使う。`query` で欠けた場合は[既存の処理](../../src-tauri/src/store/events.rs)でコマンドラインから復元する。

| 列             | Git コマンド                  | 保存規則                                                    |
| -------------- | ----------------------------- | ----------------------------------------------------------- |
| `repo_url`     | `git remote get-url origin`   | 認証情報を含む場合は `NULL`。それ以外は行末の改行だけを除く |
| `root_relpath` | `git rev-parse --show-prefix` | 直下は `.`、配下は末尾の `/` を除いた相対パス               |

同じパスの再登録では ID を保ち、両列を上書きする。取得不能な値も以前の値を残さず `NULL` にする。
`repo_url` が不明なら選択中の Workspace だけを表示する。
相対パスだけが不明なら全体集計には含め、特定ルートの絞り込みから外す。

### 一覧と集計

両方のフィルターを件数制限や集計の前に適用する。
ルート変更で選択中の実行元が候補から外れたら、Workspace フィルターを All に戻す。

ランキングでは相対パスとラベルまたは入力パターンの組で集計し、行を選ぶとそのルートも条件に加える。
相対パスが不明なら実行元ごとに分け、行を選ぶと実行元で絞る。
ランキングと自動比較では相対入力を作業ディレクトリごとに区別する。`a/` と `b/` での `:test` は別の対象を指すためである。
起点が不明な相対入力は総件数に含め、ランキングと自動比較から外す。

### Compare

[現在の自動選択](../../src/lib/invocation-diff.ts) はコマンドと入力が一致する直前の成功を探す。
別の作業場所の結果を暗黙に選ばないよう、実行元の一致も求める。
手動では worktree 間の比較を可能にするため、取得 URL と相対パスが両方とも既知で一致する別の Workspace も許可する。
[比較画面](./invocation-diff.md) を開くたびに、[Destination](./navigation.md#destination) が指定する左右の invocation ID から実行元を確認する。

## Alternatives Considered

相対パスも既定の集計単位に含めると、複数ルートをまとめて調べるために別の操作が必要になる。

## Caveats

origin を変更すると、過去の実行も更新後の URL で分類される。
一時的な Git エラーで `repo_url` が `NULL` になると、再取得まで他の Workspace から過去の記録を参照できない。
スキーマ v5 への変更後、v4 の DB では履歴の閲覧も新規保存もできない。移行方法は未決定である。

## Security Concerns

実行詳細と比較対象の閲覧範囲を Rust 側で検証する。`root_relpath` をファイルの読み込みに使わない。

## Privacy Concerns

取得 URL は画面に渡さない。

## Test Plan

同じ取得 URL の `main/app`、`feature/app`、`main/tools`、別 URL の `other/app`、URL 不明の Workspace で各 1 回 `//:test` を実行する。

1. `main/app` では既定で 3 件、ルート `app` で 2 件、実行元も `main/app` に絞ると 1 件になる。ランキングでは `app` と `tools` が別の行になる。
2. 実行元だけを `main/tools` に絞ると 1 件になり、実行先は `main/app` のままとなる。
3. 同じ URL で相対パス不明の 1 件を加えると既定は 4 件、`app` は 2 件となる。
4. URL 不明の Workspace では自身の 1 件だけが見える。
