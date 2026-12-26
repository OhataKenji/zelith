# Session, History, Analytics and Compare

The models below follow the state owners in `src/lib/session.ts` and its views. They share observable events such as a core push or a History reply. Each TLC configuration explores one owner or a small group of owners.

| Runtime state and transition                                                                                                                                          | Model and implementation check                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mount, retry initialization, install listeners, restore a workspace, replace its readers, accept a newer core revision, dispose                                       | [Subscription](Subscription.tla), [Workspace](Workspace.tla), [WorkspaceRegistration](WorkspaceRegistration.tla). Session tests use deferred transport replies, explicit open failures and A → B → A navigation.                                                                                                                                                                                |
| Submit immediately during discovery, stop a running command, drop pending launch focus after navigation, reject stale stop feedback                                   | [Launch](Launch.tla), [LaunchAdmission](LaunchAdmission.tla), [Invocation](Invocation.tla) and [HistoryRow](HistoryRow.tla). Session tests check dispatch, the workspace that owns Stop, and late replies. The native runtime owns the process.                                                                                                                                                 |
| Navigate between seven screens in two workspaces, change Query kind, edit filters or breakdown, select a module or invocation, open a chart day                       | [Navigation](Navigation.tla). Three entries stand for the 101-entry limit. Checks remembered views after eviction, edits with forward history, list and detail visits, and chart drilldown. Switching paths resets hidden views. Travel restores the exact path and view.                                                                                                                       |
| Pick a target or package, change tab or BUILD display, move back or forward                                                                                           | [TargetNavigation](TargetNavigation.tla). Three entries stand for the 101-entry limit. Two targets, one package and two tabs exercise eviction, truncation after going back, repeat picks and edits that preserve neighbors. The model covers one workspace at a time.                                                                                                                          |
| Refresh the tree, supersede a request, retain the tree on failure, accept a partial tree with a warning or keep a missing destination                                 | [TargetSnapshot](TargetSnapshot.tla). Three tokens represent outstanding refreshes. Scope and workspace changes retire all tokens. Only workspace changes clear selection. Two labels represent snapshot membership. Data and diagnostics can arrive independently.                                                                                                                             |
| Change target, inspector tab or build options during a read, defer work, retry and release the single read slot                                                       | [TargetLoader](TargetLoader.tla), [Reader](Reader.tla), [TargetRead](TargetRead.tla). [TargetLoader](TargetLoader.tla) follows the static detail and tab data readers in one workspace. A prior job may yet occupy the slot after its reader is replaced. [TargetRead](TargetRead.tla) checks the steps inside a configured read. Session tests verify option payloads and discovery admission. |
| Load workspace information or the module graph and explanation                                                                                                        | [Reader](Reader.tla), [ModuleSelection](ModuleSelection.tla), [Modules](Modules.tla). Graph replies resolve the latest destination key, including when it changed during a load. Session tests cover caching, retirement and retry.                                                                                                                                                             |
| Notify, queue or retry a list read with a pin, join live/saved/diagnostic rows and route controls to the owner                                                        | [History](History.tla), [HistoryRow](HistoryRow.tla), [DiagnosticRetention](DiagnosticRetention.tla). Session tests cover same-id collisions, worktree groups and list replies that predate the selected pin.                                                                                                                                                                                   |
| Open, edit or clear filters, apply a chart day, keep a visible selection, preserve an off-window lookup, or replace a completed Running selection                     | [HistoryFilter](HistoryFilter.tla), [HistorySelection](HistorySelection.tla), [SavedSelection](SavedSelection.tla). Day membership represents the date/root/workspace/recorded result/command arguments tested by `matchesInvocationFilter`. A/B are in display order. Eligible rows change on core pushes, list replies and filter edits.                                                      |
| Open Analytics, hide it, edit filters, reload, accept or reject a reply, unmount, click an earlier chart while new data is loading                                    | [Analytics](Analytics.tla). Overlapping requests distinguish the chart from the latest input. The same command arguments span a known root and Unknown. All paths includes both. A hidden component can accept a pending reply. An active component reissues a valid query when redisplayed. Invalid date input clears the chart.                                                               |
| Switch invocation, tab, page or workspace during a comparison, change the right ID, restore a visit, hide the right-hand result while the right invocation is running | [DiagnosticFlow](DiagnosticFlow.tla), [Interaction](Interaction.tla), [SavedSelection](SavedSelection.tla). [CompareNavigation](CompareNavigation.tla) checks first choice, changed ID and travel across three visits. A running right ID blocks display and new reads. An admitted read can still finish.                                                                                      |
| Toggle a failed test log, switch tabs or rows and return to a visit                                                                                                   | [CompareNavigation](CompareNavigation.tla) checks two configurations for one label. A toggle pins the invocation and preserves neighboring visits. Tabs keep the key. Picking another row clears it. [TestLog](TestLog.tla) checks storage and lookup for each pair.                                                                                                                            |

