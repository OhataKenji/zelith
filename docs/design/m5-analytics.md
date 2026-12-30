# M5: 日次集計グラフ

_Last update: 2026/12/20_ · _Status: Approved_

M4の保存済みrecordを日付ごとに集計し、件数・結果内訳・合計時間・所要時間の推移と、
Bazel ルートとコマンド引数（ターゲットパターンまたはクエリ式）の組ごとに合計時間の順位を表示する。新しい観測と保存状態は追加しない。

```mermaid
flowchart LR
    DB[("M4のrecord")] --> FILTER["Git-relative path / Workspace / 期間 / cmd / 結果"]
    FILTER --> SUMMARY["期間全体のカード"]
    FILTER --> COUNT["日次件数グラフ"]
    FILTER --> WAIT["日次合計時間"]
    FILTER --> DUR["日次p50/p95所要時間"]
    FILTER --> RANK["ルートと引数別の合計時間"]
    TGT["引数"] --> COUNT
    TGT --> SUMMARY
    TGT --> WAIT
    TGT --> DUR
```

## 表示と操作

- filterはGit-relative path、実行元のWorkspace、期間(既定30日、1〜366日)、cmd(既定は`build`/`test`/`run`、`*`で全command)、outcome(ok/failed/interrupted/unknown)、引数(完全一致)。
- InvocationsとAnalyticsのフィルター直下に共通のカードを置く。選択期間の実行数、合計時間、成功率、所要時間のP50とP95を表示する。履歴一覧の表示上限やピン留めは集計に影響しない。
- 画面見出しは「Analytics」、グラフ見出しは「Invocations」「Total duration」「Duration」とする。ランキングの見出し、列名、フィルターのラベルは「Command arguments」とする。
- Invocationsは日別件数をok/failed/interrupted/unknownの積み上げ棒で表示する。
- Total durationは日別の合計実行時間、Durationは日別のp50/p95所要時間を表示する。
- ランキングは[ルートと引数の組](./workspace-model.md#一覧と集計)ごとに所要時間を合計し、全体の上位 10 件を表示する。複数のパターンは結合した `target_pattern` 全体を使う。
- 引数列の右に Git-relative path 列を常に表示する。Git ルート直下は `.`、配下は相対パス、相対パスが不明なら `—` を表示する。
- All workspaces ではリポジトリ別に集計し、Repository 列を表示する。このときランキングは表示専用とする。
- それ以外では、行を選ぶと引数と Git-relative path で絞り込む。選択済みの Workspace は維持する。`—` の行では Git-relative path を Unknown にする。同じ行を再び選ぶと引数だけを解除する。
- SVGで日付と値の軸、期間を表示する。当日は「集計途中」と示す。
- AnalyticsとInvocationsはそれぞれ最後に使った条件を保持する。Workspaceを切り替えると両方の条件を初期値に戻す。日付の解除で直近30日に戻る。InvocationsのStatusはプロセスの状態も扱い、集計には使わない。StatusとResultは、All以外を選ぶともう一方がAllに戻る。Invocationsでは期間とStatusもFiltersの変更件数に含める。
- グラフの日付を選ぶと、AnalyticsのGit-relative path、実行元のWorkspace、cmd、Result（outcome）、引数をInvocationsにコピーする。Invocationsの期間は選択日、StatusはAllとし、Analyticsの条件は変えない。単日の履歴は所要時間の長い順に表示する。対象はInvocationsが読み込んだ直近の記録と実行中の処理に限る。
- zoom、crosshair、範囲選択、chartライブラリは追加しない。

## 集計ルール

[Invocationsと同じ範囲](./workspace-model.md#overview)から、Git-relative path と実行元の workspace_id で絞り込んでから集計する。
各条件の値は bound parameter で渡す。

基準は `started_at_ms`、dayはSQLの `date(started_at_ms / 1000, 'unixepoch', 'localtime')` とする。
期間はlocal日付の開始日以上、終了日の翌日未満で絞る。
現地日付と UTC 日付の差は最大 1 日なので、対象期間の前後 1 日を含めて UTC で index を引く。
期間に含まれるかを判定するときは、開始日とその前日、終了日とその翌日の記録だけを現地日付に変換する。
存在しない深夜0時や、日付をまたいで時計が戻る地域でも、日付ごとの件数を正確に数える。
固定86,400秒で日付境界を計算しない。
タイムゾーンと期間と表示を一致させ、OS設定変更はworkspaceを開き直したときに反映する。

期間全体の集計、日別集計、ランキングは SQLite で計算する。記録のない日は 0 件とする。
Invocationsでは一覧を先に表示し、カードは別に読み込む。集計が遅れたり失敗したりしても一覧を操作できる。
Analyticsではカードとグラフを同じ時点の履歴から集計する。
`invocation(workspace_id, started_at_ms DESC, id)` にindexを置き、途中切詰め、事前集計表、cache、OLAPは使わない。
percentileは昇順列に対するnearest-rankとし、対象がない日・引数は0とする。
カードのP50とP95は期間内の個々の所要時間から求める。成功率は `ok / (ok + failed)` とする。
選択期間の直前にある同じ日数の期間と比べ、成功率は差をポイント（pp）で、件数と時間は増減率を%で表示する。
比較に必要な値がない場合や、増減率の分母が0の場合は増減を表示しない。
所要時間の記録がなければ時間のカードに、成功率の分母が0なら成功率のカードに「—」を表示する。
経過時間は `finished_at_ms - started_at_ms` とし、終了時刻がないrecordは件数と結果には含め、
時間集計からは外す。負の経過時間は0に丸める。
引数の条件は期間全体と日別の集計に適用する。ランキングにはそれ以外の条件を適用する。
詳細fileの有無や読込/parse状態は集計に影響させない。
ビルドイベントに記録された開始時刻が既知のrecordを集計する。開始時刻がNULLなら日付を決められないため除外する。
結果は保存済みexit codeから `0=ok`、`8=interrupted`、その他は `failed`、NULLは `unknown` とする。
引数がないrecordは日別集計に含め、引数ランキングには含めない。
子processの終了やsignalからビルド結果を補完しない。

共通invocation表のすべてのcommandを一度ずつ集計する。
受信回の確定状態は集計条件に使わない。
起動元による優先や重複排除も行わない。

ビルド結果の送信後も動くプログラムの待ち時間は、ビルド時間へ加えない。
イベント本体とログは読み直さない。
未完了recordの終了保存や過去のrecordの追加で件数は変わり得る。
runnerの状態と成果物のparseは参照しない。
安全性と保存記録の扱いは[M4](./m4-invocation-history.md)と[全体構成](./overview.md#security-concerns)に従う。

## 確認すること

1. 複数workspace、期間、cmd、outcome、引数ごとの件数と時間。
2. 0件の日、複数record、結果不明、時間欠損と詳細削除でも件数が変わらないこと。
3. Unix ms、local日付、DST、タイムゾーン変更、当日の途中表示と過去の遅着。
4. 再集計時のfilter保持、SQL値のbound処理。
5. 日別と引数別の合計、p50/p95、ランキング順位と引数フィルタの独立性。
6. 共通invocation表の一回の集計、BES再送、ビルド結果とprocess終了の独立性。

5,000件の合成recordでworkspace/cmd/outcome/日付の分布、端末/OS、cold/warm、反復回数を残し、初期表示と再filterを測る。
切り詰めず正しい件数を確認し、支障があれば取得/集計/描画を分けて調べる。
固定SLOと新しい計測基盤は作らない。
