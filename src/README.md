# Frontend

`App.svelte` creates a session, calls `init` once on mount, and `dispose` on
unmount. `AppView.svelte` renders its view; `lib/session.ts` owns selection and
fetched data and calls IPC. Forms, Query, Analytics, comparison, and Console
keep their state in their views.

- Rust owns processes by workspace and invocation ID.
- All six pages share up to 101 visits per window, including the current
  destination. Back and Forward restore page selections and conditions.
  Opening another workspace adds a visit. Back and Forward switch the
  workspace and screen together using the registered scope, without changing the
  startup workspace. Modules resolves a pending key after a manual graph load.
- Invocations (`history` in identifiers) and Analytics keep separate filters
  until the workspace changes.
  Git-relative path and Workspace (absolute path) each keep
  their options and selection when the other changes. Rows must match both.
  Selecting a chart day opens the Invocations list with the Analytics filters
  for that day and resets Status to All. Invocations alone applies
  process status. The Filters button counts changes including status and counts
  the date range once. Selecting a specific status clears the recorded result
  and vice versa. Clear all restores the default filters and clears search but
  preserves sort. Search, minimum duration, and sort apply locally.
- Invocations opens as a list without an automatic selection. Selecting a row
  opens its detail. The detail sidebar switches between the same filtered rows
  and keeps the active tab. Returning to the list keeps the filters.
- The list loads all matching records and renders them progressively with
  Show more. Returning from details keeps the expanded rows. A selection
  outside that range opens up to 50 rows around it. The count, success rate,
  and median and P95 durations cover all
  filtered matches. Success rate counts only recorded successes and failures.
  Median and P95 use only recorded durations.
- Invocations shows saved records and live invocations across workspaces with the
  same Git origin. Console and Stop use the workspace and
  ID of the matching `ZelithOwnedInvocation`.
  Without a saved invocation record, the owning workspace can show a bounded in-memory
  diagnostic (process exit code and output tail). Failed includes known process
  failures without implying a build result. A matching saved record supersedes it.
- Async responses must match their captured owner and a live session, including
  A→B→A navigation. Core snapshots must have a newer revision.
- A build, test, or run dispatches immediately; Bazel's default output-base lock
  queues concurrent commands on the server. Navigation or opening another
  workspace drops the automatic Console transition, not the submitted command.
  A rejected launch is reported with its original workspace, not as an
  invocation. An explicit open blocks saved-workspace restoration even after
  failure.
- The target explorer builds one package tree per snapshot: the sidebar tree
  walks the nodes while `packageContents` projects a selection into the
  package table's direct targets, its `//path:all` heading and action
  pattern, and primary command — a scope note explains that Bazel may match
  unlisted targets. The session owns target reads and the views own tree
  expansion. Back and Forward restore the target
  selection, tab and BUILD view. Refresh keeps missing destinations visible
  as Not Found.
  Folders with no direct targets link
  to child folders and show their subtree counts.
  Run, Query, and the command palette share the target search index derived
  once per snapshot. Quick Open merges saved and local invocations and
  searches the latest 200 by command, arguments and ID as one string.
  Repeated commands with identical arguments show only the newest match.
  For 4–36 hex digits or hyphens, Quick Open also searches saved IDs across
  the repository and shows individual ID matches first. Selecting an older
  match pins it in Invocations.
- Target reads have two lifetimes: static detail once per selection, then one
  tab reader for the active target detail tab (configured or actions) under the
  workspace's applied build options; Definition loads BUILD on demand with a separate query cached for the selection. The UI
  stages the Configured tab's three `read_target` steps — configuration,
  transitions, outputs — each a `config(label, target)` cquery scoped to the
  selected target's own configuration, so a tab, option, or
  selection change can stop between them; each step is one Bazel process and
  Bazel's default output-base lock applies per process, never across them. Applied
  options persist verbatim; `read_target` rejects malformed or reserved
  options before spawning Bazel and the diagnostic surfaces as the tab
  error. Tab and option changes replace the tab reader, so
  stale replies cannot land. Other workspaces do not wait. History notifications
  coalesce into one follow-up.
- Saved detail follows the selected saved invocation ID, not the history list
  or log status. A publication for that ID invalidates the
  detail; notices during a read coalesce into one follow-up. Off-page updates
  wait until Invocations reopens. Returning always refreshes the selected saved
  detail, so a missed notice can recover even if the list looks unchanged.
- The Timing tab loads the profile on demand; the session does not cache it.
- Opening details pins the selected invocation and its workspace.
  Each visit keeps its tab, successful comparison ID and expanded test's label
  and configuration. Only the matching failed row requests the log. The first comparison
  updates the visit. Changing the comparison adds a visit. Opening a
  row from the list starts on All. Only input and fetched data stay in `ComparisonPanel`.
- The selected workspace keeps the module graph, selection, and explanation across
  page navigation. Switching workspaces discards them. Search and depth filters
  are local to the Modules page and reset when you leave it.
- Query input changes clear results; execution is explicit.
- Clipboard actions use `CopyButton` with a target-specific accessible label.
  Inline and overlay placement share the same copy, success, and failure
  feedback.

See [tests](../tests) for behavior and [development](../docs/development.md) for checks.

## Styling

Shared colors and typography live in `styles/base.css`. Use the button and
input classes in `styles/controls.css`. The interface uses the operating system’s default UI font.
