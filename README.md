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
> Zelith is in development. Expect breaking changes.

### Install

Zelith requires Bazelisk or Bazel on your `PATH`.

```sh
brew tap ohatakenji/zelith https://github.com/OhataKenji/zelith.git
brew install --cask ohatakenji/zelith/zelith
```

Or [download a release](https://github.com/OhataKenji/zelith/releases) for macOS (Apple Silicon) or Linux (x86_64 or ARM64).

### Open a workspace

1. Click **Choose folder…** and select the root of a Bazel workspace you trust.
2. For large workspaces, narrow **Target patterns** to a package tree such as `//app/...`.
3. Click **Open workspace**, then select a target under **Targets** to build, test, or run.

![Open a workspace form with a workspace path, the default //... target pattern, and the Open workspace button](docs/screenshots/open-workspace.jpg)

## Features

### Workspace

Find build outputs and test logs, or change which packages Zelith scans.

![The Workspace tab shows where Bazel stores build output and test logs](docs/screenshots/workspace-info.png)

### Targets

Inspect a target’s resolved dependencies in **Configured** and the commands Bazel runs in **Actions**.

Package builds and tests can include targets outside the list. To request just one target, select its row.

![The CcStrip action for //rates:rate_server shows its command, inputs, and output](docs/screenshots/target-actions.png)

### Modules

Trace Bzlmod dependencies and see why Bazel chose a particular version.

![The root module depends on c-ares through gRPC](docs/screenshots/module-explain.png)

### Query

Build `query`, `cquery`, and `aquery` expressions visually and explore the dependency graph.

![The Query builder shows the generated Bazel command and a graph of targets and their shared dependencies](docs/screenshots/query-graph.png)

### History

Track builds across worktrees. Use **Timing** to find slow steps and **Compare** to spot flag changes between runs.

![A rate_server build with a nine-second phase selected on the main thread](docs/screenshots/history-timing.png)

### Analytics

See which target patterns account for the most build time and track build and test times (p50 and p95) on your machine.

![Daily build and test counts, grouped by result](docs/screenshots/analytics-invocations.png)

## Record terminal invocations

To record terminal builds and tests, keep Zelith open and add these lines to your workspace’s `.bazelrc`.

```bazelrc
build --bes_backend=grpc://127.0.0.1:4718
build --experimental_build_event_upload_strategy=local
build --bes_timeout=5s
build --experimental_collect_system_network_usage
```

If **Workspace** shows a temporary port, pass the displayed `--bes_backend` flag on each command for that session. Keep the temporary port out of `.bazelrc`.

## Development

- [Setup and checks](docs/development.md)

## License

[Apache-2.0](LICENSE)
