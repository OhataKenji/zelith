# Release guide

## 初回だけ: Appleの署名を設定する（約30分）

1. [Tauriの手順](https://v2.tauri.app/distribute/sign/macos/)で`Developer ID Application`証明書を作り、パスワード付き`.p12`に書き出します。
2. App Store Connectで`Developer`ロールのAPIキーを作り、`.p8`、Key ID、Issuer IDを控えます。
3. `Settings → Environments`で`main`だけに限定した`macos-release`を作り、6つのSecretを登録します（リポジトリのSecretsには登録しません）。

   ```sh
   openssl base64 -A -in certificate.p12 | gh secret set APPLE_CERTIFICATE --env macos-release
   gh secret set APPLE_CERTIFICATE_PASSWORD --env macos-release
   gh secret set APPLE_SIGNING_IDENTITY --env macos-release # security find-identity -v -p codesigning の "Developer ID Application: …" 全体
   gh secret set APPLE_API_KEY --env macos-release          # Key ID
   gh secret set APPLE_API_ISSUER --env macos-release       # Issuer ID
   gh secret set APPLE_API_KEY_P8 --env macos-release < AuthKey_XXXXXXXXXX.p8
   ```

完了の目安: `macos-release`に6つのSecretが表示されます。

## リリースする（約30分）

1. `src-tauri/tauri.conf.json`と`src-tauri/Cargo.toml`のバージョンを上げ、`cargo update --manifest-path src-tauri/Cargo.toml --workspace`で更新した`Cargo.lock`と一緒に`main`へマージします。
2. `Actions → Release → Run workflow`で`main`を実行します。この実行のコミットを指すドラフトが作られ、3環境がそのドラフトにパッケージを追加します。
3. macOSジョブはアプリの公証チケットとGatekeeperの判定を確認します。3環境のジョブが成功し、ドラフトのタグ対象が実行のコミットSHAで、5ファイルあることを確認します。失敗したジョブは`Re-run failed jobs`で同じドラフトに再実行します。新しいコミットで同じバージョンを作り直す場合は古いドラフトを先に削除します。
4. 次のパッケージ確認をして、`Publish release`を押します。
   - **macOS:** ブラウザーでダウンロードしたDMGからApplicationsへコピーし、確認ダイアログの`開く`だけで起動できること。
   - **Linux:** x86_64とARM64でAppImageと`.deb`（`sudo apt install ./ファイル名.deb`）が起動すること。
   - **全パッケージ:** Bazelの検出、ターゲット検索、ビルドとキャンセル、再起動後の履歴。
