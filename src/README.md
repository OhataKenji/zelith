# Frontend

`App.svelte` creates a session, calls `init` once on mount, and `dispose` on
unmount. `AppView.svelte` renders its view; `lib/session.ts` owns selection and
fetched data and calls IPC. Forms, Query, Analytics, comparison, and Console
keep their state in their views.

- Rust owns processes by workspace and invocation ID.
- History and Analytics share the session’s invocation filter. History alone applies
  process status. The Filters button counts changes including status and counts
  the date range once. Selecting a specific status clears the recorded result
  and vice versa. Reset filters restores all defaults.
- History shows saved records and live executions across workspaces with the
  same Git origin. Console and Stop use the individual execution's owner.
  Without a BEP record, the owning workspace can show a bounded in-memory
  diagnostic (process exit code and output tail). Failed includes known process
  failures without implying a BEP result. A matching BEP record supersedes it.
- Async responses must match their captured owner and a live session, including
  A→B→A navigation. Core snapshots must have a newer revision.
- A build, test, or run waits for Zelith's outstanding target and workspace-info
  reads in that canonical workspace, including superseded reloads. Navigation
  or opening another workspace drops the automatic Console transition, not
  the submitted command. A rejected launch is reported with its original
  workspace, not as an invocation. Disposing the session cancels unsent
  starts. User invocations do not wait for other user invocations: Bazel
  still rejects output-base lock contention immediately. An explicit open
  blocks saved-workspace restoration even after failure.
- The target explorer builds one package tree per snapshot: the sidebar tree
  walks the nodes while `packageContents` projects a selection into the
  package table's direct targets, its `//path:all` heading and action
  pattern, and primary command — a scope note explains that Bazel may match
  unlisted targets. Selection and target reads live in the session;
  expansion stays local to the views. Folders with no direct targets link
  to child folders and show their subtree counts.
  Run, Query, and the command palette share the target search index derived
  once per snapshot.
- Each target selection reads its static definition once, then stages
  configuration, transitions, artifacts and actions using the same build flags.
  Changes to flags invalidate the plan. Leaving Targets stops the next step.
  Each `read_target` call runs one Bazel process with its own lock.
- Definition and Build plan share the same target selection. Switching tabs
  keeps the graph mounted. The initial graph starts at default outputs and
  joins actions by full execution path. Missing default producers trigger
  at most one extra lookup, including outputs forwarded by filegroups.
- Clicking a node opens its details without a lookup.
  Expanding a generated file reveals only its own producer. Hover and
  keyboard focus trace its branch. A minus sign collapses that branch.
  Rebuilding from the remaining visible anchors drops unreachable children.
- Expanding an action adds its producers and known consumers. It can
  request one batch of up to 24 missing workspace inputs at dependency depth
  four. Further batches require another click. The view retains at most 100
  extra actions. The graph draws up to 16 nodes initially and 48 after
  expansion. Width only affects layout. Inputs & uses filters the loaded
  connections, including those outside the drawing.
- Direct dependency selections restrict aquery to that label at depth one.
  Typing filters the loaded plan. Pressing Enter follows up to three batches
  of 24 exact input paths at dependency depth four.
- History expands named file sets for the selected BEP output group using
  the matching target result index. Tracing a reported file opens the current plan.
- Use `?preview&view=build` or `?preview&view=runfiles` for the browser examples.
  Search for `rates.proto` and press Enter to compare the C++ and Python targets.
  Preview runfiles come from captured middleman inputs, which can be partial.
- Impact loads Git status and the scoped Bazel graph on first visit or Rescan.
  The session waits for pending discovery and drops the graph on workspace or
  scope changes. The view keeps file selection, graph focus, and command filters
  across page visits. File selection only traverses the in-memory graph.
  Use `?preview&view=impact` on the dev server for two sample edits against
  the Parcel Desk capture.
- Saved detail follows the selected saved invocation ID, not the history list
  or log status. A publication for that ID invalidates the
  detail; notices during a read coalesce into one follow-up. Off-page updates
  wait until History reopens. Returning always refreshes the selected saved
  detail, so a missed notice can recover even if the list looks unchanged.
- The Timing tab loads the profile on demand; the session does not cache it.
- Comparison's transient fetch/input state stays in `ComparisonPanel`; manually
  chosen baseline IDs are kept in `session.ts` in a bounded LRU cache keyed by
  workspace and invocation ID so tab, page, invocation, and workspace round
  trips restore the active baseline.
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
