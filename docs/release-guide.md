# Release guide

## 初回設定

キーチェーンアクセスの「自分の証明書」から Developer ID Application 証明書と秘密鍵を、パスワード付きの `.p12` として書き出します。
書き出し先はリポジトリの外にします。
リポジトリの Settings → Secrets and variables → Actions に次の Secrets を登録します。

| Secret | 値 |
| --- | --- |
| `APPLE_CERTIFICATE` | `.p12` の Base64 文字列 |
| `APPLE_CERTIFICATE_PASSWORD` | 書き出し時に設定したパスワード |
| `APPLE_ID` | Apple Account のメールアドレス |
| `APPLE_PASSWORD` | Apple Account のアプリ用パスワード |
| `APPLE_TEAM_ID` | Apple Developer Program の Team ID |

GitHub CLI で `APPLE_CERTIFICATE` を登録するには、Base64 を標準入力で直接渡します。

```sh
openssl base64 -A -in /path/to/certificate.p12 | gh secret set APPLE_CERTIFICATE --repo OhataKenji/zelith
```

[Tauri の CI 署名ガイド](https://v2.tauri.app/distribute/sign/macos/#signing-in-cicd-platforms)と[Apple のアプリ用パスワードの作成手順](https://support.apple.com/102654)を参照してください。

## リリース

1. `src-tauri/tauri.conf.json`と`src-tauri/Cargo.toml`のバージョンをそろえ、次のコマンドで更新した`Cargo.lock`と一緒に`main`へマージします。

   ```sh
   cargo update --manifest-path src-tauri/Cargo.toml --workspace
   ```

2. リリースするコミットの `CI` と `Build` の成功を確認し、`Actions → Release → Run workflow`で`main`を選びます。
   同じバージョンとコミットのドラフトがあれば再利用します。公開済みのタグは使えません。
3. macOS の署名と公証、Linux 2 環境のビルド、全パッケージのアップロードが成功すると、自動で公開します。
   失敗した場合は、同じ実行で `Re-run failed jobs` を選びます。

## パッケージの確認

- **macOS（Apple Silicon）:** DMGからApplicationsへコピーし、Finderで起動します。
- **Linux（x86_64、ARM64）:** 各環境でAppImageに実行権限を付けて起動し、`.deb`もファイル名を指定してインストールし、起動します（`sudo apt install ./ファイル名.deb`）。
- **全パッケージ:** Bazelの検出、ターゲット検索、ビルドとキャンセル、再起動後の履歴を確認します。
