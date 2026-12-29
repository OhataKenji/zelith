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
- Invocations and Analytics keep separate filters until the workspace changes.
  Changing Git-relative path leaves Workspace options and selection intact,
  and vice versa. Rows must match both.
  Selecting a chart day opens Invocations with that day's Analytics filters, all
  statuses and the longest runs first. Choosing a process status clears the
  recorded result and vice versa.
- Both pages default to Current repository, which matches the open workspace
  and others with the same Git origin URL. Without an origin they default to
  the open workspace alone. All workspaces includes every workspace recorded
  in the local database. A single path selects just that workspace.
- Invocations applies the selected scope to saved and running commands.
  Quick Open stays in the current repository. Console and Stop use the workspace and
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
- The target explorer builds a tree from scoped rules. Directories without
  an indexed rule toggle expansion only. Selecting a package loads all its
  targets with `//path:*`. Build and Test use `//path:all`. The view starts on
  Rules and shows counts for all five target types, including zero counts.
  Expand any row to see the streamed_jsonproto Target fields. Rule labels open the inspector.
  The session owns package and rule reads. Back and Forward restore the
  selection, tab and BUILD view. Refresh keeps missing destinations visible
  as Not Found.
  Run, Query, and the command palette share the target search index derived
  once per snapshot. Quick Open merges saved and local invocations and
  searches the latest 200 by command, arguments and ID as one string.
  Repeated commands with identical arguments show only the newest match.
  For 4–36 hex digits or hyphens, Quick Open also searches saved IDs across
  the repository and shows individual ID matches first. Selecting an older
  match pins it in Invocations.
- Rule class and Definition share the selected label's detail. Only Definition
  can request BUILD. Changing tabs or build options retires the active
  Configured or Actions reader and discards stale replies.
- Configured uses one `cquery` for the configuration, resolved attributes and
  direct dependencies. Actions uses one `aquery`. Both tabs use the original
  root and the dependency's checksum when following a Direct dependencies link.
  Back and Forward restore the visit's build options and configuration. See
  [Target loading](../docs/design/target-loading.md) for the query details.
- The Invocations page loads saved details by invocation ID. A save notice for that ID
  refreshes the open detail. Notices during a read queue one follow-up.
  Returning to the detail always refreshes it to recover missed notices.
- Each detail visit stores the invocation ID, workspace, tab, comparison ID
  and expanded test's label and configuration. Only the matching failed test
  loads its log. Switching runs in the sidebar keeps only the tab.
  The first comparison updates the visit. Changing it adds a visit.
  `ComparisonPanel` owns the input and fetched data.
- Artifacts lists the output groups and directory outputs recorded by each
  BEP `TargetComplete`. Expanding a target resolves its `NamedSetOfFiles`
  references and includes inline files. Copy path joins `pathPrefix` and `name`.
- Timing loads profiles on demand without caching them in the session.
- The selected workspace keeps the module graph and selection across navigation.
  Graph opens `<root>` and follows `dependencies`. Search chooses the starting modules.
  Each path expands independently. Expansion and search reset on leaving Modules.
  The inspector lists dependencies, module extensions and repositories.
  Extension keys come from `bazel mod graph --extension_info=usages`. Selecting a module automatically
  runs `bazel mod show_repo --all_visible_repos` to list its repositories.
  For dependencies, the inspector then runs `bazel mod explain <key> --verbose --output=text`
  even if the repository lookup failed. Explain displays stdout verbatim in a
  `<pre>` below `show_repo`. The graph stays in place. Each result belongs to the current selection.
  The third pane displays `bazel mod show_extension <key>` stdout verbatim for
  the selected extension, or the selected repository's fields.
  Selecting the same row closes it. Narrow windows show the most recent panes.
  Changing modules or refreshing the graph successfully clears the selection.
- Query input changes clear results; execution is explicit.
- Clipboard actions use `CopyButton` with a target-specific accessible label.
  Inline and overlay placement share the same copy, success, and failure
  feedback.

See [tests](../tests) for behavior and [development](../docs/development.md) for checks.

## Styling

Use plain CSS and the system UI font. `styles/base.css` defines the color
palette, typography, radii and control height.

Reuse `.button`, `.input`, `.menu-item`, `.tabs` and `.sub-switch` from
`styles/controls.css`. Use `.lens-table` from `styles/data.css` for data
tables. Keep page-specific layout in the view. Style selection with
`aria-current`, `aria-pressed` or `aria-selected` so the highlight follows
the state announced to assistive technology.
