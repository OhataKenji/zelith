# Zelith 設計: Bazel ルートと実行記録の集計範囲

_OhataKenji_
_Last update: 2026/12/20_
_Status: Draft_

## Goal

Bazel ルートごとに Workspace を開けるようにする。
Invocations と Analytics では、Bazel の実行先を変えずに、現在のリポジトリ、全 Workspace、個別の Workspace の実行記録を調べられるようにする。

### Non Goals

異なる取得 URL が同じリポジトリを指すかは判定しない。

## Background

**Workspace** は Zelith で開く 1 つの Bazel ルートを指す。
Bazel コマンド 1 回の呼び出しを **invocation** と呼ぶ。**invocation ID** は [SQLite](../../src-tauri/src/store/database.rs) の `invocation.id` に対応する。

### Bazel ルートが入れ子の場合

Git ルートの `repo/` と、その配下の `app/`、`tools/` にそれぞれ `MODULE.bazel` と `BUILD` を置き、各 `BUILD` に `test` を定義する。
各 Workspace で `bazel query //...` を実行すると、次のラベルが得られる（Bazel 9.3.1）。

| 開いた Workspace | Git ルートからの相対パス（`root_relpath`） | `bazel query //...` の結果              |
| ---------------- | ------------------------------------------ | --------------------------------------- |
| `repo/`          | `.`                                        | `//:test`、`//app:test`、`//tools:test` |
| `repo/app/`      | `app`                                      | `//:test`                               |
| `repo/tools/`    | `tools`                                    | `//:test`                               |

`//:test` は各 Workspace で異なる定義を指す。
一方、`app/BUILD` の同じ定義を、`repo/` からは `//app:test`、`repo/app/` からは `//:test` と参照する。
それぞれのルートでこのラベルを指定してビルドすると、Analytics のランキングでは別の行に集計される。

## Overview

Invocations と Analytics の **Workspace** は **Current repository** を既定とする。
選択中の Workspace に `repo_url` がある場合は、その値が完全に一致する他の Workspace の記録も含める。
不明なら選択中の Workspace だけが対象になる。

**All workspaces** ではローカルに保存した全 Workspace を対象にする。別のリポジトリのパスも個別に選べる。
**Git-relative path**（Git ルートからの相対パス）でも絞り込める。各画面は条件を別々に持つ。

```mermaid
flowchart LR
  W[選択中の Workspace] --> E[Bazel の実行先]
  DB[(zelith.db)] -->|Invocations の Workspace と他の条件| H[実行一覧]
  DB -->|Analytics の Workspace と他の条件| A[集計]
  A -->|選んだ日と集計条件| H
```

絞り込みを変えても実行先は変わらない。Recent と Quick Open は既定範囲を使う。

## Detailed Design

### Workspace の識別

