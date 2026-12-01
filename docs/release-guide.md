# Release guide

通常リリースは[リリース](#リリース)から始める。初回のみ[初回設定](#初回設定)を先に完了する。

## 初回設定（所要時間: 約 15 分・初回のみ）

### 1. Developer ID 証明書を `.p12` に書き出す（約 5 分）

1. Mac の **キーチェーンアクセス** で CSR を作成する。
2. [Apple Developer Certificates](https://developer.apple.com/account/resources/certificates/list) で `Developer ID Application` 証明書を作成する（Account Holder 権限が必要）。
3. ダウンロードした `.cer` を開き、`login` キーチェーンへ取り込む。
4. **自分の証明書** から証明書と秘密鍵を選び、パスワード付きの `.p12` としてリポジトリ外へ書き出す。
5. ターミナルで `security find-identity -v -p codesigning` を実行し、`"Developer ID Application: ..."` の証明書名を控える。

完了の目安: `/path/to/certificate.p12` と `Developer ID Application: ...` の証明書名が手元にある。

### 2. App Store Connect API キーを作成する（約 3 分）

1. [App Store Connect → ユーザーとアクセス → 統合 → App Store Connect API](https://appstoreconnect.apple.com/access/integrations/api) を開く。
2. アクセス権 `Developer` でキーを作成する。
3. 画面上部の `Issuer ID` と一覧の `Key ID` を控え、`.p8` をリポジトリ外へダウンロードする（ダウンロードは一度のみ）。

完了の目安: `Issuer ID`、`Key ID`、`AuthKey_XXXXXXXXXX.p8` が手元にそろっている。

### 3. GitHub Environment と Secrets を登録する（約 5 分）

1. `Settings → Environments → New environment` で `macos-release` を作成し、`Deployment branches and tags` を `Selected branches and tags` → `main` に制限する（Linux ランナーへ Apple Secrets を渡さないため、Repository secrets ではなく Environment secrets のみに置く）。
2. 次のコマンドで 2 つを `macos-release` へ登録する（リポジトリ外に置いたファイルを指定）。

```sh
openssl base64 -A -in /path/to/certificate.p12 | gh secret set APPLE_CERTIFICATE --repo OhataKenji/zelith --env macos-release
gh secret set APPLE_API_KEY_P8 --repo OhataKenji/zelith --env macos-release < /path/to/AuthKey_XXXXXXXXXX.p8
```

3. 残り 4 つを `Settings → Environments → macos-release → Environment secrets`（または `gh secret set ... --env macos-release`）で登録する。

| Secret                       | 値                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `APPLE_CERTIFICATE`          | `.p12` の Base64 文字列                                                                                |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` 書き出し時に設定したパスワード                                                                  |
| `APPLE_SIGNING_IDENTITY`     | `security find-identity -v -p codesigning` の証明書名（例: `Developer ID Application: Name (TEAMID)`） |
| `APPLE_API_KEY`              | App Store Connect API の Key ID                                                                        |
| `APPLE_API_ISSUER`           | App Store Connect API の Issuer ID                                                                     |
| `APPLE_API_KEY_P8`           | ダウンロードした `.p8` ファイルの内容                                                                  |

完了の目安: `macos-release` Environment（`main` 限定）に上記 6 件がすべて登録され、Repository secrets には重複がなく、手元の `.p12` / `.p8` ファイルを安全な場所へ退避または削除済み。
参考: [Tauri macOS 署名ガイド](https://v2.tauri.app/distribute/sign/macos/)

## リリース（所要時間: 約 15〜20 分・ビルド待ち含む）

1. `src-tauri/tauri.conf.json` と `src-tauri/Cargo.toml` のバージョンをそろえる。
2. `Cargo.lock` を更新して `main` へマージする。

   ```sh
   cargo update --manifest-path src-tauri/Cargo.toml --workspace
   ```

3. `main` コミットの `CI` と `Build` が緑なのを確認し、`Actions → Release → Run workflow` を `main` で実行する。
4. macOS（署名済み DMG / 公証済みアプリ）と Linux 2 環境の成功を待つ（約 10 分）。失敗時は同じ実行で `Re-run failed jobs` を押す。
5. 作成されたドラフト（`Zelith vX.Y.Z`）のタグ対象 SHA が実行コミットと一致し、5 ファイルが揃っていることを確認したうえで[パッケージの確認](#パッケージの確認)を終えてから変更内容を追記し、`Publish release` を押す。

完了の目安: GitHub Releases に公開済みリリースと 5 ファイルが表示されている。

## パッケージの確認（所要時間: 約 5 分）

1. **macOS DMG（初回実リリース時に必ず確認）:** ダウンロードした DMG が警告なく開けることを確認する。
2. **macOS 起動:** `Zelith.app` を Applications へコピーして Finder で起動する。通常の「開く」ダイアログだけで起動でき、Gatekeeper によるブロック（開発元未確認や「プライバシーとセキュリティ」での許可要求）が起きなければ合格。
3. **macOS 署名確認（任意）:**

   ```sh
   xcrun stapler validate /Applications/Zelith.app
   spctl --assess --type execute -vv /Applications/Zelith.app
   ```

4. **Linux（x86_64 / ARM64）:** AppImage に実行権限を付けて起動し、`.deb` を `sudo apt install ./ファイル名.deb` で入れて起動する。
5. **共通動作:** Bazel 検出・ターゲット検索・ビルドとキャンセル・再起動後の履歴表示を確認する。

完了の目安: 必須項目（任意の確認を除く）がすべて問題なく動作した。次: ドラフト画面で変更内容を追記して `Publish release` を押す。
