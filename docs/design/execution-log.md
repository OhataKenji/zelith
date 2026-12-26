# Zelith 設計: Bazel の execution log の保存

_Codex_
_Last update: 2026/12/26_
_Status: In Review_

## Goal

次のビルドが元ファイルを上書きしても、キャッシュミスの調査に使う execution log を実行ごとに残す。

### Non Goals

Bazel の出力先の管理、リモートログの取得、ログの解析、Invocation Detail と Compare での表示は含めない。

## Background

Bazel の **execution log** には、各処理の入力、引数、環境変数、キャッシュのヒット有無が記録される。
[キャッシュミスの調査](https://bazel.build/remote/cache-remote)では、2 回のビルドの実行条件を比較する。
Bazel はプロファイルと compact 形式の execution log の場所を同じビルドイベント `BuildToolLogs` で通知する。

## Overview

Zelith はプロファイルと同様に、Bazel が通知したローカルファイルを自動でコピーする。
利用者がすでに `--execution_log_compact_file` を設定していれば、Zelith 用の設定は不要である。

## Detailed Design

1. [受信処理](../../src-tauri/src/store/events.rs) は新規記録中に `BuildToolLogs` の項目名 `execution_log.binpb.zst` でログを識別する。コピー元はその項目の `file://` URI から取得する。元のディレクトリとファイル名は問わない。
2. 圧縮データをそのまま BEP とプロファイルの隣に `invocations/<id>/attempt/<number>/execution_log.binpb.zst` として保存する。コピーに失敗しても BEP の記録は続ける。
3. [読み出し](../../src-tauri/src/store/database.rs) はプロファイルと同じ閲覧範囲と受信完了の判定を使う。再送時は上書きしない。

## Alternatives Considered

全ワークスペースでコピー元を 1 つに固定すると、並行ビルドで別の実行のログを保存してしまう。
Bazel が通知した URI を使えば、利用者が指定した出力先も、[Bazel が実行 ID ごとに生成する出力先](https://github.com/bazelbuild/bazel/pull/31010)も同じ処理で扱える。

## Caveats

並行ビルドには別々の出力先を使う。同じファイルを上書きすると取り違えが起こり得る。Zelith はログ内の実行 ID を照合しない。
圧縮時の上限は 64 MiB とする。プロファイルと同様に、コピーが途中で失敗した場合は不完全なファイルが残り得る。

## Security Concerns

ローカルの Build Event Service（BES）は送信元を認証しない。
プロファイルと同様にリンクをたどり、開いたファイルが実行ユーザー所有の通常ファイルであることを確認する。
偽のイベントでも、その条件を満たすファイルを履歴にコピーさせることができる。

## Privacy Concerns

既存の設定で出力していたログも、引数や環境変数をマスクせずに保存する。認証情報も残り得るため、[BES 設定例](../../src/lib/BesSetup.svelte)のそばに注意を表示する。
保存する BEP からは該当項目を埋め込みデータごと取り除く。[保存範囲と削除手順](../security.md#compact-execution-logs)をセキュリティガイドに記載する。

## Test Plan

任意の出力先で環境変数を変えて 2 回ビルドし、元ファイルの削除後も各回のコピーが当時の出力と一致することを確認する。
別々の出力先を使う並行ビルドで、各履歴のプロファイルと execution log が同じ実行に属することを確認する。
