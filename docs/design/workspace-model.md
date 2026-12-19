# Bazel ルートごとの Workspace と履歴の自動グループ化

Zelith では、**1 つの Bazel ルートを 1 つの Workspace として開く**。
同じリポジトリを複数の場所に複製した場合や、1 つのリポジトリに複数の Bazel ルートがある場合は、それぞれ別の Workspace になる。

History と Analytics は、この端末で取得した実行記録のうち、Git の `origin` の取得 URL（`repo_url`）が一致するものをまとめて表示する。
**Bazel root** フィルターは Git ルートからの相対パス、**Workspace** フィルターは個別の実行元を指定する。
どちらを変えても、コマンドの実行先やターゲットの探索先は変わらない。

## どこを開き、何をまとめるか

次の構成で `primary/app` を選ぶと、Zelith はその場所で Bazel を実行する。
Git ルートの選択や登録を先に求めない。
親の `primary` 自体にも Bazel ルートがあれば、それも別に開ける。

```text
primary/                     Git の作業ツリー
├── MODULE.bazel             ルート .
├── app/
│   ├── MODULE.bazel         ルート app
│   └── pkg/BUILD            app 内のパッケージ
└── tools/
    └── MODULE.bazel         ルート tools
```

`feature` は `primary` と同じリポジトリの別の worktree、`second` は同じリポジトリの別の clone とする。
同じ日に次の 5 か所で `bazel test //:test` を 1 回ずつ実行したとする。
表の shop と other は、それぞれ異なる origin URL の略記である。

| Workspace     | repo_url | 相対パス | 所要時間 | primary/app からの既定の表示 |
| ------------- | -------- | -------- | -------: | ---------------------------- |
| primary/app   | shop     | app      |    12 秒 | 含む。現在の実行先           |
| feature/app   | shop     | app      |    14 秒 | 含む                         |
| second/app    | shop     | app      |    16 秒 | 含む                         |
| primary/tools | shop     | tools    |   180 秒 | 含む                         |
| other/app     | other    | app      |    15 秒 | 別のリポジトリ               |

`primary/app` を開いたまま、次のように調査範囲を変えられる。

| Bazel root | Workspace       | History の件数 | Analytics の合計時間 |
| ---------- | --------------- | -------------: | -------------------: |
| All        | All             |           4 件 |               222 秒 |
| `app`      | All             |           3 件 |                42 秒 |
| `app`      | `primary/app`   |           1 件 |                12 秒 |
| All        | `primary/tools` |           1 件 |               180 秒 |

全体表示でも、ターゲット別の集計では `app` の `//:test` と `tools` の `//:test` を別の行にする。

## Bazel ルートを決める規則

Bazel はコマンドを実行する main repository のルートを workspace root と呼ぶ。
Zelith はこのディレクトリの正規化した絶対パスごとに、1 つの Workspace ID を割り当てる。
Bazel コマンド 1 回分の記録（Invocation）は、実行元が判明した時点でその Workspace ID を参照する。
端末から実行した場合は、Zelith の Build Event Service（BES）が受信する Build Event Protocol（BEP）のイベントから実行元を特定する。
Git が使えなくても Workspace を開いて実行できる。

| 場面                                               | Zelith の扱い                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| フォルダーを開く                                   | 選んだディレクトリ直下の境界ファイルを確認する。該当しなければ Bazel ルートを選ぶよう案内する。親への自動移動、子の再帰探索、一括起動はしない                                                                                                                                                                                   |
| 選んだ場所に複数の境界ファイルがある               | ディレクトリ単位で 1 つの Workspace とする                                                                                                                                                                                                                                                                                      |
| 普通のパッケージに `BUILD` や `BUILD.bazel` がある | それだけでは別の Workspace を作らない                                                                                                                                                                                                                                                                                           |
| Zelith から起動する                                | 登録した Workspace で実行する。取得した `bazel info workspace` や BEP の実行元と食い違えば、別の Workspace に結果を付け替えず不一致を表示する                                                                                                                                                                                   |
| 端末などから BES に届く                            | [BEP の BuildStarted](../../src-tauri/proto/bazel/src/main/java/com/google/devtools/build/lib/buildeventstream/proto/build_event_stream.proto) の `workspace_directory` を使う。`query` で欠けた場合は [既存の canonical command line からの復元](../../src-tauri/src/store/events.rs) を使う。実行元不明なら未帰属のままにする |

