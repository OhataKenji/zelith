<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Zelith logo" width="128">
</p>

<h1 align="center">Zelith</h1>

<p align="center">A local-first Bazel GUI client.</p>

<p align="center">Explore targets and dependencies, run builds and tests, and analyze build history.</p>

<p align="center">
  <a href="https://github.com/OhataKenji/zelith/actions/workflows/ci.yml"><img src="https://github.com/OhataKenji/zelith/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

<p align="center">
  <a href="https://youtu.be/4RE5FgrUCo4?si=KmxKi0voqdBThoIC"><img src="docs/screenshots/thumbnail-youtube.png" alt="Watch the Zelith demo on YouTube" width="49%"></a>
  <a href="https://ohatakenji.github.io/zelith/"><img src="docs/screenshots/thumbnail-web.jpg" alt="Try the Web Demo — Zelith Analytics" width="49%"></a>
</p>

<p align="center">
  <a href="https://youtu.be/4RE5FgrUCo4?si=KmxKi0voqdBThoIC">Watch on YouTube</a> · <a href="https://ohatakenji.github.io/zelith/">Try the Web Demo</a>
</p>

## Getting Started

> [!WARNING]
> Zelith is in development. Expect breaking changes. Local data may not carry over to new versions.

### Step 1: Install

#### Option 1: Homebrew (macOS on Apple Silicon, Linux on ARM64 or AMD64)

Register this repository as a [third-party tap](https://docs.brew.sh/Taps). Installing by full name [trusts only the Zelith cask](https://docs.brew.sh/Tap-Trust).

```sh
brew tap ohatakenji/zelith https://github.com/OhataKenji/zelith.git
brew install --cask ohatakenji/zelith/zelith
```

To upgrade, run `brew update` followed by `brew upgrade --cask ohatakenji/zelith/zelith`.

#### Option 2: Download a release

Choose a package from [GitHub Releases](https://github.com/OhataKenji/zelith/releases):

- macOS (Apple Silicon): DMG
- Linux (x86_64 or ARM64): AppImage or `.deb`

### Step 2: Open a workspace

**Requires:** Bazelisk or Bazel on your `PATH`.

1. Click **Choose folder…** and select the root of a Bazel workspace you trust.
2. Click **Open workspace**.

You're ready when your targets appear under **Targets**.

For large workspaces, set **Target patterns** to a smaller scope such as `//app/...` before opening.

![Open a workspace form with a workspace path, the default //... target pattern, and the Open workspace button](docs/screenshots/open-workspace.jpg)

## Keyboard navigation

On desktop, use `⌘` on macOS or `Ctrl` on Linux. The **View** menu lists the shortcuts.

- `⌘1` through `⌘6` open Workspace, Targets, Modules, Query, History and Analytics in navigation order.
- `⌘P` opens Quick Open. Search targets or past runs by name or invocation ID fragment.
- `⌘Shift+P` opens the Command Palette. Type `>` at the start of a search to switch to commands, or remove it to search targets and runs again. For example, `test` finds targets and runs, while `>test` offers **Run Bazel…**.

In the Web Demo, use the navigation and search buttons. The browser keeps its tab and print shortcuts.

In **Targets**, **History** and **Modules**, use `↑`, `↓`, `Home` and `End` to move without loading details. In the target tree, `←` collapses or moves to the parent and `→` expands or moves to the first child. Press `Space` to preview a row, `Enter` to focus its details and `Esc` to return to the selected row.

Press `F6` to move between the toolbar, page navigation, sidebar, main content, and module details. Use `Shift+F6` to go back. Hidden areas are skipped. On some keyboards, hold `Fn` too.

Use `Tab` and `Shift+Tab` to move between controls.

## Features

### Workspace

Find your build output and test logs. Choose which packages Zelith scans. To record terminal builds too, copy the settings shown here into your `.bazelrc`.

![The Workspace tab shows where Bazel stores build output and test logs](docs/screenshots/workspace-info.png)

### Targets

In **Targets** and **History**, press `⌘B` / `Ctrl+B` or use the sidebar button next to the workspace name to toggle the list. Drag its right edge to resize it, or focus the edge and press the left or right arrow key.

Browse packages or use Quick Open to find a target. Build, test, or run it. Click **?** beside the rule name to read its documentation. In **Definition**, click **?** beside an attribute to see its type and documentation when available. Attribute documentation renders Sphinx admonitions such as `.. note::` and MyST blocks such as `:::{warning}`. Open **Configured** for resolved outputs and dependencies. **Actions** shows each action's command, inputs, and outputs.

Counts show targets discovered within your workspace's target patterns, and each package lists its direct targets under its `//path:all` heading. A note explains that Bazel may build or test targets the list doesn't show. To run just one target, select its row instead.

![The CcStrip action for //rates:rate_server shows its command, inputs, and output](docs/screenshots/target-actions.png)

### Modules

Select a Bzlmod module. Follow **Required by** to see what depends on it, or choose **Explain** to see why Bazel picked that version.

![The root module depends on c-ares through gRPC](docs/screenshots/module-explain.png)

### Query

Use the visual query builder to write `query`, `cquery`, and `aquery` expressions without memorizing Bazel's query syntax.

![The Query builder shows the generated Bazel command and a graph of targets and their shared dependencies](docs/screenshots/query-graph.png)

### History

Follow builds across worktrees. If you started a build in Zelith, you can stop it from any worktree. After a run, check its logs and test results. Use **Timing** to see what took time or **Compare** to see which flags changed between runs.

![A rate_server build with a nine-second phase selected on the main thread](docs/screenshots/history-timing.png)

### Analytics

See daily results and run times (p50 and p95) for builds and tests recorded on your machine. Filter the charts by workspace, command, or target pattern. The ranking lists target patterns by total build time.

![Daily build and test counts, grouped by result](docs/screenshots/analytics-invocations.png)

## Record terminal invocations

Zelith records commands run in the app. To also record terminal commands, add to `.bazelrc`:

```bazelrc
build --bes_backend=grpc://127.0.0.1:4718
build --experimental_build_event_upload_strategy=local
build --bes_timeout=5s
build --experimental_collect_system_network_usage
```

While Zelith is open, run `bazel build //...`.

If port 4718 is already in use, Zelith listens on a different port — open the
Workspace page for a one-off `--bes_backend` flag to pass to Bazel for that
session instead of editing `.bazelrc`.

## Development

- [Setup and checks](docs/development.md)

## License

[Apache-2.0](LICENSE)
