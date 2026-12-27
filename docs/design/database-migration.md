# Zelith 設計: `zelith.db` の自動移行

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
| v0.6.0 以降          | `zelith.db` v5          | そのまま使う                |

[v3]: https://github.com/OhataKenji/zelith/blob/v0.3.0/src-tauri/src/store/database.rs
[v4]: https://github.com/OhataKenji/zelith/blob/v0.5.0/src-tauri/src/store/database.rs

## Overview

履歴表示は `Store::read`、集計は `Store::analytics`、[Workspace 登録](../../src-tauri/src/lib.rs)とビルドイベント受信は `Store::open` を使う。
いずれも `Store::connect` を経由し、最初の DB アクセスで必要な移行を行う。
起動時の Workspace 登録は保存に失敗しても続行する。後続の読み書きでも必要な移行を試みる。

```mermaid
flowchart LR
  Open[Store::open] --> Connect[Store::connect]
  Read[Store::read] --> Connect
  Analytics[Store::analytics] --> Connect
  Connect -->|履歴表示または集計で読み取り専用接続を使える| F
  Connect -->|読み書き接続を使う| B{ファイルと版の確認}
  B -->|新規| C[v3 を作成]
  B -->|v3 / v4| D[未適用の差分を適用]
  C --> D
  D --> E[差分と版番号を一括確定]
  E --> F[利用開始]
  B -->|v5| F
  B -->|未対応・不正| G[記録とスキーマを保って拒否]
```

## Detailed Design

### 変更を一か所にまとめる

`Store::connect` がファイル検査と接続設定をまとめる。履歴表示と集計では、DB が現行版で WAL を使い、ロールバックジャーナルがなければ、読み取り専用接続を使う。
読み書き接続が必要な場合は、同じロックの下で接続し、[migration::prepare](../../src-tauri/src/store/migration.rs) で DB の作成や移行を行う。

