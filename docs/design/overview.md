# Zelith の全体構成

_OhataKenji_
_Last update: 2026/12/20_

Zelith は Bazel の対象を探し、実行し、結果を調べるローカルの GUI です。
Bazel がコマンドと排他を扱い、Zelith が起動したプロセスと観測した記録を管理します。
機能の目的は [PRD](../prd.md) に定めます。

## Background

**workspace** は Zelith が開く Bazel ルートです。`REPO.bazel` だけがあるディレクトリも開けます。
**invocation** は一回の Bazel コマンドです。
**snapshot** は Bazel から取得した対象一覧です。
[Build Event Protocol (**BEP**)](https://bazel.build/remote/bep) はビルドイベントの形式と意味を定めます。Zelith の Build Event Service (**BES**) がイベントを受信します。
**profile** は Bazel が出力するタイミングの記録です。

## Overview

### システムコンテキスト

開発者は Zelith または端末から Bazel を使います。
端末から起動した Bazel も、送信先を設定すれば Zelith にビルドイベントを送れます。

```mermaid
flowchart LR
    DEV["開発者"] -->|"対象を選び実行結果を見る"| ZELITH["Zelith"]
    DEV -->|"端末から起動"| BAZEL["Bazel CLI"]
    ZELITH -->|"info / mod / query / build / test / run"| BAZEL
    BAZEL -->|"ビルドイベントを送信"| ZELITH
```

### コンテナ

Tauri の単一ウィンドウで、Svelte の UI と Rust コアが IPC で通信します。
コアが SQLite と成果物ファイルをローカルに置きます。
プロセスの停止には POSIX のプロセスグループを使います。

```mermaid
flowchart LR
    subgraph ZELITH["Zelith"]
        UI["Svelte / WebView"] <-->|"Tauri IPC"| CORE["Rust コア"]
        CORE <-->|"保存と読取"| STORE[("SQLite / ビルドイベント・profile ファイル")]
    end
    CORE -->|"子プロセスの起動と操作"| BAZEL["Bazel CLI"]
    BAZEL -->|"標準出力と標準エラー、loopback BES"| CORE
```

### コンポーネント

実行中のプロセスと保存されたビルド結果は別々に変化します。UI は所有元の workspace と invocation ID で両者を照合します。

```mermaid
flowchart LR
    UI["UI セッション<br/>選択・読取・画面の寿命"]
    ASK["Bazel 問い合わせ<br/>探索・詳細・query"]
    RUN["実行管理<br/>起動・PTY・停止・回収"]
    BES["履歴<br/>BES 受信・保存・読取"]
    UI -->|"探索・query"| ASK
    ASK -->|"追跡対象のコマンド"| RUN
    UI -->|"build / test / run・停止"| RUN
    RUN -->|"実行状態の通知"| UI
    BES -->|"保存の通知・履歴・集計"| UI
```

実行管理がプロセスを回収した後に、履歴が BES の記録を公開することがあります。反対に、`bazel run` では実行中にビルド結果が届きます。UI セッションは現在の絞り込みと所有元から、一覧・選択・詳細を更新します。状態を保持する場所とイベントの対応は[状態モデル索引](../../specs/README.md)にまとめています。

保存済み invocation の IPC は `saved_invocation_scope` で UUID・登録済み workspace・保存先を検証します。SQLite の可視範囲は `WORKSPACE_SCOPE` が決めます。

## 画面の移動

ウィンドウ内のすべての workspace と画面で [移動履歴](./navigation.md) を共有します。現在位置を含めて最大 101 件を保持します。
別の画面や対象、workspace を開くと履歴に追加し、タブや表示条件の変更は現在位置に反映します。
「戻る」「進む」では、登録済みの絶対パスを使って画面と実行先を同時に切り替えます。探索範囲と次回の起動先は変更しません。
Query のコマンドの種類も復元します。入力と結果は workspace が変わったときに消去します。

Invocations は一覧を開き、実行を選ぶと詳細を表示します。
Analytics の日付を選ぶと、その日の集計条件で Invocations の一覧を開きます。
左メニューでは workspace を切り替えるまで、Invocations と Analytics それぞれの最後の条件を使います。
「戻る」「進む」では workspace をまたいでも移動先の条件を復元します。

## 実行と観測

コアは canonical path で workspace を登録し、Zelith が起動した実行を ID で保持します。
Bazel の起動には PATH 上の `bazelisk` を優先し、なければ `bazel` を使います。
対応の目安は Bazel 8.7 以上です。
Bazel 自身の既定の output base ロック待機（`--block_for_lock`）で同じ output base のコマンドを直列化します。
Zelith は workspace の切り替えでプロセスを変更せず、アプリ独自の待ち行列や自動再実行を持ちません。
snapshot は表示中の workspace についてメモリに持ち、対象一覧は workspace を開いたときと手動操作で取得します。

Modules は画面を開いただけではモジュールグラフを取得しません。
履歴から戻ったときにグラフがなければ、利用者が読み込んだ後に移動先のモジュールを選択します。
利用者が読み込みを選ぶとコアが `bazel mod graph` で依存関係を取得し、結果はその画面だけが保持します。
ツリーでは最初に `<root>` を展開し、`dependencies` にあるモジュールの `key` を JSON の順に表示します。
矢印で依存先を展開します。`unexpanded: true` の行には、別の場所にある同じキーの子要素を補いません。
検索すると、階層を問わず条件に合う依存モジュールが並びます。

依存モジュールを選んで Explain を押すと、`bazel mod explain <key> --verbose --output=json` を実行します。
左のツリーに結果を展開し、`indirectDependencies` の行には Indirect と表示します。
Requested を開くと、経路ごとに Bazel が返したバージョン解決の情報を確認できます。
Graph に戻ると元の検索語と展開状態が残ります。実行中に戻っても、結果は画面を切り替えません。

モジュールを選ぶと、中央のペインに直接の依存先、モジュール拡張、リポジトリを表示します。
拡張は `extensionUsages`、リポジトリは `bazel mod show_repo` の出力順に並びます。
拡張を選ぶと、右ペインで `unexpanded`、`used_repos`、`unused_repos` を確認できます。
リポジトリを選ぶと、同じペインに名前とリポジトリルールを表示します。選択中の行をもう一度押すと閉じます。

モジュールを選ぶと、拡張の有無にかかわらずリポジトリを自動で取得します。
取得に失敗してもグラフの情報は残り、`Retry` で再試行できます。

個別の Stop は ID と所有元の workspace が一致する実行だけに作用します。
Stop とアプリ終了は同じ遷移で停止を開始し、SIGINT を一度送り、猶予後に SIGKILL を試みます。
アプリ終了時は、所有する全実行で一つの猶予期限を共有します。
回収時にプロセスグループ ID を無効にし、端末出力を読み終えたら実行の所有を解放します。
期限までに終了を確認できなければ、シグナル送信の権限を無効にします。
停止では所有するプロセスグループと、PTY が示すフォアグラウンドのグループにシグナルを試みます。

Invocations と Analytics は現在の workspace と、その Git `origin` を共有する workspace の記録を対象にします。
件数の制限や集計の前に、[Git-relative path と実行元の Workspace](./workspace-model.md#overview) で絞り込みます。
片方を変えても、もう片方の候補と選択は変わりません。両方に一致する記録がなければ 0 件になります。
All paths は相対パスが不明な記録も含みます。Unknown を選ぶと、不明な記録だけを表示します。
Invocations を開いたときとフィルターを確定したときに、条件に合う最新100件を取得します。初期表示は直近30日間の build、test、run です。
実行中の記録と選択中の記録は、100件の範囲外でも取得します。
コマンドパレットと Compare の入力候補は、Invocations の絞り込みに関係なく直近の履歴を使います。
[Compare の自動選択](./invocation-diff.md#比較相手の選択) は、閲覧できる全履歴から、左と Bazel ルートの相対パス、コマンド、引数が一致する直前の成功を探します。
各一覧は保存記録と診断情報を一緒に受け取ります。
実行中の履歴行は、同じ ID と所有元を持つ実行の状態を表示します。
Console と Stop はその所有元を指定します。
実行中は Console が端末出力を表示し、終了後は履歴がビルドイベントから得た記録を表示します。
ビルドイベントから得た記録がない場合は、コアがプロセスの終了コードと出力の末尾 16 KiB を直近 32 件までメモリに保持し、所有元の workspace の履歴にだけ返します。
同じ workspace・ID のビルドイベントが後から届けば、履歴はその記録に切り替わります。

`BuildFinished` イベントの終了コードはビルドの結果です。
`run` ではビルド完了後もプログラムが実行中なら Console を使えます。
プロセスの終了コードからビルドの結果を補わず、プログラムの端末出力は履歴に保存しません。
DB が読めない間も、所有元の workspace ではプロセスを停止できます。

## 保存

Zelith は SQLite データベース `zelith.db` に workspace、コマンド、ターゲットパターンまたはクエリ式、時刻、ビルド終了コードを保存します。
[workspace の登録時と BES 受信時](./workspace-model.md#workspace-の識別)に、Git の取得 URL と Git ルートからの相対パスを更新します。
正規化した絶対パスが同じ workspace は ID を保ち、取得できない値や認証情報を含む URL は `NULL` で上書きします。
詳細は要求時に保存したビルドイベントと profile を読み、解析結果を永続化しません。
profile の原本は gzip で 512 MiB まで保存します。同梱の Perfetto ビューアは gzip 64 MiB までを直接読み込みます。
DB は WAL と `PRAGMA user_version` を使います。初回アクセス時に [v3 と v4 を v5 に自動移行](./database-migration.md)します。未対応のスキーマや破損は利用不能として表示します。
破損時に DB を再作成せず、履歴や成果物の自動整理を行いません。
履歴と成果物の保存規則は [M4](./m4-invocation-history.md) を参照してください。

同じ invocation 内のテスト結果と失敗ログは、BEP の `TestSummaryId` のラベルと構成 ID で区別します。
構成 ID が空か未指定なら、構成 ID がない結果として扱います。文字列 `none` はそのまま保持します。
各受信回で組ごとに最初に保存できた失敗ログを残します。上限は 1 件 16 MiB、合計 64 MiB です。
ラベルだけで保存した旧形式のログは構成を特定できないため、読み込みません。

## Security Concerns

コアは Bazel を引数配列で起動します。
workspace が実行するコードの信頼は利用者が判断します。
Zelith の成果物はアプリデータ領域に保存します。

## Privacy Concerns

履歴と成果物はローカルに保存します。
Zelith が起動する Bazel には自身の BES、空の BES proxy、`wait_for_upload_complete` を指定します。
remote cache や RBE の通信は Bazel の既存設定に従います。
開発版の OTLP は明示設定がある場合にだけ操作と処理時間を送ります。 [開発時のトレース](../development.md#development-traces)
