# Development

Tauri v2 (Rust + system WebView) app. Frontend is Vite + Svelte 5 + TypeScript.

See the [frontend README](../src/README.md) for state ownership and the UI update flow.

## Getting started

Tool versions are pinned with [mise](https://mise.jdx.dev/).

```sh
mise install   # installs the pinned tools (trusts mise.toml on first run)
mise exec -- pnpm install
mise exec -- pnpm tauri dev    # run the app in dev mode
mise exec -- pnpm tauri build -- --locked  # build a release bundle
```

The first dev run or build needs internet access to download Perfetto. The bundled Timing viewer works offline.

Commits are scanned for secrets by [gitleaks](https://github.com/gitleaks/gitleaks)
via [lefthook](https://lefthook.dev) (installed on `pnpm install`).

## Checks

Checks are defined as [mise tasks](https://mise.jdx.dev/tasks/) in `mise.toml`.

```sh
mise run check           # all checks (frontend, rust, then actions)
mise run check:frontend  # type check, tests, format check, lint, build
mise run check:rust      # cargo fmt --check, clippy, test (src-tauri/)
mise run check:actions   # lint GitHub Actions workflows
mise run fmt             # auto-format (oxfmt + cargo fmt)
```

All of the above run in CI (`.github/workflows/`).

To check the finite-state models with TLC, follow [Run the models](../specs/README.md#run-the-models).

The modules graph parser is tested against a fixture captured from a real
`bazel mod graph --output=json` run (`src-tauri/tests/fixtures/`).

## Development traces

Start [Jaeger](https://www.jaegertracing.io/docs/2.22/getting-started/) with OTLP/HTTP on port 4318, then run:

```sh
ZELITH_OTLP_ENDPOINT=http://127.0.0.1:4318 mise exec -- pnpm tauri dev
```

View traces under `zelith-dev` in [Jaeger](http://localhost:16686).
Export is debug-only and opt-in. Inputs, artifacts and inherited OTLP credentials stay local.
Exit may drop traces.

The Vite dev build inside Tauri adds coarse `ui.*` spans when the debug core
exports. `ui.startup` covers module evaluation through session init. An
initial snapshot error marks startup as failed unless the session already
received state through a notification. `ui.refresh` covers a refresh
through snapshot publication, `ui.query` the query calls and `ui.graph` the
graph worker render. Frontend spans nest with the native ones. A refresh
produces this trace.

```text
ui.refresh
└── ipc.refresh
    └── workspace.refresh
        ├── bazel.spawn
        ├── bazel.query
        │   ├── bazel.wait
        │   ├── bazel.drain
        │   └── query.label_kind_parse
        └── snapshot.index_build
```

`ipc.*` measures the invoke wall time and the native handler adopts its
context. `query.label_kind_parse` includes the streamed output-file read.
`ui.query` covers `ipc.run_query` once, or twice for a successful plain
query, labels then DOT. Preview and release builds record no frontend spans.

Add a span per major operation and per expensive handoff between phases,
never per item or per poll. `bazel.wait` includes the Bazel server queue
until the client exits. `bazel.drain` covers the post-exit waits for
bounded `bazel info` and `bazel mod` pipe joins, the PTY capture join,
query editor stdout/stderr reads, and the stderr join before output-file
parsing in target and snapshot fetches. Keep parse and decode
spans apart from disk reads. Do not sum nested or concurrent spans or treat
a span's residual time as CPU. `invocation.start` returns after launch. The
detached `invocation.execute` keeps `bazel.wait` in the launch trace.

To check a refresh, trigger one in the dev app and find the trace containing
`ui.refresh` in Jaeger. The native spans should match the tree above.

Each BES stream has a `bes.stream` trace. `bes.receive` includes time waiting
for Bazel to send events and close its request stream. Its `append_ms` field
totals the time spent waiting for event writes. `bes.save` covers the
blocking-worker queue, final persistence after EOF, and the history notification.
`bes.ack` records when Zelith queues acknowledgements for the gRPC response,
including response backpressure. Bazel's logs report whether it received them.
Measure the receiver's tail from `bes.receive.build_finished` to the end
of `bes.ack`. For time spent copying files before EOF, check
`bes.save.profile` and `bes.save.execution_log`.