Analytics は読み取り専用の WAL 接続で集計する間だけロックを解放する。
最後の接続を閉じると SQLite が WAL ファイルを削除することがあるため、接続を閉じる前に再びロックを取る。
これで別の接続のファイル検査と削除が重ならない。
既存の DB と補助ファイルは、ディレクトリを基準に `fstatat` でリンクをたどらずに検査する。
検査用にファイルを開いて閉じると、[別の接続が保持する POSIX ロックを解除するおそれがある](https://www.sqlite.org/howtocorrupt.html#_posix_advisory_locks_canceled_by_a_separate_thread_doing_close_)。

`MIGRATIONS` に DB の版番号と SQL の組を v3 から順に登録する。末尾の版番号が最新版になる。
新規作成では v3 の初期定義からすべて実行する。既存 DB では、現在の版より新しい SQL だけを登録順に実行する。
次の変更では [SQL ファイル](../../src-tauri/src/store/migrations/)を追加し、`(6, include_str!("migrations/006.sql"))` のように末尾に登録する。配布済みの SQL は変更しない。
[CI](../../.github/workflows/ci.yml) はマージ先の履歴をたどり、直近のリリースタグにある移行 SQL の変更、削除、改名を拒否する。Rust テストで版番号が v3 から連続し、各版の SQL が対応するファイルと一致することを確認する。

| 差分    | 追加する列                                                                                         | 既存の記録                                                         |
| ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| v3 → v4 | `invocation` に `spawn_cache_hits`、`spawn_total`、`analysis_ms`、`execution_ms` を INTEGER で追加 | 未計測は NULL のままにし、所要時間の平均から除く                   |
| v4 → v5 | `workspace` に `root_relpath TEXT` を追加                                                          | NULL は Unknown として扱う。通常の再登録やイベント受信時に更新する |

移行中に Git を起動したり、過去のイベントを読み直したりしない。

### 移行の判断基準

Zelith はアプリ専用ディレクトリの `zelith.db` を管理する。
移行の判断には SQLite の `user_version` だけを使う。
`application_id` は読み書きしない。

v0.6.0 では、SQLite が `ALTER TABLE` で `repo_url` を追加した際の空白により、正常な DB を開けなかった。
同じ版でも作成経路によって CREATE 文の書式や列順は異なるため、起動時の照合を廃止した。
各配布版からの移行と、移行後の読み書きはテストで確認する。

### いつ変更を確定するか

1. 既存のプロセス内ロックとファイル検査を維持する。新規作成は本体と補助ファイルがすべて存在しない場合に限る。既存の空ファイルや版 0 は拒否する。
2. [user_version](https://www.sqlite.org/pragma.html#pragma_user_version) を読む。既存の v3 未満は非対応として拒否し、未来版は `NewerSchema` で拒否する。未知の構文を破損と誤認しないよう、スキーマを読み込むことがある `synchronous=FULL` は版の確認後に設定する。現行版は移行用の書き込みロックを取らない。
3. 新規・移行時は [BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html#deferred_immediate_and_exclusive_transactions) で書き込み権を取る。取得後に版を読み直す。別の接続が移行済みなら再適用しない。
4. 新規なら初期定義を作り、未適用の差分を順に実行する。版番号の更新まで同じトランザクションで確定する。途中で失敗したら全差分を取り消す。
5. 接続の `foreign_keys=ON`、`trusted_schema=OFF`、`synchronous=FULL` はトランザクション前に設定する。永続化される [WAL 設定](https://www.sqlite.org/pragma.html#pragma_journal_mode) は版の確認と必要な移行に成功した後、トランザクション外で行う。新規作成時の同期処理は維持する。

未対応の旧版は `UnsupportedSchema` で拒否し、破損や SQLite 形式でないファイルを示す `Corrupt` と区別する。
移行 SQL の実行中に SQLite が汎用エラー（`SQLITE_ERROR`）を返した場合は、失敗した移行先の版を表示する。
ロック競合や空き容量不足は既存のエラー種別を保つ。Invocations と Analytics で空の履歴と読み取り失敗を区別し、受信失敗時は成功応答を返さない。
確定後に接続設定や同期で失敗した場合、次回は確定済みの版から開く。
拒否時に保つのは記録・スキーマ・版番号である。SQLite の [チェックポイント処理](https://www.sqlite.org/wal.html)で、確定済みの記録が WAL から DB 本体に移ることがある。

## Alternatives Considered

- 手順書だけでは更新のたびに利用者が DB を操作する必要がある。イベントからの再構築では、ファイルが欠けた記録を失う。
- [Joplin](https://github.com/laurent22/joplin/blob/dev/packages/lib/JoplinDatabase.ts#L877-L914) のように版ごとに確定すると途中から再開できる。今回は列追加だけなので、[Signal Desktop](https://github.com/signalapp/Signal-Desktop/blob/main/ts/sql/migrations/index.node.ts#L1677-L1717) のように未適用分をまとめ、失敗時に中間版を残さない。

### rusqlite_migration と自前実装

[Cargo の実装](https://doc.rust-lang.org/stable/nightly-rustc/src/cargo/util/sqlite.rs.html#83-99)を参考に、書き込み権を取ってから版を読み、未適用の SQL と版番号をまとめて確定する。
自前で持つのはこの順序の制御と ファイルの安全性検査に限る。ロックとロールバックは SQLite と rusqlite に任せる。

[rusqlite_migration](https://docs.rs/crate/rusqlite_migration/2.9.0) は同じ `user_version` を使い、差分の選択と一括確定、空の DB での移行テストを提供する。今回は次の理由で採用を見送る。

- 2.9.0 は rusqlite 0.43 系を要求する。[Zelith の 0.44 系](../../src-tauri/Cargo.toml)とは `libsqlite3-sys` の版が異なり、[Cargo のリンク制約](https://doc.rust-lang.org/cargo/reference/resolver.html#links)で併用できない。
- [2.9.0 の実装](https://docs.rs/rusqlite_migration/2.9.0/src/rusqlite_migration/lib.rs.html#618-651)では、移行対象を決める版の読み取りが書き込みトランザクションの開始より先になる。別の接続がその間に移行を終えると、適用済みの列追加を再実行し得る。
- どちらの案でも、既存の空ファイルの拒否、記録を入れた移行テストは必要になる。

将来、利用中の rusqlite に対応し、書き込み権の取得後に移行対象を決められるようになれば再検討する。

## Caveats

移行後の DB は v0.5.0 では開けない。更新前にリリースノートで知らせる。
また、v0.5.0 以降に[失敗テストログのファイル名](../../src-tauri/src/store.rs)が変わった。
旧ファイルは残るが、DB の移行だけでは再表示できない。構成が異なるテストへの誤表示を避けるため、ラベルだけで対応付けない。

## Security Concerns

手動で変更した DB や別の DB を同じ場所に置いた場合、対応する版番号があれば移行や書き込みが行われ得る。
定義の違いは検出を保証しない。移行時や利用時に SQL が失敗しても DB を削除、再作成しない。
権限、シンボリックリンク、孤立した WAL などの検査を移行より先に行う。

## Privacy Concerns

すべてローカルで処理する。テストには公開済みのテーブル定義と架空の記録を使い、利用者の DB を取り込まない。

## Test Plan

- [配布版の SQL](../../src-tauri/tests/fixtures/) と開発版の定義で v3、v4、v5 の DB を作り、完了した実行と受信中の実行を用意する。文字列の既定値を持つ列を追加し、索引を削除した DB でも、移行後に新しいビルドを記録し、別プロセスで Invocations と Analytics を読み直す。
- 別接続の読み取りロックでコミットを失敗させる。v3 の版・列・記録が残り、再試行できることを確認する。
- 既存の空ファイル、未対応の旧版、未来版、破損、補助ファイルだけの DB を初期化しない。
- v3 にあらかじめ `root_relpath` を追加し、v5 への移行を失敗させる。失敗した版が v5 と報告され、v4 の列追加も取り消されて元の版と記録が残ることを確認する。テスト用に追加した列を取り除き、再度開いて最新版への移行と旧記録の保持を確認する。
- 最新版と未来版のテストには `CURRENT` と `CURRENT + 1` を使う。配布版のテスト用 DB は元の版番号を保つ。
- [StoreAdmission](../../specs/StoreAdmission.tla) は新規作成と、未適用の差分が複数、1 件、なしの各経路を区別する。適用順、一括確定、失敗後の再試行、未対応版の拒否を検査する。
- [リリース確認](../release-guide.md)では直前の配布版から更新し、再起動後も履歴を開けることを確認する。
