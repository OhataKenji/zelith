# Zelith 設計: 履歴 DB の自動移行

_Codex_
_Last update: 2026/12/20_
_Status: In Review_

## Goal

Zelith v0.3.0 以降の利用者が、途中のリリースを飛ばして更新しても、手作業なしで履歴を読めるようにする。
移行中に失敗したら、元の版と記録を保ち、次に DB を開くときに再試行できるようにする。

### Non Goals

旧アプリ Zeal の別の保存先からの取り込み、ダウングレード、破損の修復、DB 外のファイルの変換は扱わない。

## Background

以前の [Store::open](../../src-tauri/src/store/database.rs) は、アプリと版が違う DB をすべて拒否していた。
配布版のテーブル定義を比較すると、v3 から v5 までの変更は [NULL を許す列の追加](https://www.sqlite.org/lang_altertable.html#alter_table_add_column)で済む。

| アプリ               | 保存先と DB 版          | 初めて開くときの処理        |
| -------------------- | ----------------------- | --------------------------- |
| v0.1.0、v0.2.0       | 旧アプリの `zeal.db` v3 | 探索しない                  |
| [v0.3.0][v3]         | `zelith.db` v3          | v4、v5 の差分を順に適用する |
| v0.4.0、[v0.5.0][v4] | `zelith.db` v4          | v5 の差分だけを適用する     |
| 開発版               | `zelith.db` v5          | 構造を確認して使う          |

[v3]: https://github.com/OhataKenji/zelith/blob/v0.3.0/src-tauri/src/store/database.rs
[v4]: https://github.com/OhataKenji/zelith/blob/v0.5.0/src-tauri/src/store/database.rs

## Overview

履歴表示、集計、ビルドイベント受信のどれが先でも、最初の `Store::open` で移行する。
起動時の [Workspace 登録](../../src-tauri/src/lib.rs) は保存に失敗しても続行するため、そこだけに移行を任せると失敗を見落とす。

```mermaid
flowchart LR
  A[Store::open] --> B{ファイルと版の確認}
  B -->|新規| C[v3 を作成]
  B -->|v3 / v4| D[未適用の差分を適用]
  C --> D
  D --> E[v5 を検証して版と一括確定]
  E --> F[利用開始]
  B -->|検証済み v5| F
  B -->|未対応・不正| G[記録とスキーマを保って拒否]
```

## Detailed Design

### 変更を一か所にまとめる

`Store::open` はファイル検査と接続設定を担う。DB の作成・移行・検証は [migration::prepare](../../src-tauri/src/store/migration.rs) が担う。
`MIGRATIONS` に DB の版番号と SQL の組を v3 から順に登録する。末尾の版番号が最新版になる。
新規作成では v3 の初期定義からすべて実行する。既存 DB と検証用のメモリ DB では、現在の版より新しい SQL だけを登録順に実行する。
次の変更では [SQL ファイル](../../src-tauri/src/store/migrations/)を追加し、`(6, include_str!("migrations/006.sql"))` のように末尾に登録する。配布済みの SQL は変更しない。
[CI](../../.github/workflows/ci.yml) はマージ先の履歴をたどり、直近のリリースタグにある移行 SQL の変更、削除、改名を拒否する。Rust テストで版番号が v3 から連続し、各版の SQL が対応するファイルと一致することを確認する。

| 差分    | 追加する列                                                                                         | 既存の記録                                                         |
| ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| v3 → v4 | `invocation` に `spawn_cache_hits`、`spawn_total`、`analysis_ms`、`execution_ms` を INTEGER で追加 | 未計測は NULL のままにし、所要時間の平均から除く                   |
| v4 → v5 | `workspace` に `root_relpath TEXT` を追加                                                          | NULL は Unknown として扱う。通常の再登録やイベント受信時に更新する |

移行中に Git を起動したり、過去のイベントを読み直したりしない。

### スキーマの照合

SQLite が [sqlite_schema](https://www.sqlite.org/schematab.html) に保存した CREATE 文を、同じ版の既知の定義と DB 全体で照合する。
列の型、既定値、NULL 制約、主キー、一意制約、外部キー、索引の列順と向きに加え、列情報の PRAGMA では取得できない `CHECK` 式も CREATE 文に含まれる。

`ALTER TABLE` で列を追加すると、SQLite はカンマの後に空白を入れる。
たとえば v3 の `workspace` に最初から `repo_url` があれば `,repo_url TEXT`、後から追加すれば `, repo_url TEXT` になる。
照合時はカンマで区切った各部分の両端にある ASCII 空白文字だけを無視する。
引用符（単一引用符、二重引用符、バッククォート、角括弧）やコメントの開始記号を含む文は、文字列や列名の中の空白を保つため全文の一致を求める。
単語間の空白や式の書き換えは許容しない。

v3 からの移行では計測用の 4 列が末尾に付く。v4 の新規作成では `attempt` の前に並ぶ。
両方の作成 SQL からメモリ上で差分を適用し、各段階の定義をプロセス内で一度だけ記録する。
開発版 v5 の新規作成と v4 からの移行はカンマ前後の空白を除くと一致するため、[開発版の定義](../../src-tauri/src/store/migrations/baselines/005.sql)はテストで使う。
新しい版には差分だけを追加する。引用符やコメントを導入する際は、全文一致でも既存の各経路から移行できるかを確認する。

### いつ変更を確定するか

1. 既存のプロセス内ロックとファイル検査を維持する。新規作成は本体と補助ファイルがすべて存在しない場合に限る。既存の空ファイルや版 0 は拒否する。
2. [user_version](https://www.sqlite.org/pragma.html#pragma_user_version) を読む。既存の v3 未満は非対応として拒否し、未来版は `NewerSchema` で拒否する。未知の構文を破損と誤認しないよう、スキーマを読み込むことがある `synchronous=FULL` は版の確認後に設定する。現行版は定義を検証し、移行用の書き込みロックを取らない。
3. 新規・移行時は [BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html#deferred_immediate_and_exclusive_transactions) で書き込み権を取る。取得後に版と定義を確認する。別の接続が移行済みなら再適用しない。
4. 新規なら初期定義を作り、未適用の差分を順に実行する。最新の構造を検証し、版番号の更新まで同じトランザクションで確定する。途中で失敗したら全差分を取り消す。
5. 接続の `foreign_keys=ON`、`trusted_schema=OFF`、`synchronous=FULL` はトランザクション前に設定する。永続化される [WAL 設定](https://www.sqlite.org/pragma.html#pragma_journal_mode) は既存 DB の検証・移行に成功した後、トランザクション外で行う。新規作成時の同期処理は維持する。

未対応の旧版や定義の不一致は `UnsupportedSchema` で拒否し、破損や SQLite 形式でないファイルを示す `Corrupt` と区別する。
ロック競合や空き容量不足は既存のエラー種別を保つ。History と Analytics で空の履歴と読み取り失敗を区別し、受信失敗時は成功応答を返さない。
確定後に接続設定や同期で失敗した場合、次回は確定済みの版から開く。
拒否時に保つのは記録・スキーマ・版番号である。SQLite の [チェックポイント処理](https://www.sqlite.org/wal.html)で、確定済みの記録が WAL から DB 本体に移ることがある。

## Alternatives Considered

- 手順書だけでは更新のたびに利用者が DB を操作する必要がある。イベントからの再構築では、ファイルが欠けた記録を失う。
- [Joplin](https://github.com/laurent22/joplin/blob/dev/packages/lib/JoplinDatabase.ts#L877-L914) のように版ごとに確定すると途中から再開できる。今回は列追加だけなので、[Signal Desktop](https://github.com/signalapp/Signal-Desktop/blob/main/ts/sql/migrations/index.node.ts#L1677-L1717) のように未適用分をまとめ、失敗時に中間版を残さない。

### rusqlite_migration と自前実装

[Cargo の実装](https://doc.rust-lang.org/stable/nightly-rustc/src/cargo/util/sqlite.rs.html#83-99)を参考に、書き込み権を取ってから版を読み、未適用の SQL と版番号をまとめて確定する。
自前で持つのはこの順序の制御と Zelith 固有の検証に限る。ロックとロールバックは SQLite と rusqlite に任せる。

[rusqlite_migration](https://docs.rs/crate/rusqlite_migration/2.9.0) は同じ `user_version` を使い、差分の選択と一括確定、空の DB での移行テストを提供する。今回は次の理由で採用を見送る。

- 2.9.0 は rusqlite 0.43 系を要求する。[Zelith の 0.44 系](../../src-tauri/Cargo.toml)とは `libsqlite3-sys` の版が異なり、[Cargo のリンク制約](https://doc.rust-lang.org/cargo/reference/resolver.html#links)で併用できない。
- [2.9.0 の実装](https://docs.rs/rusqlite_migration/2.9.0/src/rusqlite_migration/lib.rs.html#618-651)では、移行対象を決める版の読み取りが書き込みトランザクションの開始より先になる。別の接続がその間に移行を終えると、適用済みの列追加を再実行し得る。
- どちらの案でも、既存の空ファイルの拒否、配布済みの DB 構造の検証、記録を入れた移行テストは必要になる。

将来、利用中の rusqlite に対応し、書き込み権の取得後に移行対象を決められるようになれば再検討する。

## Caveats

移行後の DB は v0.5.0 では開けない。更新前にリリースノートで知らせる。
また、v0.5.0 以降に[失敗テストログのファイル名](../../src-tauri/src/store.rs)が変わった。
旧ファイルは残るが、DB の移行だけでは再表示できない。構成が異なるテストへの誤表示を避けるため、ラベルだけで対応付けない。

## Security Concerns

版番号だけを信頼しない。不一致を見つけても DB を削除・再作成しない。
権限、シンボリックリンク、孤立した WAL などの検査を移行より先に行う。

## Privacy Concerns

すべてローカルで処理する。テストには公開済みのテーブル定義と架空の記録を使い、利用者の DB を取り込まない。

## Test Plan

- [配布版の SQL](../../src-tauri/tests/fixtures/) と開発版の定義で v3、v4、v5 の DB を作り、完了した実行と受信中の実行を用意する。カンマの前後に空白を加えた DB でも、移行後に新しいビルドを記録し、別プロセスで History と Analytics を読み直す。
- 別接続の読み取りロックでコミットを失敗させる。v3 の版・列・記録が残り、再試行できることを確認する。
- 空ファイル、版の偽装、索引欠落、未来版、破損、補助ファイルだけの DB を初期化しない。
- 最新版と未来版のテストには `CURRENT` と `CURRENT + 1` を使う。配布版のテスト用 DB は元の版番号を保つ。
- [StoreAdmission](../../specs/StoreAdmission.tla) は新規作成と、未適用の差分が複数、1 件、なしの各経路を区別する。適用順、一括確定、失敗後の再試行、不正な DB の拒否を検査する。
- [リリース確認](../release-guide.md)では直前の配布版から更新し、再起動後も履歴を開けることを確認する。