## Implementation correspondence

[TargetLoader](TargetLoader.tla) models a successful detail reply as `plain` or `documented`. Both carry the attribute values. The BUILD query starts on demand after detail succeeds. Its result survives a tab change and expires with the selection. Documentation travels with the same reply and has no separate request or cache. `NoDetailReload` rules out a second current detail read while either result is ready. `NoRetiredPublication` prevents a retired reply from publishing either result.

The rapid selection test in `tests/session.test.ts` switches A → B → A. The first A reply includes documentation. The view stays empty until the second A reply arrives without documentation. Rust and view tests cover how each attribute is matched and rendered.

`tests/history_selection.test.ts` calls the same pure `nextHistorySelection` function that the session uses. Six fixture kinds represent a missing row, successful build, failed build, query, build on another day and live invocation. Independent membership tables supply expected rows. For two ordered ids the test enumerates 36 row pairs, 18 command/status/day filters, three selected ids, and both missing-id policies: 3,888 decisions. Separate invocation tests check recorded outcomes, paths, command arguments, date conversion, duration sorting, diagnostics and live rows with saved records.

The session test “stopping a sibling build while opening Compare keeps late saved data with its owner” exercises the public session API with controlled IPC delivery. The viewing worktree stops its sibling, releases the live row, selects Compare on a local build, then receives the sibling's saved row. Selecting the sibling on Compare retires the older detail request. Its late response and late baseline callback cannot populate the sibling's panel. The sibling's own response supplies its saved detail.

The Invocations menu opens the list. Back and Forward restore the selected run and tab. A chart day opens the list sorted by duration. Running keeps a launched run selected only while the latest process snapshot shows it as live.

The summary covers all matches, including rows outside the rendered window. A pending or failed read can show cached rows, but cannot supply a summary or an empty result.

## Saved detail freshness

[SavedSelection](SavedSelection.tla) follows one saved invocation.
Opening it, receiving its save notification or returning to History sets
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
| Keep a missing Running id pinned after its live owner disappears            | `HistorySelection.RunningSelection`   |
| Keep a previous lookup on a chart day with no matching rows                 | `HistorySelection.ChartSelection`     |
| Reset a compatible filter when a launch reply precedes its row              | `HistorySelection.KeepLaunchFilter`   |
| Select an exited launch unconditionally even after a newer process snapshot | `HistorySelection.RunningSelection`   |
| Skip the refresh on returning to History after a missed save                | `SavedSelection.Consistent`           |
| Start a saved detail read while History is hidden                           | `SavedSelection.Dispatch`             |
| Admit a query while Analytics is hidden                                     | `Analytics.VisibleAdmission`          |
| Open History with the pending input instead of the displayed chart's filter | `Analytics.DisplayedDrilldown`        |
| Allow a retired snapshot request to publish                                 | `TargetSnapshot.RetiredCannotPublish` |
| Allow a retired static reader to publish into the selected target           | `TargetLoader.NoRetiredPublication`   |
| Schedule another detail read when a successful reply lacks documentation    | `TargetLoader.NoDetailReload`         |
| Drop the newest inserted baseline on overflow                               | `DiagnosticFlow.EvictOldest`          |

Removing the Running exception from the TypeScript selection rule also fails the correspondence test on a missing selected id. A clean run establishes these properties for the finite models. IPC payload parsing, SQL results, path canonicalization, browser scheduling, rendered content and actual process timing have separate tests or interactive checks.
