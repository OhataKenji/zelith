# Zelith 設計: Bazel の execution log の保存

_Codex_
_Last update: 2026/12/26_
_Status: In Review_

## Goal

次のビルドが元ファイルを上書きしても、キャッシュミスの調査に使う execution log を実行ごとに残す。

### Non Goals

並行ビルドへの対応、ログの解析、Invocation Detail と Compare での表示は含めない。

## Background

Bazel の **execution log** には、各処理の入力、引数、環境変数、キャッシュのヒット有無が記録される。
[キャッシュミスの調査](https://bazel.build/remote/cache-remote)には、条件の異なる 2 回のログが必要になる。
Bazel はプロファイルと compact 形式の execution log の場所を同じビルドイベント `BuildToolLogs` で通知する。

## Overview

Zelith はプロファイルと同じタイミングで execution log をコピーする。
保存先は BEP とプロファイルがある `invocations/<id>/attempt/<number>/` とし、受信完了後に履歴から開けるようにする。

## Detailed Design

1. 利用者は [Settings](../../src/lib/BesSetup.svelte) の設定例を対象ワークスペースの個人用 `.bazelrc` に加える。
2. [受信処理](../../src-tauri/src/store/events.rs) は新規記録中に `BuildToolLogs` を受け取ると、`execution_log.binpb.zst` がアプリデータ直下の同名ファイルを指す場合だけ圧縮データをそのままコピーする。コピーに失敗してもビルドイベントの記録は続ける。
3. [履歴の読み出し](../../src-tauri/src/store/database.rs) はプロファイルと同じ閲覧範囲と受信完了の判定を使う。再送で上書きせず、ファイルがなくても以前の受信回には戻らない。

## Alternatives Considered

受信完了時に先頭のメッセージを展開して実行 ID を照合すれば、別のビルドによる上書きの一部を検出できる。
順に実行する用途に絞り、受信中の参照の保持とログの解析を省く。
Bazel 8.7 では `BuildToolLogs` が最終イベントとは限らない。受信完了の判定は読み出し時に行う。

## Caveats

圧縮時の上限は 64 MiB とする。全ワークスペースが出力先を共有する。並行実行や受信のタイムアウトで、別の実行のログを保存することがある。
プロファイルと同様に、コピーが途中で失敗した場合は不完全なファイルが残り得る。

## Security Concerns

ローカルの Build Event Service（BES）は送信元を認証しない。
execution log のコピー元はアプリデータ内の専用ファイルに限定し、[既存のファイル操作](../../src-tauri/src/securefs.rs)でリンクを拒否する。

## Privacy Concerns

引数と環境変数の差を調べられるように値をマスクしない。認証情報も残り得る。
ログの参照や埋め込みデータは BEP の保存前に取り除く。[保存範囲と削除手順](../security.md#optional-execution-logs)を設定時に示す。

## Test Plan

実際の Bazel で環境変数を変えて 2 回ビルドする。元ファイルを削除した後も、各回のコピーが当時の出力と一致し、プロファイルも読めることを確認する。
