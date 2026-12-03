# Release guide

## 初回だけ: macOS の署名と公証を設定する（約30分）

1. [Developer ID 証明書](https://developer.apple.com/account/resources/certificates/list)を作ります。
   キーチェーンアクセスの`証明書アシスタント → 認証局に証明書を要求`で CSR を保存し、`Developer ID Application`を選んでアップロードします。
   ダウンロードした`.cer`を開いて`login`キーチェーンに追加し、証明書と秘密鍵をパスワード付きの`.p12`に書き出します。
2. 署名 ID を確認します。表示された`Developer ID Application: 名前 (TEAMID)`の全体を使います。

   ```sh
   security find-identity -v -p codesigning
   ```

3. [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api)の`Team Keys`で`Developer`ロールのキーを作り、`.p8`、Key ID、Issuer ID を控えます。
   `.p8`は一度しかダウンロードできません。
4. `Settings → Environments`で`macos-release`を作り、`Deployment branches and tags`を`main`だけに制限します。
5. 6つの Secret を`macos-release`だけに登録します。リポジトリの Secrets には登録しません。

   ```sh
   openssl base64 -A -in /path/to/certificate.p12 | gh secret set APPLE_CERTIFICATE --env macos-release
   gh secret set APPLE_CERTIFICATE_PASSWORD --env macos-release
   gh secret set APPLE_SIGNING_IDENTITY --env macos-release
   gh secret set APPLE_API_KEY --env macos-release      # Key ID
   gh secret set APPLE_API_ISSUER --env macos-release   # Issuer ID
   gh secret set APPLE_API_KEY_P8 --env macos-release < /path/to/AuthKey_XXXXXXXXXX.p8
   ```

完了の目安: `macos-release`に6つの Secret が表示されます。`.p12`と`.p8`はパスワードマネージャーなど安全な場所に保管し、作業フォルダーから削除します。

## リリースする（約20分）

1. `src-tauri/tauri.conf.json`と`src-tauri/Cargo.toml`のバージョンをそろえ、次のコマンドで更新した`Cargo.lock`と一緒に`main`へマージします。公開済みのバージョンは使えません。

   ```sh
   cargo update --manifest-path src-tauri/Cargo.toml --workspace
   ```

2. `Actions → Release → Run workflow`で`main`を選びます。
3. 3環境のビルドがすべて成功したことを確認します。失敗した場合は`Re-run failed jobs`で同じドラフトにアップロードし直します。同じバージョンを新しいコミットで実行し直す場合は、先に古いドラフト`Zelith vX.Y.Z`を削除します。
4. ドラフト`Zelith vX.Y.Z`のタグ対象コミットが実行のコミット SHA と一致することを確認し、5ファイルを以下の手順で検証して変更内容を追記し、`Publish release`を押します。

## パッケージの確認

- **macOS（Apple Silicon）:** ブラウザーでDMGをダウンロードし、Applicationsへコピーして Finder で起動します。通常の確認ダイアログで`開く`を押すだけで起動できれば成功です。ブロックされた場合は公開せず、次の結果を確認します。

  ```sh
  xcrun stapler validate /Applications/Zelith.app
  spctl --assess --type execute --verbose /Applications/Zelith.app
  ```

- **Linux（x86_64、ARM64）:** 各環境でAppImageに実行権限を付けて起動し、`.deb`もファイル名を指定してインストールし、起動します（`sudo apt install ./ファイル名.deb`）。
- **全パッケージ:** Bazelの検出、ターゲット検索、ビルドとキャンセル、再起動後の履歴を確認します。
