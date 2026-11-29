# Release guide

## 初回設定

### 1. Developer ID Application 証明書の作成と書き出し

1. Mac のキーチェーンアクセスで証明書署名要求（CSR）を作成します。
2. Apple Developer の Certificates, IDs & Profiles で `Developer ID Application` 証明書を作成し（Account Holder 権限が必要）、CSR をアップロードして `.cer` をダウンロードします。
3. ダウンロードした `.cer` を開き、キーチェーンアクセスの `login` キーチェーンに取り込みます。
4. `login` キーチェーンの「自分の証明書」から Developer ID Application 証明書と秘密鍵を選び、パスワード付きの `.p12` としてリポジトリの外へ書き出します。

### 2. App Store Connect API キーの作成

1. App Store Connect の「ユーザーとアクセス → 統合 → App Store Connect API」で、アクセス権 `Developer` の API キーを作成します。
2. 画面上部の Issuer ID、キー一覧の Key ID を控え、`.p8` 秘密鍵ファイルをリポジトリの外へダウンロードします（ダウンロードは一度のみ）。

### 3. GitHub Actions Secrets の登録

リポジトリの Settings → Secrets and variables → Actions に次の Secrets を登録します。

| Secret                       | 値                                    |
| ---------------------------- | ------------------------------------- |
| `APPLE_CERTIFICATE`          | `.p12` の Base64 文字列               |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` 書き出し時に設定したパスワード |
| `APPLE_API_KEY`              | App Store Connect API の Key ID       |
| `APPLE_API_ISSUER`           | App Store Connect API の Issuer ID    |
| `APPLE_API_KEY_P8`           | ダウンロードした `.p8` ファイルの内容 |

GitHub CLI で証明書と `.p8` キーを登録する例です。

```sh
openssl base64 -A -in /path/to/certificate.p12 | gh secret set APPLE_CERTIFICATE --repo OhataKenji/zelith
gh secret set APPLE_API_KEY_P8 --repo OhataKenji/zelith < /path/to/AuthKey_XXXXXXXXXX.p8
```

詳細は[Tauri の macOS 署名ガイド](https://v2.tauri.app/distribute/sign/macos/)と[Apple の配布パッケージ作成・公証ガイド](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)を参照してください。

## リリース

1. `src-tauri/tauri.conf.json`と`src-tauri/Cargo.toml`のバージョンをそろえ、次のコマンドで更新した`Cargo.lock`と一緒に`main`へマージします。

   ```sh
   cargo update --manifest-path src-tauri/Cargo.toml --workspace
   ```

2. リリースするコミットの `CI` と `Build` の成功を確認し、`Actions → Release → Run workflow`で`main`を選びます。
   実行ごとに新しいドラフトを作成します。公開済みのタグは使えません。
3. macOS（署名済み DMG / 公証済みアプリ）と Linux 2 環境のビルド・アップロードがすべて成功したことを確認します。
   失敗した場合は、同じ実行で `Re-run failed jobs` を選び、同じドラフトへアップロードし直します。
4. この実行で作成したドラフトのタグ対象が実行のコミット SHA と一致することを確認します。
   そのドラフトの 5 ファイルを以下の手順で検証し、変更内容を追記して `Publish release` を押します。

## パッケージの確認

- **macOS（Apple Silicon）:** ダウンロードした DMG が警告なく開けることを確認します（初回実リリース時に必ず確認）。DMG から Applications へコピーして Finder で初回起動し、インターネットからダウンロードしたアプリの通常確認ダイアログ（「開く」）だけで起動でき、Gatekeeper によるブロック（開発元未確認や「プライバシーとセキュリティ」での許可が必要になる状態）が起きないことを確認します。必要に応じて `xcrun stapler validate /Applications/Zelith.app` と `spctl --assess --type execute -vv /Applications/Zelith.app` でも署名・公証を確認できます。
- **Linux（x86_64、ARM64）:** 各環境でAppImageに実行権限を付けて起動し、`.deb`もファイル名を指定してインストールし、起動します（`sudo apt install ./ファイル名.deb`）。
- **全パッケージ:** Bazelの検出、ターゲット検索、ビルドとキャンセル、再起動後の履歴を確認します。
