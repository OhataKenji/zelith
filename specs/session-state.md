# Session, Invocations, Analytics and Compare

The models below follow the state owners in `src/lib/session.ts` and its views. They share observable events such as a core push or a list reply. Each TLC configuration explores one owner or a small group of owners.

| Runtime state and transition                                                                                                                                          | Model and implementation check                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mount, retry initialization, install listeners, restore a workspace, replace its readers, accept a newer core revision, dispose                                       | [Subscription](Subscription.tla), [Workspace](Workspace.tla), [WorkspaceRegistration](WorkspaceRegistration.tla). Session tests use deferred transport replies, explicit open failures and A → B → A navigation.                                                                                                                                                                                |
| Submit immediately during discovery, stop a running command, drop pending launch focus after navigation, reject stale stop feedback                                   | [Launch](Launch.tla), [LaunchAdmission](LaunchAdmission.tla), [Invocation](Invocation.tla) and [HistoryRow](HistoryRow.tla). Session tests check dispatch, the workspace that owns Stop, and late replies. The native runtime owns the process.                                                                                                                                                 |
| Navigate between seven screens in two workspaces, change Query kind, edit filters or breakdown, select a module or invocation, open a chart day                       | [Navigation](Navigation.tla). Three entries stand for the 101-entry limit. The Invocations menu and chart days open the list without selecting a run. Back and Forward restore the workspace and view. The model also checks eviction and filter edits.                                                                                                                                         |
| Pick a target or package, follow a dependency, change options or travel                                                                                               | [TargetNavigation](TargetNavigation.tla). Three visits stand for the 101-entry limit. Three targets, one package, two tabs and two sets of build options exercise eviction, truncation, repeat picks and restoration.                                                                                                                                                                           |
| Refresh the tree, supersede a request, retain the tree on failure, accept a partial tree with a warning or keep a missing destination                                 | [TargetSnapshot](TargetSnapshot.tla). Three tokens represent outstanding refreshes. Scope and workspace changes retire all tokens. Only workspace changes clear selection. Two labels represent snapshot membership. Data and diagnostics can arrive independently.                                                                                                                             |
| Change target, inspector tab or build options during a read, defer work, retry and release the single read slot                                                       | [TargetLoader](TargetLoader.tla), [Reader](Reader.tla), [TargetRead](TargetRead.tla). [TargetLoader](TargetLoader.tla) follows the static detail and tab data readers in one workspace. A prior job may yet occupy the slot after its reader is replaced. [TargetRead](TargetRead.tla) checks one Bazel command for each request. Session tests verify option payloads and discovery admission. |
| Load workspace information, the module graph or visible repositories                                                                                                  | [Reader](Reader.tla), [ModuleSelection](ModuleSelection.tla), [Modules](Modules.tla). Graph replies resolve the latest destination key, including the root. The workspace retains the module selection and repository data across navigation. Changing modules or refreshing the graph successfully clears cached details.                                                                      |
| Notify, queue or retry a list read with a pin, join live/saved/diagnostic rows and route controls to the owner                                                        | [History](History.tla), [HistoryRow](HistoryRow.tla), [DiagnosticRetention](DiagnosticRetention.tla). A retry clears the previous error. Filter edits keep a pin only for a retained selection. Tests cover ID collisions and stale replies.                                                                                                                                                    |
| Keep the selected detail open when a run leaves Running.                                                                                                              | [HistoryFilter](HistoryFilter.tla), [HistorySelection](HistorySelection.tla), [SavedSelection](SavedSelection.tla). `RefreshKeepsDetail` preserves the selected ID and filter across row updates. `ListStaysList` prevents automatic selection.                                                                                                                                                 |
| Open Analytics, hide it, edit filters, reload, accept or reject a reply, unmount, open a day on the ready chart                                                       | [Analytics](Analytics.tla). Overlapping requests distinguish the chart from the latest input. The same command arguments span a known root and Unknown. All paths includes both. A hidden component can accept a pending reply. An active component reissues a valid query when redisplayed. Invalid dates stay in the form without starting a read.                                            |
| Switch invocation, tab, page or workspace during a comparison, change the right ID, restore a visit, hide the right-hand result while the right invocation is running | [DiagnosticFlow](DiagnosticFlow.tla), [Interaction](Interaction.tla), [SavedSelection](SavedSelection.tla). [CompareNavigation](CompareNavigation.tla) checks first choice, changed ID and travel across three visits. Automatic lookup can return no match. A running right ID blocks display and new explicit reads. An admitted read can still finish.                                       |
| Toggle a failed test log, switch tabs or rows and return to a visit                                                                                                   | [CompareNavigation](CompareNavigation.tla) checks two configurations for one label. Toggling a log changes only the current visit. Switching tabs keeps the log key. Switching runs keeps the tab and clears the key. [TestLog](TestLog.tla) checks storage and lookup for each pair.                                                                                                           |

## Implementation correspondence

The tests in `tests/session.test.ts` exercise [TargetSnapshot](TargetSnapshot.tla)
with distinct workspace snapshots. A reply for the workspace left behind cannot
replace the displayed snapshot, and Back restores the package in its original
workspace. A failed refresh preserves the tree and selection. A retry clears
the error before publishing the partial snapshot's reduced target list and its
diagnostic. [TargetLoader](TargetLoader.tla) checks that the retired target
detail holds the read slot until it settles and that the current read then
publishes.

