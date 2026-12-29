# Target の段階的な取得

_Last update: 2026/12/29_

## 取得の流れ

Zelith は workspace を開いたとき、Scope 内の rule を `bazel query --output=label_kind` で取得する。
この結果にはツリーと検索に必要な label と rule class が入る。
取得した一覧は GUI が表示中の workspace の分だけ保持し、refresh が成功したときに一括で置き換える。workspace を切り替えると破棄し、戻ったときは再取得する。

ターゲット一覧（`label_kind`）と内部の `query`、`cquery`、`aquery` の `proto` は、`--output_file` で一時ファイルに出力する。
一覧全体とバイナリがビルドイベントのログに混ざるのを防ぐ。Bazel の終了後に結果を読み、一時ファイルを削除する。

ツリーでは、Scope 内の rule が直下にあるパスを package として開ける。それ以外のディレクトリは開閉だけを行う。
package を選ぶと `bazel query '//pkg:*' --output=streamed_jsonproto` で直下の全 target を取得する。
5 種類の件数を 0 件でも表示する。種類ごとに Bazel が返した順で並べ、行を展開すると `Target` の全フィールドを表示する。
Scope 外の rule もラベルから開ける。Build と Test のパターンは `//pkg:all` のまま。

利用者が rule を選ぶと、Zelith はその rule と直接依存する source file だけを `bazel query --output=proto --proto:rule_classes=true` で取得する。
初期表示は Definition。ヘッダーのルールクラス名をクリックすると Rule class タブが開く。
このタブは同じ結果の `ruleClassInfo` を ProtoJSON のフィールド名と値で表示する。
ルール本体と属性の `docString` は、Definition と Configured の属性ヘルプと同じ書式で表示する。
`originKey` などの子フィールドは親の下に字下げする。`attribute` には未指定の属性も含めて `name` と `type` を Bazel が返した順に並べる。行を開くと残りのフィールドを表示する。追加の query は実行しない。
Definition と Configured では、外部リポジトリの依存先（`@repo//pkg:name`、`@@repo//pkg:name`）もクリックして詳細を取得できる。外部の rule はツリーや検索の一覧には追加しない。
Definition の workspace 内の入力ファイル名やヘッダーの定義位置をクリックすると、行番号を除いた絶対パスをコピーできる。外部ファイルの label と未解決の出力名はそのまま表示する。
Bazel の query schema から生成した型で decode し、選択 target の属性、入力ファイル、定義位置を求める。
壊れた byte 列は error とし、`--keep_going` の正常な部分結果はこれまでどおり受理する。
Definition と Configured は初期状態で `explicitly_specified` が true の属性だけを表示する。Show defaults をオンにすると、query が返した全属性を元の順序で表示する。詳細の query では `--noimplicit_deps` を指定しない。
リストは順序と重複を保つ。辞書はキーと値を表示する。属性の型と説明は同名の rule class 情報から補う。
既定の出力では `select()` の scalar 属性が値なしで届くことがあり、その場合は `None` と表示する。
Definition の Attributes には `out` や `outs` もそのまま表示する。Rule outputs には `rule_output` のラベルを表示し、空なら `None` と表示する。
Definition の初期表示は Attributes。
Definition の BUILD を開くと、外部リポジトリを含む選択中のルールに対して `bazel query --output=build` を実行する。選択中は結果を再利用し、詳細の再取得時に破棄する。失敗時は Attributes から BUILD に戻ると再試行する。
UI へ渡すのは選択 target の詳細だけであり、query 結果全体は保持しない。
一覧の先頭 target を自動選択しないため、クリック前に詳細 query は走らない。

これらの query は build、test、run、Query Editor と同じ Bazel の排他枠を使う。
詳細取得中に別の target を選んだ場合、UI は最後の選択だけを待機させる。
workspace、Scope、一覧の世代、選択 target が変わった後に届いた詳細は表示しない。

Configured タブは `bazel cquery --output=proto --proto:include_configurations --transitions=lite` を 1 回実行し、設定、解決済みの属性、直接の依存先を表示する。
ツリーから開いた場合は `config(label, target)` で問い合わせる。
Direct dependencies では `configured_rule_input` の設定 ID を同じ結果の設定と照合し、ラベルと設定ごとに行を表示する。
属性名は含まれないため、Configured では Direct dependencies のリンクから依存先を開く。

