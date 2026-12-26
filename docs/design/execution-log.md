# Zelith 設計: Bazel の execution log を実行ごとに保存する

_Codex_
_Last update: 2026/12/26_
_Status: In Review_

## Goal

元のログが上書きされた後も、ビルド間の実行条件の差からキャッシュミスの原因を調べられるようにする。

### Non Goals

Bazel の出力先の管理、リモートログの取得、ログの解析と表示は対象外とする。

## Background

Bazel の **execution log** には、[コマンドの入力ファイル、引数、環境変数](https://github.com/bazelbuild/bazel/blob/master/src/main/protobuf/spawn.proto)などが記録される。
[キャッシュミスの調査](https://bazel.build/remote/cache-remote)では、これらの値をビルド間で比較する。
出力先を再利用すると、パスだけでは前回の値を復元できない。

## Overview

Zelith は compact 形式の execution log をプロファイルと一緒に保存する。

Bazel は **Build Event Protocol（BEP）** の `BuildToolLogs` イベントで、プロファイルとログの場所を通知する。

Zelith は受信時にローカルファイルをコピーし、イベントから execution log の項目を取り除く。

```mermaid
flowchart LR
  A[BuildToolLogs] -->|ローカル URI| B[ファイルをコピー]
  subgraph H[実行ごとの履歴]
    C[profile.json.gz]
    D[execution_log.binpb.zst]
    E[bep.binpb.zst]
  end
  B --> C
  B --> D
  A -->|execution log の項目を除く| E
```

## Detailed Design

### コピー元の識別

`BuildToolLogs` の項目名 `execution_log.binpb.zst` でログを識別し、その項目の `file://` URI から読み取る。
利用者が指定した出力先も、Bazel が実行ごとに生成した出力先も使える。

### 保存と読み出し

ログは圧縮したまま受信試行ごとに保存する。上限は 64 MiB とする。
保存する BEP からは、ローカル参照、リモート参照、埋め込みのいずれでも compact 形式の execution log の項目を除く。コマンド行にはパスが残り得る。

再送でログを上書きしない。コピーに失敗してもイベントの記録は続ける。
ログを読み出せるのは受信完了後に限る。閲覧範囲はプロファイルと同じとする。

## Alternatives Considered

専用パスだけを許可すれば、イベントが指定できる読み取り先を制限できる。
ただし、全ワークスペースが同じファイルに書き込むため、並行ビルドでログが上書きされる。

## Caveats

Zelith はログ内の実行 ID を照合しない。並行ビルドで出力先を共有すると、別の実行のログが残り得る。
コピー開始時に上限を超えているログは保存しない。コピーが途中で失敗すると、不完全なファイルが残り得る。

## Security Concerns

Zelith はシンボリックリンクをたどり、実行ユーザー所有の通常ファイルだけをコピーする。
[ローカルの Build Event Service](../security.md#2-local-build-event-service-bes) は送信元を認証しない。偽のイベントでも、この条件を満たす任意のファイルを指定できる。

## Privacy Concerns

ビルド間の差を保つため、引数や環境変数をマスクしない。認証情報も履歴に残り得る。
Zelith はコピーを外部に送信しない。同じ Git `origin` を持つワークスペースでは履歴を共有する。
[保存の停止とコピーの削除手順](../security.md#compact-execution-logs)をセキュリティガイドに示す。

## Test Plan

- 環境変数を変えて同じ出力先で 2 回ビルドし、元ファイルを削除しても各コピーが当時の出力と一致することを確かめる。
- 別々の出力先で並行ビルドし、保存後に各ログの実行 ID を対応するプロファイルと照合する。
- 上限を超えるログを指定し、BEP とプロファイルだけが残ることを確かめる。
