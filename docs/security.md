# 実行履歴に残る情報

Zelith は Bazel の [Build Event Protocol（BEP）](https://bazel.build/remote/bep) で受け取った環境変数の値と、既知の認証用フィールドの値を保存前にマスクします。
対象は BEP のフィールド、オプション名、メタデータのキーで決まります。
たとえば、`--test_env` で渡した値をテストが標準出力に書くと、**ログには元の値が残ります**。

| 記録された場所   | 入力例                         | 保存内容                      |
| ---------------- | ------------------------------ | ----------------------------- |
| 環境変数の指定   | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| 認証ヘッダー     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| テストの標準出力 | `TOKEN=demo`                   | `TOKEN=demo`                  |

## 保存時の処理

Zelith は受信したイベントをマスクしてから、SQLite の履歴項目を取り出し、`bep.binpb.zst` にイベントを書き込みます。
途中で切断された場合も、保存済みの部分には同じ規則が適用されます。
この処理は Bazel に渡す値や、Bazel が別途出力するファイルを変更しません。

マスクの対象となるイベントは再エンコードするため、Zelith の protobuf 定義にないフィールドは残りません。
それ以外のイベントは元のバイト列で保存します。
ターゲット、実行結果、所要時間、キャッシュ統計などは引き続き分析に使えます。

## Tier 0：環境変数とコマンドラインの複製

Bazel は、利用者がコマンドラインに書いていない環境変数も報告することがあります。
Zelith は変数名で例外を設けず、次の値を `<REDACTED>` に置き換えます。

- **環境変数**：`--client_env`、`--action_env`、`--host_action_env`、`--repo_env`、`--test_env`、`--run_env` の代入値と `ExecRequestConstructed.environment_variable` の値。変数名は残します。
- **コマンドラインの原文**：`BuildStarted.options_description`、`UnstructuredCommandLine.args`、ラッパーが渡す `tool` コマンドラインの内容。
- **原文を含み得るオプション**：`--default_override`、`--invocation_policy`、`--experimental_tool_command_line` の値全体と、メタデータの `EXPLICIT_COMMAND_LINE` の値。

`--test_env=NAME`（継承）と `--test_env==NAME`（解除）はそのまま残します。
`--test_env=NAME=` は空文字列の代入なのでマスクします。

## Tier 1：認証用のオプションと URL

- **ヘッダー**：`--bes_header`、`--remote_header`、`--remote_cache_header`、`--remote_exec_header`、`--remote_downloader_header` は、ヘッダー名も含めてオプションの値全体をマスクします。
- **レジストリ**：`--remote_default_exec_properties` のうち、`container-registry-username` と `container-registry-password` の値をマスクします。
- **リモートキャッシュとリモート実行の URL**：`--remote_cache`、`--remote_http_cache`、`--remote_executor`、`--remote_downloader`、`--experimental_remote_downloader`、`--experimental_remote_output_service`、`--remote_proxy`、`--remote_cache_proxy` が対象です。
- **Build Event Service（BES）の URL**：`--bes_backend`、`--bes_proxy`、`--bes_results_url` が対象です。
- **Git リポジトリの URL**：メタデータの `REPO_URL`、`GIT_URL`、`GIT_REPOSITORY_URL`、`CI_REPOSITORY_URL`、`CIRCLE_REPOSITORY_URL`、`BUILDKITE_REPO`、`GITHUB_REPOSITORY`、`TRAVIS_REPO_SLUG` が対象です。

対象の URL ではユーザー情報、クエリ、フラグメントをマスクし、接続先を比較できるようにホスト名、ポート、パスを残します。
たとえば `https://user@cache.example/project?key=demo` は `https://<REDACTED>@cache.example/project?<REDACTED>` になります。
Git の `user@host:path` 形式でもユーザー名をマスクします。
URL の解析に失敗した場合は値全体をマスクしますが、パスに埋め込まれた秘密値や独自形式の文字列は保護の対象外です。

## 同じ値が複数のフィールドにある場合

Tier 0 と Tier 1 の規則は、`OptionsParsed` の起動オプションとコマンドオプション（明示したものと有効なものの両方）、`invocation_policy` 内のフラグ値に適用します。
構造化コマンドラインでは、オプションの値 `option_value` と表示用の `combined_form` の両方をマスクします。
メタデータの規則は `--build_metadata`、`BuildMetadata`、`WorkspaceStatus` に適用し、`STABLE_` を付けたキーも対象にします。

## マスクの対象外

- **Tier 2（任意の設定と引数）**：`--define`、`--test_arg`、上記以外のメタデータや実行プロパティ、`bazel run` でプログラムに渡す引数、アクションのコマンドライン、成果物の URI などは、キー名や値から機密性を推測しません。
- **Tier 3（ビルドやテストの出力）**：`Progress.stdout`、`Progress.stderr`、エラーメッセージ、ファイルの内容、テストログ、プロファイルから秘密値を探しません。

たとえば `--announce_rc` で Bazel が再表示した設定値は、元のオプションがマスク対象でもログに残り得ます。
ビルドやテストから認証情報を出力しないようにしてください。

## 再実行と共有

Re-run は、記録された明示的なコマンドオプションのうち `<REDACTED>` を含むものを丸ごと除き、Run ダイアログで通知します。
必要な設定は実行前に確認してください。
Compare は、変数名や他のオプションに差があれば変更と判定します。
マスク後の表示が同じでも、元の値が等しいかどうかは判定できません。

**既存の履歴にはさかのぼって適用しません。**
完了した実行の再送でも保存済みのファイルは書き換わりません。
古い履歴では、表示や Re-run の初期値に元の値が現れる場合があります。

保存済みの BEP をコピーしても追加のマスクは行われません。
新旧を問わず、共有前にログや引数を含む実際の内容を確認してください。
認証情報を共有してしまった場合は、まずその認証情報を失効させてください。
手元の履歴を削除しても、コピーやバックアップに残る値は消えません。
