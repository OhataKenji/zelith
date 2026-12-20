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
   - **DB 変更時・SQLite 更新時:** テスト環境で直前の配布版を使ってビルドし、更新後に History の詳細と Analytics を確認します。旧版で自動移行した DB がある場合は、その DB でも確認します。新しいビルドを追加し、再起動後も両方の履歴を開けることを確認します。旧版で開けなくなる DB や、更新後に表示できなくなる成果物はリリースノートに明記します。
   - **DB v5 の初回配布時:** [README](../README.md#step-1-install) と同じく、移行後の履歴は旧版では開けないことと、旧形式の失敗テストログはディスクに残るものの画面で閲覧できなくなることの両方を記載します。

## 公開後に Homebrew を更新する

このリポジトリが Tap です。DMG と両方の AppImage の公開後に [Casks/zelith.rb](../Casks/zelith.rb) を更新します。

1. `src-tauri/tauri.conf.json` のバージョンが公開したものと一致することを確認します。リポジトリのルートで 3 ファイルの名前と SHA-256 を取得します。

   ```sh
   version=$(jq -er '.version | strings | select(length > 0)' src-tauri/tauri.conf.json)
   gh api "repos/OhataKenji/zelith/releases/tags/v${version}" \
     --jq '.assets[] | select(.name | endswith(".dmg") or endswith(".AppImage")) | [.name, .digest] | @tsv'
   ```

2. `version` にタグから先頭の `v` を除いた値を入れます。`sha256` の各欄に `sha256:` を除いた値を入れます。

   - macOS の `_aarch64.dmg` は `arm` に入れます。
   - Linux の `_aarch64.AppImage` は `arm64_linux` に入れます。
   - Linux の `_amd64.AppImage` は `x86_64_linux` に入れます。

3. 変更を `main` にマージしたら、次のコマンドで 3 ファイルを取得し、バージョンとハッシュを確認します。Tap の登録と Cask の信頼設定だけで検証できます。Zelith のインストールは不要です。

   ```sh
   brew tap ohatakenji/zelith https://github.com/OhataKenji/zelith.git
   brew trust --cask ohatakenji/zelith/zelith
   brew update
   brew fetch --cask --os=macos --arch=arm ohatakenji/zelith/zelith
   brew fetch --cask --os=linux --arch=arm ohatakenji/zelith/zelith
   brew fetch --cask --os=linux --arch=intel ohatakenji/zelith/zelith
   ```
