# Workspace と Navigation の実装計画

Zelith の「戻る」「進む」は現在、Targets 画面の中だけで使える。
[画面移動の設計](./navigation.md) では、全 6 画面とすべての Workspace に対象を広げる。
[実行記録の設計](./workspace-model.md) では、同じリポジトリにある複数の Bazel ルートを区別して調査できるようにする。

## 実装順と依存関係

[現行の SQLite](../../src-tauri/src/store/database.rs) では、すでに `save_workspace` が Workspace ID を返している。
[登録処理](../../src-tauri/src/lib.rs) から [WorkspaceDto](../../src-tauri/src/state.rs) にこの ID を渡せば、画面側で訪問先と登録先を照合できる。
このため、画面移動は DB スキーマの変更に先立って実装できる。

表の番号はこの計画内で使う変更単位を表す。
各行を 1 件のプルリクエスト（PR）とし、右端に先に取り込む変更を示す。

| PR  | 変更内容                                       | 先に必要な実装 PR |
| --- | ---------------------------------------------- | ----------------- |
| 0   | 設計書をまとめる                               | なし              |
| 1   | History と Analytics の条件を分ける            | なし              |
| 2   | Targets で共通の移動履歴を使う                 | なし              |
| 3   | 6 画面で「戻る」「進む」を使えるようにする     | 1、2              |
| 4   | Workspace をまたいで移動する                   | 3                 |
| 5   | 詳細タブと比較相手を復元する                   | 3                 |
| 6   | 構成ごとにテスト結果と失敗ログを復元する       | 5                 |
| 7   | Bazel ルートの相対パスを保存する               | 4                 |
| 8   | History と Analytics をルートで絞り込む        | 7                 |
| 9   | ランキングで別ルートの同名ターゲットを区別する | 8                 |
| 10  | Compare で左右の実行元を確認する               | 5、9              |

PR 4 までで、別の worktree や別のリポジトリへ移動しても元の画面に戻れる。
以降は、詳細画面の復元（PR 5〜6）と複数ルートの集計（PR 7〜9）を並行して進められる。
PR 10 では、左右の実行元を照合し、復元した比較相手にも同じ選択規則を適用する。

## PR 1〜4　全画面と Workspace をまたぐ移動

### PR 1　History と Analytics の条件を分ける

[Session](../../src/lib/session.ts) で両画面が共有している `invocationFilter` を分ける。
日付の検証と [フィルター部品](../../src/lib/InvocationFilters.svelte) は共用し、グラフの日付を押したときだけ、表示中の集計条件から一覧条件を作る。

- History を Running にしたまま Analytics で 4 月の失敗を調べ、左の画面切り替えメニュー（レール）で History に戻ると Running が残る。
- 4 月 8 日の棒を押すと、期間をその日、Status を All にした一覧が開く。Analytics は 4 月のまま残る。

### PR 2　Targets で移動履歴を置き換える