依存先では、最初のターゲットを `--universe_scope` に指定し、`config(label, checksum)` で選んだ行の設定を取得する。
数値の設定 ID は同じ結果の中だけで有効なので、移動には完全な checksum を使う。さらに依存先をたどっても起点は変わらない。
戻る・進むで起点、設定、ビルドオプションを復元する。オプションを変更すると、選択中のラベルを新しい起点とする。

Actions は `aquery --output=proto --include_commandline --include_artifacts --include_param_files --include_file_write_contents` の結果を取得する。
依存先では同じ起点を指定し、選んだ checksum に一致するアクションだけを索引に登録する。
Rust は Targets と Query Editor のグラフをそれぞれ最大 1 件保持し、ID、総件数、先頭 100 件の要約を返す。Show more は `action_page` で次の 100 件を取得する。Action を開くと `action_detail` でその 1 件の詳細と入力を取得する。いずれも Bazel を再実行しない。
選択やタブ、適用フラグが変わって結果が不要になったときは、`release_actions` でリソースを解放する。WebView の再読み込み時は両方を解放する。処理中のリクエストは ID が一致する場合だけ結果を保存する。
入力の depset とパスの断片は共有し、利用者が Action を開いた時点でその入力だけを展開する。同じ入力が複数の depset に含まれる場合は、最初に現れた順に一度ずつ表示する。
Query Editor は `jsonproto` を使い、Raw 表示用の文字列と先頭 100 件の要約を返す。一覧と詳細は Targets と同じ処理で取得する。入力の生成元をたどると、該当する Action を含むページまで表示する。
適用済みフラグはそのまま保持される。`read_target` は malformed または予約済みのフラグを Bazel プロセスの起動前に拒否し、その診断はタブのエラーとして表示される。

## 判断の根拠

grpc/grpc `7088419`、Bazel 8.7.0、Scope `//...` の warm query を OpenTelemetry SDK で計測した。
8 組の交互実行では、旧実装の Scope 全体の XML は中央値 1,326 ms、ツリー用 `label_kind` は 194 ms だった。
両方とも 11,398 件の label が一致し、出力はそれぞれ 67.5 MB と 0.91 MB だった。
この計測は Bazel の query 実行だけを含み、Zelith の画面表示や詳細クリック後の待ち時間は含まない。

使用側の表示要件を取り下げたため、選択時に Scope 全体を再取得する必要がなくなった。
選択した rule の属性に加え、直接の source file を取得して入力ファイルを正しく分類する。

変更前は Zelith `e304207`、変更後は同じ revision に本変更を適用した debug build を使った。
両方とも grpc/grpc `7088419`、Bazel 8.7.0、Scope `//...`、一覧取得後の warm cache で、`//:add_port` と `//:alts_util` を各版で計 8 回選択した。
旧版の順序は alts / add / add / alts / add / alts / add / alts、新版は add / alts の交互だった。
OTEL は各選択の `target.detail.request` span の終了時刻と開始時刻の差を取った。
画面観測は操作ツールの click 開始から、macOS の accessibility tree に選択 target の見出しが現れるまでを測った。操作ツールの待ち時間も含む。
旧実装の `target.detail.request` は中央値 3,573 ms (範囲 1,969–5,046 ms)、変更後は 161 ms (158–217 ms) だった。
画面で詳細を確認できるまでの観測値は中央値 3,739 ms (2,057–5,147 ms) から 562 ms (538–678 ms) になった。
OTEL 値は backend の所要時間であり、画面表示時間は別の観測値である。
変更前は測定中に負荷が揺れたため、前後の中央値は参考値とする。変更後の `bazel.query` は中央値 160 ms、`snapshot.build` は 0.1 ms 以下だった。

Query Editor の外部 label と属性名の補完は、従来の全件 XML の辺に依存していた。
初回一覧にはその情報がないため、これらの入力は手入力とする。
Scope 内の target label と rule class の補完は一覧から作る。
