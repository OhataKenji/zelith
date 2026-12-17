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
- Opening Workspace requests Bazel info only. Targets, the command palette,
  Run, and Query builder completion load the target index on demand. History
  can open a local target before discovery. A failed scan needs manual Retry.
- The target explorer builds one package tree per snapshot: the sidebar tree
  walks the nodes while `packageContents` projects a selection into the
  package table's direct targets, its `//path:all` heading and action
  pattern, and primary command — a scope note explains that Bazel may match
  unlisted targets. Selection and target reads live in the session;
  expansion stays local to the views. Folders with no direct targets link
  to child folders and show their subtree counts.
  Run, Query, and the command palette share the target search index derived
  once per snapshot.
- Target reads have two lifetimes: static detail once per selection, then one
  phase reader for the active target detail tab (configured or actions) under the
  workspace's applied build flags; Definition issues no phase read. The UI
  stages the Configured tab's three `read_target` steps — configuration,
  transitions, outputs — each a `config(label, target)` cquery scoped to the
  selected target's own configuration, so a tab, flag, or
  selection change can stop between them; each step is one Bazel process and
  `--noblock_for_lock` applies per process, never across them. Applied
  flags persist verbatim; `read_target` rejects malformed or reserved
  flags before spawning Bazel and the diagnostic surfaces as the phase
  error. Tab and flag changes replace the phase reader, so
  stale replies cannot land. Other workspaces do not wait. History notifications
  coalesce into one follow-up.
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
