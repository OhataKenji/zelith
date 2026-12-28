<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Zelith logo" width="128">
</p>

<h1 align="center">Zelith</h1>

<p align="center">A local-first Bazel GUI client.</p>

<p align="center">Explore targets and dependencies, run builds and tests, and analyze Bazel invocation history.</p>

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

Zelith saves events sent to its local Build Event Service (BES).
It also copies Bazel profiles, logs from failed tests, and compact execution logs when available.
See [Zelith’s security boundaries](docs/security.md) for details.

![Open a workspace form with a workspace path, the default //... target pattern, and the Open workspace button](docs/screenshots/open-workspace.jpg)

### Record CLI invocations (optional)

By default, Build, Test, and Run in Zelith send events to the BES and write a compact execution log. To record CLI invocations too, keep Zelith open and add these lines to your workspace’s `.bazelrc`.

```bazelrc
build --bes_backend=grpc://127.0.0.1:4718
build --experimental_build_event_upload_strategy=local
build --bes_timeout=5s
build --experimental_collect_system_network_usage
build --execution_log_compact_file=%workspace%/zelith_tmp_bazel_compact_exec_log.binpb.zst
```

Zelith deletes this temporary log after copying it. To keep the original, choose a different filename.

If Settings shows a temporary port, pass the displayed `--bes_backend` option on each command for that session. Keep the temporary port out of `.bazelrc`.

### Clear data

To clear all data saved by Zelith, quit Zelith and delete its [app data directory](docs/security.md#where-history-is-stored-and-who-can-read-it).

macOS

```sh
rm -r -- "$HOME/Library/Application Support/io.github.ohatakenji.zelith"
```

Linux

```sh
rm -r -- "${XDG_DATA_HOME:-$HOME/.local/share}/io.github.ohatakenji.zelith"
```

## Features

### Workspace

Find build outputs and test logs. Open Settings (the gear at the bottom left) to change target patterns or copy the `.bazelrc` example for recording CLI invocations.

![The Workspace tab shows where Bazel stores build output and test logs](docs/screenshots/workspace-info.png)

### Targets

Build, test, or run targets. Inspect their definitions, resolved dependencies, and the commands that produce each output.

![The CcStrip action for //rates:rate_server shows its command, inputs, and output](docs/screenshots/target-actions.png)

### Modules

Explore Bzlmod dependencies and module extensions. See which repositories a module imports and why Bazel picked a dependency’s version.

![The root module depends on c-ares through gRPC](docs/screenshots/module-explain.png)

### Query

Write `query`, `cquery`, and `aquery` expressions visually or in code. Explore dependency graphs, configured targets, and build actions.

![The Query builder shows the generated Bazel command and a graph of targets and their shared dependencies](docs/screenshots/query-graph.png)

### Invocations

Follow Bazel invocations across worktrees. Check logs and test results, find slow steps, and compare options between invocations.

![A rate_server build with a nine-second phase selected on the main thread](docs/screenshots/history-timing.png)

### Analytics

Track daily results, build times, and cache hits. Select a day to see its runs in Invocations.

![Daily build and test counts, grouped by result](docs/screenshots/analytics-invocations.png)

## Desktop keymap

| Action                                                                            | macOS     | Linux             |
| --------------------------------------------------------------------------------- | --------- | ----------------- |
| Open a workspace                                                                  | `⌘O`      | `Ctrl+O`          |
| Go to page (Workspace, Targets, Modules, Query, Invocations, Analytics, Settings) | `⌘1`–`⌘7` | `Ctrl+1`–`Ctrl+7` |
| Find a target or invocation                                                       | `⌘P`      | `Ctrl+P`          |
| Open the Command Palette                                                          | `⌘⇧P`     | `Ctrl+Shift+P`    |
| Open the run dialog                                                               | `⌘⇧R`     | `Ctrl+Shift+R`    |
| Run a query                                                                       | `⌘Enter`  | `Ctrl+Enter`      |
| Toggle the sidebar                                                                | `⌘B`      | `Ctrl+B`          |

| Focus                                  | Keys               | Action                            |
| -------------------------------------- | ------------------ | --------------------------------- |
| Panes                                  | `F6` / `Shift+F6`  | Next / previous pane              |
| List                                   | `↑` / `↓`          | Previous / next row               |
| List or tabs                           | `Home` / `End`     | First / last item                 |
| Sidebar list                           | `Space`            | Select and stay in the list       |
| Invocations list                       | `Space`            | Open details                      |
| Invocations details                    | `↑` / `↓`          | Previous / next run               |
| List                                   | `Enter`            | Select and focus details          |
| Details                                | `Esc`              | Return to the list                |
| Target tree                            | `→`                | Expand or move to the first child |
| Target tree                            | `←`                | Collapse or move to the parent    |
| Tabs                                   | `←` / `→`          | Previous / next tab               |
| Sidebar divider                        | `←` / `→`          | Narrow / widen the sidebar        |
| Sidebar divider                        | `Home` / `End`     | Minimum / maximum width           |
| Command Palette                        | `↑` / `↓`          | Previous / next result            |
| Command Palette                        | `Enter` / `Esc`    | Select / dismiss                  |
| Workspace switcher                     | `Esc`              | Close                             |
| Build options or custom command filter | `Enter` / `Esc`    | Apply / cancel                    |
| Analytics                              | `Enter` or `Space` | Open the day in Invocations       |

## Development

- [Setup and checks](docs/development.md)

## License

[Apache-2.0](LICENSE)