[Bazel 8.7](https://bazel.build/versions/8.7.0/external/overview) と [9.0](https://bazel.build/versions/9.0.0/external/overview) の資料は、境界ファイルとして `MODULE.bazel`、`REPO.bazel`、従来の `WORKSPACE`、`WORKSPACE.bazel` を挙げている。
[現在の Zelith](../../src-tauri/src/workspace.rs) は `REPO.bazel` を見ていないため、実装時に判定と案内をそろえる。
境界の検出だけで依存解決の成功は保証できない。
例えば従来の WORKSPACE による依存管理は [Bazel 8 で既定無効、9 で廃止](https://bazel.build/external/migration) された。
選択した環境の Bazel が返した診断を表示し、Zelith から境界ファイルを作成しない。

### 入れ子のルートの探索範囲

**子を単独で開けても、親の検索結果から子が消えるとは限らない。**
親の `//nested:inner` と子の `//:inner` が同じ BUILD ファイルから得られても、起点の Workspace とラベルは異なる。
親で得た結果を子の履歴に移したり、同じファイルを理由に 2 件の実行を重複扱いしたりしない。

[Bazel の除外設定](https://bazel.build/run/bazelrc) や [再帰パターンのシンボリックリンク探索](https://bazel.build/run/build) も取得結果に影響する。
Zelith のツリーは選択した Workspace での実際の query 結果から作る。
境界ファイルを見て独自に枝を除外したり、別の Workspace のツリーを合成したりしない。

### 同じディレクトリが依存先にもなる場合

[local_path_override](https://bazel.build/versions/8.7.0/rules/lib/globals/module) で、app が tools のソースを使う場合がある。
app の実行に含まれる外部依存の結果は app の実行に属する。
Bazel root を `tools` に絞った履歴には、tools を起点に実行した結果だけが残る。
[外部ラベルの名前解決](https://bazel.build/concepts/labels) は起点のリポジトリに依存する。
ローカルのパスやモジュール名の一致を理由に、外部ラベルを別の Workspace のラベルに変換しない。

## 自動グループ化

リポジトリのグループは `repo_url` の完全一致で決める。
`root_relpath` は Bazel root の絞り込みとターゲットの識別に使う。
どちらも Workspace の正規化した Bazel ルートを起点に取得する。

例えば `primary/app/pkg` から実行した結果でも、Bazel ルートが `primary/app` なら Git に渡すのは `primary/app` である。

```sh
git -C "$bazel_root" remote get-url origin
git -C "$bazel_root" rev-parse --show-prefix
```

[git remote get-url origin](https://git-scm.com/docs/git-remote) が返す最初の取得 URL を既存の `repo_url` とする。
Git が設定を展開した後の値から行末の改行だけを除く。
SSH と HTTPS、ホスト別名、大文字小文字、末尾の `.git` を独自に同一視しない。

[git rev-parse --show-prefix](https://git-scm.com/docs/git-rev-parse) は Git の作業ツリーの最上位から Bazel ルートまでの相対パスを返す。
成功時は行末の改行を除き、空文字列なら `.`、それ以外は末尾の `/` を除いた値を `root_relpath` とする。
パス中の空白は保持する。

| Bazel ルート           | `--show-prefix` の出力 | `root_relpath` |
| ---------------------- | ---------------------- | -------------- |
| `primary`              | 空文字列               | `.`            |
| `primary/app`          | `app/`                 | `app`          |
| `primary/services/app` | `services/app/`        | `services/app` |
| Git 管理外             | コマンド失敗           | 不明           |

Git にリポジトリの探索を任せる。
Zelith は clone と worktree を区別せず、ブランチも判定に使わない。
origin が未設定、空、取得不能、または安全に比較できない場合は `repo_url` を不明とし、その Workspace だけを表示する。
`--show-prefix` だけが失敗した場合は、同じ `repo_url` の全体表示に含める。
実行元は Workspace フィルターで選べるが、特定の相対パスには一致しない。
不明な値と Git 直下の `.` を区別する。

```text
同じリポジトリの範囲(A, B) =
    A.id = B.id
    または
    両方の repo_url が既知で A.repo_url = B.repo_url
```

### Workspace の保存と更新

[現行の SQLite スキーマ](../../src-tauri/src/store/database.rs) に加えるのは、`workspace.root_relpath`（`TEXT`、不明なら `NULL`）だけとする。
`workspace.canonical_path` の一意制約と `invocation.workspace_id` の参照を維持する。
同じパスを再登録したときは、既存の行の `repo_url` と `root_relpath` を更新する。
実行ごとにこの 2 項目のコピーは保存しない。

History と Analytics は、過去の実行も含めて参照先の Workspace に現在保存されている値で分類する。

| 操作                                  | Workspace ID と履歴の扱い                                                   |
| ------------------------------------- | --------------------------------------------------------------------------- |
| 同じディレクトリを symlink 経由で開く | 正規化後のパスが同じなら同じ ID を使う                                      |
| 同じパスで origin を変更する          | ID は変わらない。更新後は過去の実行も新しい `repo_url` のグループに入る     |
| 同じパスで Git ルートが変わる         | ID は変わらない。過去の実行にも更新後の `root_relpath` で絞り込みを適用する |
| Bazel ルートを別の絶対パスに移す      | 移動先は別の Workspace になる。過去の実行は移動前の Workspace に残る        |

同じパスを別プロジェクトに再利用した場合も、以前の実行と新しい実行は同じ Workspace に属する。

- 認証情報を含む origin を平文で新たに保存しない。安全に比較できない場合は Workspace 単独とする。
- [History](../../src-tauri/src/store/database.rs)、[Analytics と候補一覧](../../src-tauri/src/store/analytics.rs)、[実行中の一覧](../../src-tauri/src/state.rs) は同じリポジトリ判定を使う。個別の保存記録、ログ、Timing の閲覧もこの範囲で検証する。実行中のグループ番号は永続 ID に使わない。

## 画面での操作

上部の Workspace メニューで実行先を 1 つ選ぶ。
History と Analytics にはそれぞれ次のフィルターを置く。
どちらを操作しても実行先は変わらない。

| フィルター | 既定値 | 選択時の条件                                             |
| ---------- | ------ | -------------------------------------------------------- |
| Bazel root | All    | 保存した `root_relpath` が選択した相対パスと完全一致する |
| Workspace  | All    | 実行元の Workspace ID が選択した Workspace ID と一致する |

Bazel root の候補はリポジトリ内の既知の相対パスを重複なく並べる。
`.` は Git 直下だけを指す。
`app` を選んでも `app/tools` や `services/app` は含めない。
Workspace の候補は、Bazel root が All ならリポジトリ内のすべての Workspace、指定時はその相対パスに一致する Workspace とする。
同名の Workspace は親ディレクトリを含めて区別する。

```text
実行先        primary/app ▾

History
Bazel root    app ▾
Workspace     All (3) ▾
              ✓ All (3)
                primary/app
                feature/app
                second/app
```

- 両方を指定したら両方に一致する記録だけを表示する。Bazel root の変更で選択中の Workspace が候補から外れるときだけ、Workspace を All に戻す。
- 候補は日付や結果の絞り込みとは独立に取得する。現在値が All で、それ以上絞り込めないフィルターは省く。
- [画面ごとの条件](./navigation.md) は独立して保持する。グラフの日付を押すと、両フィルターを含む集計条件を History に渡す。
- [「戻る」「進む」](./navigation.md#workspace-をまたぐ戻る進む) はリポジトリのグループをまたいで訪問時の Workspace と条件を復元する。Workspace が All なら、後から加わった Workspace も条件に応じて含める。
- 各行と詳細に実行元を示す。Workspace A から別の Workspace B の結果を見ても Console と Stop は所有元 B に限る。再実行や定義の表示は B を明示的に開いてから行う。
- Compare の自動選択は同じ Workspace で同じコマンドと入力を使った直前の成功に限る。同じリポジトリ内で既知の `root_relpath` が一致すれば、別の Workspace も手動で選べる。

## 集計と検証

- リポジトリの範囲と両フィルターを、History の件数制限や Analytics の日別集計、ランキングの計算より先に適用する。
- 同じリポジトリ内のターゲット別集計には `root_relpath` とラベルを使う。パターン別の集計にも `root_relpath` を含める。相対パスが不明な場合は Workspace ごとに分ける。
- Analytics は開始日時のある保存記録を実行 ID ごとに 1 回数える。History はさらに実行中の処理と診断を表示できる。集計外の行と [表示上限](../../src-tauri/src/store/database.rs) を区別する。
- [相対パターン](https://bazel.build/run/build) は実行元が同じでも `working_directory` ごとに区別する。例えば `a` と `b` での `:test` をまとめない。入力の同一性を確認できなければ総件数に残し、自動比較や対象別ランキングから外す。
- 既定の [output base](https://bazel.build/remote/output-directories) はルートのパスに依存する。全体の p95 は個別の実行時間から計算し、性能調査では Workspace 別に絞れるようにする。

実装時は冒頭の 5 件を使い、各フィルターの組み合わせで表の件数と合計時間になることを確かめる。
全体表示のターゲット別集計は `app` が 42 秒、`tools` が 180 秒の 2 行になる。
同じ Bazel ルートの直下とパッケージ内から実行し、どちらも同じ `root_relpath` になることを確かめる。
同じパスで origin や相対パスを変更し、Workspace の行数と ID、既存の `invocation.workspace_id` が変わらず、更新後の値で過去の実行を検索、集計できることを確かめる。
さらに `--show-prefix` の空文字列と失敗、入れ子の親子、パスの再利用、別グループの実行を指定した場合の拒否をテストする。
[RepositoryScope](../../specs/RepositoryScope.tla)、[WorkspaceRegistration](../../specs/WorkspaceRegistration.tla)、[HistoryRow](../../specs/HistoryRow.tla)、[Analytics](../../specs/Analytics.tla) は実装と同時に更新する。