[メニューの `Destination`](../../src/lib/menu.ts) を `MenuAction` に改名する。
[訪問の型](./navigation.md#1-件の訪問に保存するもの) と `push`、`replace`、`move` の純粋関数を `navigation.ts` に置き、まず Targets の選択に使う。
[ExplorerHistory](../../src/lib/explorer-history.ts) と専用の [RingBuffer](../../src/lib/ring-buffer.ts) を同じ PR で取り除く。

- 上限は現在位置を含めて 101 件とする。A → B → C から B に戻り、再選択やタブ変更をしても C に進める。D を開いた時点で C への分岐が消える。
- 再取得で対象が見えなくなっても訪問は残す。該当画面で理由を示し、前後へ移動できる。

### PR 3　6 画面の移動を Session に集める

レール、メニュー、パレット、依存先、実行の選択、グラフの日付からの移動を同じ処理に通す。
画面、対象、適用済みの条件は現在の訪問から読み、PR 1 で分けた条件を別の変数にも書き戻す処理は残さない。
[ツールバー](../../src/AppView.svelte) の矢印とショートカットを全画面で使えるようにする。

- PR 1 の日付選択後に 2 回戻ると、4 月のグラフを経て元の Running 一覧が開く。「進む」とレールの再選択を[別々に検証する](./navigation.md#戻るとレールの違い)。
- 一覧の先頭行を自動選択しても訪問は増えない。別の行を開いて戻ると元の一覧を復元する。検索から実行を開く操作も 1 件だけ記録する。
- 実行の開始応答より先に戻っても Console に引き戻されない。実行は継続し、「進む」で再実行しない。入力欄、IME 変換中、端末、ダイアログではキーを奪わない。

### PR 4　Workspace を切り替えても履歴を保つ

登録済みの Workspace と既存の SQLite の ID を対応させ、訪問ごとに Workspace を記録する。
`repositoryGroup` はスナップショット内だけで使う番号なので、履歴のキーには使わない。
明示的な登録と[登録済みの場所への履歴移動](./navigation.md#workspace-の切り替えと対象の消失)を分ける。
後者では `open_workspace` を呼ばず、現在の登録情報を確認してから実行先と画面を一度に切り替える。

- `main/app` と `agent-1/app` で同じラベルの定義を表示しても別の訪問になる。さらに別リポジトリへ移り、2 回戻って 2 回進める。探索範囲と次回起動先は履歴移動で変わらない。
- Workspace A から B に移って A に戻ったとき、最初の A の応答を捨てる。登録が消えたときは別の clone で代用しない。DB 障害時も登録済みの場所で実行と停止ができる。
- フォルダー選択中は現在の画面を非表示にして残す。取り消すと入力と「進む」先が残る。切り替えが確定したら Query の入力と結果を破棄する。
- A の History で実行元を B に絞っても上部の実行先は A のままとする。Console と Stop の対象は所有元 B の実行に限る。

## PR 5〜6　詳細画面の復元

### PR 5　詳細タブと比較相手を復元する

Targets のタブとソース表示、Workspace のセクション、Modules の選択、Analytics の内訳、実行詳細のタブを訪問に接続する。
[Compare](../../src/lib/invocation/ComparisonPanel.svelte) では右側の実行 ID を復元する。
ここでは選択をどう記録するかを実装し、どの実行を比較できるかは PR 10 で変更する。

- タブ変更は `replace`、別モジュールの選択は `push` とする。グラフ未取得のときは選択した key を保ち、取得操作を案内する。
- 比較相手の初回確定は `replace`、J から K への手動変更は `push` とする。新しい成功例が届いても「戻る」で J を表示する。

### PR 6　テスト結果と失敗ログを構成ごとに復元する

[テスト集計と保存済みログ](./navigation.md#テストログの復元) を同じ実行内の `label` と `configuration` の組で識別する。
[ビルドイベント（BEP）](../../src-tauri/src/bep.rs)、[ログ保存](../../src-tauri/src/store/events.rs)、取得、IPC、[Tests の行](../../src/lib/invocation/TargetsPanel.svelte)、移動履歴で同じ組を使う。
保存側と読込側でキーがずれるのを防ぐため、同じ PR で変更する。

- 構成 A と B に同名のテストがあり、B のログから定義を開いて戻ると B の行が展開される。ログ開閉は `replace` とする。
- 構成 ID が不明な場合やログが欠けた場合に別構成のログを表示しない。実行ごとの合計保存上限は変えない。個別の試行の復元は含めない。

## PR 7〜10　複数の Bazel ルートを含む実行記録

### PR 7　Bazel ルートの相対パスを保存する

[Workspace 登録](../../src-tauri/src/workspace.rs) と [ビルドイベントの受信](../../src-tauri/src/store/events.rs) で同じ Bazel ルートを起点に Git 情報を取得する。
`REPO.bazel` をルート判定と案内に加える。
SQLite のスキーマを v5 に上げ、`workspace.root_relpath TEXT` だけを追加する。
実行中の行にも同じ Workspace ID と相対パスを渡す。

- Git 直下は `.`、配下は末尾の `/` を除いた相対パス、取得不能は `NULL` とする。入れ子のルートとパッケージ内からの実行を検証する。Git が使えなくても実行記録を保存する。
- 同じ正規化パスの再登録で行数と ID は変わらない。origin が変わると過去の実行にも更新後の属性が適用される。生の origin を画面へ渡さない。
- [ビルドイベント受信時の計測](../development.md#development-traces) で Git の呼出回数と待ち時間を確認する。登録先と実行元が食い違う場合は記録を別の Workspace に付け替えない。

**既存 DB への影響**はこの PR で確認する。
[現行のバージョン検査](../../src-tauri/src/store/database.rs) を v5 に更新すると、v4 の DB が残る環境では履歴の読込と新規保存の両方ができなくなる。
現行の開発方針に従い、旧 DB を変更せずに拒否するテストを加える。
配布前に既存環境への影響と移行の要否を確認する。

### PR 8　History と Analytics をルートで絞り込む

既定の範囲は `repo_url` の完全一致とし、不明なら現在の Workspace に限る。
SSH と HTTPS の表記を同一視しない。
既存の Workspace フィルターに Bazel root を加え、[一覧](../../src-tauri/src/store/database.rs) の件数制限と [集計](../../src-tauri/src/store/analytics.rs) の前に両条件を適用する。
候補、実行中の行、診断、日付からの移動、訪問の復元まで接続する。

- [5 件の例](./workspace-model.md#どこを開き何をまとめるか) で、全体の 4 件 222 秒から `app` の 3 件 42 秒、`primary/app` の 1 件 12 秒まで絞れる。
- ルート変更で選択中の Workspace が候補から外れたら、同じ訪問で Workspace を All に戻す。グラフから特定日を開いて戻っても、元の期間と両条件が残る。

### PR 9　ランキングで同名の対象を区別する

[ランキング](./m5-analytics.md#v1-の集計範囲) をルートとターゲットまたはパターン列の組で集計する。
ルートが不明なら Workspace ごとに分ける。
行を押すとその行の条件をグラフに適用する。

- PR 8 の全体表示で `app` の 42 秒と `tools` の 180 秒が別の行になる。全体の p95 は各実行の所要時間から求める。
- `a/` と `b/` で実行した `:test` を同じ入力として数えない。作業ディレクトリを区別できない場合は総件数に残し、対象別ランキングと PR 10 の自動比較から外す。

### PR 10　Compare で左右の実行元を確認する

[比較相手の選択規則](./invocation-diff.md#右側の-id-入力と読込) を候補一覧、ID の直接入力、履歴からの復元に適用する。
現行の [`get_invocation`](../../src-tauri/src/lib.rs) は閲覧中の Workspace と取得する実行 ID を受け取る。
閲覧中の Workspace と左側の実行元は異なる場合があるため、比較時には左側の実行 ID も渡し、Rust 側で左右の記録を照合する。

- 自動選択は同じ Workspace、コマンド、入力の直前の成功に限る。
- 手動では同じ Workspace に加え、同じリポジトリで既知の `root_relpath` が一致する別の Workspace を許可する。別ルートや別リポジトリの ID を入力しても比較できない。
- 復元時に比較条件を満たさなくなったら理由を示す。新しい成功例に置き換えない。

## 完了条件

[Workspace の構成例](./workspace-model.md#どこを開き何をまとめるか) を使い、4 月 8 日に複数のテストが失敗した場合を検証する。
`primary/app` の Analytics で 4 月、`app`、test、Failed を選び、4 月 8 日の棒を押す。
一覧の 2 件目にある `primary/app` の実行を開き、構成 B の失敗ログを展開してからテストの定義へ移る。
続けて別の worktree（`feature/app`）を開き、最後に別のリポジトリ（`other/app`）を開く。

| 「戻る」の回数 | 表示する場所                   |
| -------------- | ------------------------------ |
| 1 回           | 別の worktree で最後に見た画面 |
| 2 回           | `primary/app` のテストの定義   |
| 3 回           | 同じ実行の構成 B の失敗ログ    |
| 4 回           | 4 月 8 日の失敗一覧            |
| 5 回           | 4 月全体のグラフと元の絞り込み |

「進む」を 5 回押すと逆順に同じ場所をたどり、最後のリポジトリに戻る。
移動中にビルドやテストを再実行しない。

## 各実装 PR の検証

[開発手順](../development.md#checks) に沿って変更箇所を検証する。
PR 6 と PR 7 はどちらも [ビルドイベントの受信処理](../../src-tauri/src/store/events.rs) を変更するため、両方の取り込み後にログと実行元の保存を一緒に検証する。
コードと同じ PR で対応する [TLA+ モデル](../../specs/README.md) を更新し、変更した構成を TLC で検証する。

| PR    | 主なモデル                                                                                 |
| ----- | ------------------------------------------------------------------------------------------ |
| 1〜3  | HistoryFilter、Analytics、Explorer、HistorySelection、Launch、新設する Navigation          |
| 4     | Navigation、Workspace、WorkspaceRegistration、ViewSurface、HistoryRow                      |
| 5〜6  | Navigation、ModuleSelection、DiagnosticFlow、TestLog                                       |
| 7〜8  | WorkspaceRegistration、ReceiptFacts、RepositoryScope、HistoryRow、HistoryFilter、Analytics |
| 9〜10 | Analytics、RepositoryScope、DiagnosticFlow、Navigation                                     |