[CompareNavigation](CompareNavigation.tla) includes Artifacts as a tab that
can be restored across visits without opening a test log or a comparison.
The panel reads the same saved detail as Targets. Each output group
visits a named set at most once. Tests cover shared, missing and cyclic references.

[TargetNavigation](TargetNavigation.tla) follows links from app to tool to lib.
In Configured, links to other targets appear only in Direct dependencies.
Each visit keeps the original root and the chosen input's checksum.
Back and Forward restore both with the applied options.
Changing options clears the checksum and makes the current label the root.

[TargetRead](TargetRead.tla) checks one request per tab load. Configured
gets the configuration, resolved attributes and direct dependencies from
one `cquery`. The `--transitions=lite` flag includes configured inputs in
that protobuf result. Dependency reads use the original root as
`--universe_scope`. Bazel selects the configuration with `config(label, checksum)`.
Actions filters one `aquery` result by the same checksum.

[TargetLoader](TargetLoader.tla) shares one read slot between package and rule selections. `PackageRead` limits a package to its own query. Expanding any target uses the loaded fields. `PackagePublication` prevents a retired read from publishing package rows.

The model treats rule detail replies without `ruleClassInfo` as `plain`, with metadata alone as `ruleInfo`, and with documentation as `documented`. All three carry the attribute values. The BUILD query starts on demand in Definition. Its result survives a tab change and expires with the selection.

`HeaderOpensRuleClass` checks that the rule class name in the header can select the Rule class tab while detail is loading and after any of the three replies. The selection keeps the same target and detail. `RuleClassIsLocal` checks that the tab schedules no further work, even when a visit remembers BUILD. `OpeningIsLocal` checks that expanding an attribute or opening its help leaves the loader unchanged. `NoDetailReload` rules out a second current detail read while a result is ready. `NoRetiredPublication` prevents a retired reply from publishing a result.

The rapid selection test in `tests/session.test.ts` switches A → B → A. The first A reply includes documentation. The view stays empty until the second A reply arrives without documentation. Rust and view tests cover how each attribute is matched and rendered.

`tests/history_selection.test.ts` checks `filterInvocations` against six row kinds and 54 filters. Session tests cover a process that exits before its launch reply. Running keeps an explicit filter for the launch workspace even when the row has already disappeared.

The session test “stopping a sibling build while opening Compare keeps late saved data with its owner” exercises the public session API with controlled IPC delivery. The viewing worktree stops its sibling, releases the live row, selects Compare on a local build, then receives the sibling's saved row. Selecting the sibling on Compare retires the older detail request. Its late response and late baseline callback cannot populate the sibling's panel. The sibling's own response supplies its saved detail.

## Saved detail freshness

[SavedSelection](SavedSelection.tla) follows one saved invocation.
Opening it, receiving its save notification or returning to Invocations sets
one pending bit. A visible reader clears the bit when it starts. If the
bit is set again before the reply, the reader keeps the cache and reads
again when visible. A different invocation's notice only refreshes the list.

TLC 2.19 explored 28 states. Reads eventually succeed. The model tracks
whether the cache and the in-flight snapshot are fresh and whether the
last save went unnoticed. Only the checker uses these observations.
After a missed final notification, the cache can stay stale until the
next visit. Returning requests a read even if the list looks unchanged.

## Negative controls

TLC 2.19 reported these violations when a single transition was changed in a temporary copy of each model.

| Mutated transition                                                          | Detected by                           |
| --------------------------------------------------------------------------- | ------------------------------------- |
| Clear the selected detail when a run leaves Running                         | `HistorySelection.RefreshKeepsDetail` |
| Keep a previous lookup on a chart day with no matching rows                 | `HistorySelection.ChartSelection`     |
| Reset a compatible filter when a launch reply precedes its row              | `HistorySelection.KeepLaunchFilter`   |
| Select an exited launch unconditionally even after a newer process snapshot | `HistorySelection.RunningLaunch`      |
| Skip the refresh on returning to Invocations after a missed save            | `SavedSelection.Consistent`           |
| Start a saved detail read while Invocations is hidden                       | `SavedSelection.Dispatch`             |
| Admit a query while Analytics is hidden                                     | `Analytics.VisibleAdmission`          |
| Open Invocations with pending input instead of the displayed chart's filter | `Analytics.DisplayedDrilldown`        |
| Allow a retired snapshot request to publish                                 | `TargetSnapshot.RetiredCannotPublish` |
| Allow a retired static reader to publish into the selected target           | `TargetLoader.NoRetiredPublication`   |
| Schedule another detail read when a successful reply lacks documentation    | `TargetLoader.NoDetailReload`         |
| Require documentation to select the Rule class tab                          | `TargetLoader.HeaderOpensRuleClass`   |
| Use the immediate parent as the root on each hop                            | `TargetNavigation.OpensConfiguration` |
| Return actions from every configuration for a pinned dependency             | `TargetRead.ExactInstance`            |
| Dispatch two queries for a single tab load                                  | `TargetRead.OneQuery`                 |
| Parse an internal query file while Bazel is still running                   | `QueryOutput.FileAfterExit`           |
| Commit the left ID when no older comparison matches                         | `DiagnosticFlow.NoMatchHasNoBaseline` |
| Retain an error during the next history request                             | `History.RetryClearsError`            |

A clean run establishes these properties for the finite models. IPC payload parsing, SQL results, path canonicalization, browser scheduling, rendered content and actual process timing have separate tests or interactive checks.
