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

1. Click Choose folder… and select the root of a Bazel workspace you trust.
2. For large workspaces, narrow Target patterns to a package tree such as `//app/...`.
3. Click Open workspace, then select a target under Targets to build, test, or run.

Package builds and tests can include targets outside the list.

![Open a workspace form with a workspace path, the default //... target pattern, and the Open workspace button](docs/screenshots/open-workspace.jpg)

### Record terminal invocations (optional)

To record terminal builds and tests, keep Zelith open and add these lines to your workspace’s `.bazelrc`.

```bazelrc
build --bes_backend=grpc://127.0.0.1:4718
build --experimental_build_event_upload_strategy=local
build --bes_timeout=5s
build --experimental_collect_system_network_usage
```

If Workspace shows a temporary port, pass the displayed `--bes_backend` flag on each command for that session. Keep the temporary port out of `.bazelrc`.

## Features

### Workspace

Find build outputs and test logs. Choose which packages to scan and set up recording for terminal builds.

![The Workspace tab shows where Bazel stores build output and test logs](docs/screenshots/workspace-info.png)

### Targets

Build, test, or run targets. Inspect their definitions, resolved dependencies, and the commands that produce each output.

![The CcStrip action for //rates:rate_server shows its command, inputs, and output](docs/screenshots/target-actions.png)

### Modules

Explore direct and transitive Bzlmod dependencies. See which modules require a dependency and why Bazel picked its version.

![The root module depends on c-ares through gRPC](docs/screenshots/module-explain.png)

### Query

Write `query`, `cquery`, and `aquery` expressions visually or in code. Explore dependency graphs, configured targets, and build actions.

![The Query builder shows the generated Bazel command and a graph of targets and their shared dependencies](docs/screenshots/query-graph.png)

### History

Follow builds across worktrees. Check logs and test results, find slow steps, and compare flags between runs.

![A rate_server build with a nine-second phase selected on the main thread](docs/screenshots/history-timing.png)

### Analytics

Track daily results, build times, and cache hits. Select a day to investigate individual runs in History.

![Daily build and test counts, grouped by result](docs/screenshots/analytics-invocations.png)

## Keymap

In the desktop app, press `⌘P` (macOS) or `Ctrl+P` (Linux) to find a target. Use `↑` and `↓` to choose a result and press `Enter` to open it.

| Action                                                      | macOS     | Linux             |
| ----------------------------------------------------------- | --------- | ----------------- |
| Open a workspace                                            | `⌘O`      | `Ctrl+O`          |
| Switch pages in the order shown under [Features](#features) | `⌘1`–`⌘6` | `Ctrl+1`–`Ctrl+6` |
| Search targets and invocations with Quick Open              | `⌘P`      | `Ctrl+P`          |
| Open the command palette                                    | `⌘⇧P`     | `Ctrl+Shift+P`    |
| Open the dialog to build, test, or run                      | `⌘⇧R`     | `Ctrl+Shift+R`    |
| Show or hide the sidebar                                    | `⌘B`      | `Ctrl+B`          |

### Navigation on both platforms

| Keys              | Action                                         |
| ----------------- | ---------------------------------------------- |
| `F6` / `Shift+F6` | Move to the next or previous pane              |
| `↑` / `↓`         | Move to the previous or next row               |
| `Home` / `End`    | Jump to the first or last row                  |
| `→` / `←`         | Expand or collapse a folder in the target tree |
| `Space`           | Select a row and keep focus in the list        |
| `Enter`           | Select a row and move focus to its details     |
| `Esc`             | Return from details to the list                |

## Development

- [Setup and checks](docs/development.md)

## License

[Apache-2.0](LICENSE)