[現行のルート判定](../../src-tauri/src/workspace.rs) に [`REPO.bazel`](https://bazel.build/versions/9.0.0/external/overview) を追加する。
Bazel ルートが入れ子の場合も、選択したルートで Bazel を実行する。

Workspace は正規化した絶対パスで識別する。SQLite ではパスごとに 1 つの `workspace.id` を割り当てる。
スキーマ v5 では `workspace.root_relpath TEXT` を追加する。
登録時とビルドイベントの受信時に、Bazel ルートを起点に次の値を取得する。
端末からの実行では `workspace_directory` を使う。`query` で欠けた場合は[既存の処理](../../src-tauri/src/store/events.rs)でコマンドラインから復元する。

| 列             | Git コマンド                  | 保存規則                                          |
| -------------- | ----------------------------- | ------------------------------------------------- |
| `repo_url`     | `git remote get-url origin`   | 行末の改行だけを除く。認証情報を含む場合は `NULL` |
| `root_relpath` | `git rev-parse --show-prefix` | 直下は `.`、配下は末尾の `/` を除いた相対パス     |

同じパスの再登録では `workspace.id` を保ち、両列を上書きする。取得不能な値も以前の値を残さず `NULL` にする。
Git-relative path の All paths は相対パスが不明な記録も含む。Unknown は相対パスが `NULL` の記録だけを対象とする。

### 一覧と集計

Git-relative path と Workspace はどちらからでも選べる。片方を変えても、もう片方の候補と選択は変わらない。
両方の条件に一致する記録に絞ってから、件数制限や集計を行う。一致する記録がなければ 0 件になる。

Analytics のランキングは、Bazel ルートの相対パスとコマンド引数（ターゲットパターンまたはクエリ式、`target_pattern`）の組で集計する。
All workspaces ではさらに `repo_url` ごとに分ける。URL が同じ worktree はまとめ、URL が不明なら Workspace ごとに分ける。
Repository 列にはリポジトリのパスを表示する。URL が不明なら Workspace のパスを表示する。
All workspaces のランキングは表示専用とする。ほかの範囲では行を選ぶとルートと引数で絞る。

### Compare

[比較画面](./invocation-diff.md) では、左と Bazel ルートの相対パス、コマンド、引数が一致する直前の成功を自動選択する。
実行元が異なっても同じ条件で探す。相対パスが不明な記録は不明なもの同士でのみ一致し、Git ルート直下（`.`）とは区別する。
自動・手動とも左の実行元と同じリポジトリから選ぶ。一覧の絞り込み条件は使わない。Bazel ルートが異なる場合や不明な場合も比較できる。
[移動先](./navigation.md#destination) を復元するときも、左右の記録が同じリポジトリにあることを確認する。

## Alternatives Considered

相対パスも既定の集計単位に含めると、複数ルートをまとめて調べるために別の操作が必要になる。

## Caveats

origin を変更すると、過去の実行も更新後の URL で分類される。
一時的な Git エラーで `repo_url` が `NULL` になると、再取得まで他の Workspace の Current repository から外れる。All workspaces と個別のパスでは参照できる。

同じリポジトリで相対パスが不明な記録は、引数が同じなら同じ行にまとまる。実行元を区別するには個別のパスを選ぶ。

ランキングと自動比較は引数をそのまま使う。同じ Workspace の `a/` と `b/` で実行した `bazel test :test` は[区別できない](https://github.com/OhataKenji/zelith/issues/540)。

[v5 への自動移行](./database-migration.md)では既存の Workspace の `root_relpath` を NULL にする。再登録やイベント受信で相対パスを取得するまでは Unknown に含める。

## Security Concerns

Rust 側で開いている Workspace の登録を確認する。詳細の読み込みには実行 ID から DB で特定した Workspace を使う。`root_relpath` をファイルの読み込みに使わない。

## Privacy Concerns

取得 URL は画面に渡さない。HTTP(S) のユーザー情報やパスワード、トークンを含む URL は保存しない。
SSH のユーザー名は許容し、`git@github.com:org/repo.git` と `ssh://git@github.com/org/repo.git` は別々の値として保存する。

## Test Plan

同じ取得 URL の `main/app`、`feature/app`、`main/tools`、別 URL の `other/app`、URL 不明の Workspace で各 1 回 `//:test` を実行する。

1. `main/app` では既定で 3 件、ルート `app` で 2 件、実行元も `main/app` に絞ると 1 件になる。ランキングでは `app` と `tools` が別の行になる。
2. 実行元だけを `main/tools` に絞ると 1 件になり、実行先は `main/app` のままとなる。
3. 同じ URL で相対パスが不明な 2 つの Workspace から `//:test` を 1 回ずつ実行すると、既定は 5 件、`app` は 2 件になる。ランキングの `—` の行を選ぶと Unknown の 2 件に絞られる。
4. URL 不明の Workspace では既定で自身の 1 件だけが見える。
5. ルート `tools` と実行元 `feature/app` はどちらから選んでも 0 件になる。片方を解除すると 1 件に戻る。
6. 最初の 5 件だけの状態で All workspaces を選ぶ。日別は合計 5 件、ランキングは `main/app` と `feature/app` がまとまって 4 行になる。日付を選ぶと同じ範囲の Invocations が開く。`other/app` の詳細を開いても実行先は変わらない。
