<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Zelith logo" width="128">
</p>

<h1 align="center">Zelith</h1>

<p align="center">A local-first Bazel GUI client.</p>

<p align="center">See what a target builds, trace a file back to its source, and explore local build history.</p>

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

## Features

### Build plan

Select a target to see how Bazel resolves its configuration, which actions produce its outputs, and what is available at runtime. Zelith reads the plan from local Bazel without running a build.

The graph starts at the default outputs. Here it shows two of the nine actions loaded for `//rates:rate_server`. `CppCompile` turns `rate_server.cc` into `rate_server.o`. That object and three libraries feed `CppLink`.

![The selected configuration, compile, link and default output of rate_server](docs/screenshots/build-flow.png)

Click **+** on `libtariff.a`, then on `tariff.o`. The highlighted path shows how `tariff.cc` ends up in the executable. Click **−** on either file to close that branch. Other branches stay open.

Click an action to see its command, inputs and outputs beside the graph or below it in a narrow window. Click a file to see its path and which actions produce or use it. Click the same node again to close its details. You can expand other branches while reading the details.

Click **+** on `CppLink` to see which actions make its inputs and which actions use its output. **Partial inputs** means that some inputs were omitted from the loaded data.

![The highlighted branch connects tariff.cc to rate_server through compilation, archiving and linking](docs/screenshots/target-actions.png)

A default output can also be a source. Here `quote` is the launcher and `quote.py` is a source. Expand **Runfiles** to browse runtime files. Select `api/rates_pb2.py` to trace it to the proto file.

![The Python launcher and main script appear as separate outputs](docs/screenshots/runfiles.png)

Click the configuration name to edit build flags or copy the configuration hash. Expand **Direct deps** for attributes and transitions. Use **Find** to search by file or action. Press **Enter** to trace dependency inputs.

The graph shows a few connections at a time. Select **Inputs & uses** to search the loaded inputs and consumers of an action. Click the action count to browse all loaded actions by name, owner or output. If a target has actions but no default outputs, select an action here to start the graph.

### Workspace

Find your build output and test logs. Choose which packages Zelith scans. To record terminal builds too, copy the settings shown here into your `.bazelrc`.

![The Workspace tab shows where Bazel stores build output and test logs](docs/screenshots/workspace-info.png)

### Targets

In **Targets** and **History**, press `⌘B` / `Ctrl+B` or use the sidebar button next to the workspace name to toggle the list. Drag its right edge to resize it, or focus the edge and press the left or right arrow key.

Browse packages or press `⌘K` / `Ctrl+K` to find a target. Build, test, or run it. Open **Definition** for attributes, declared outputs and recent local runs. Click **?** next to an attribute to read its Bazel documentation. Switch back to **Build plan** to resume exploring the same branch.

Counts show targets discovered within your workspace's target patterns, and each package lists its direct targets under its `//path:all` heading. A note explains that Bazel may build or test targets the list doesn't show. To run just one target, select its row instead.

### Impact

Open **Impact** to see which builds and tests your local edits could affect. Click a file in the graph to isolate it, or add a source file to explore a change before editing. To check a file from the build plan, click a workspace source in the graph and choose **Check change impact**.

Select a target to highlight one shortest path from a file. Click a label below the map to open its definition. Choose **Tests** or **Build targets**, filter the list, and check the command before running it. The bars show up to 12 recent results for that exact command and target in this worktree. Click a bar to inspect the run.

![A change to tariff.cc reaches the quote contract test through two build targets](docs/screenshots/impact.png)

**Rescan** reads the current Git changes and requests a fresh graph from Bazel. The scan follows explicit dependencies inside your target patterns. A changed BUILD file includes its whole package within that scope. Results can include inactive configurations and miss deleted inputs, macro changes, implicit dependencies, or paths outside the scope. Review unmatched files separately.

### Modules

Select a Bzlmod module. Follow **Required by** to see what depends on it, or choose **Explain** to see why Bazel picked that version.

![The root module depends on c-ares through gRPC](docs/screenshots/module-explain.png)

### Query

Use the visual query builder to write `query`, `cquery`, and `aquery` expressions without memorizing Bazel's query syntax.

![The Query editor shows the selected deps function, the generated Bazel command, and a graph of platform dependencies](docs/screenshots/query-graph.png)

### History

Open **Targets** in a saved build and choose **Show reported files** to see each output group Bazel recorded. **Trace in current plan** opens the path under the current workspace and flags. The graph may have changed since that build. Some builds omit file information.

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
