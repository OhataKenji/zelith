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
`bazel mod graph --output=json` run (`src-tauri/tests/fixtures/`). `bazel mod
explain` needs an explicit `--depth`: its default view hides transitive
modules entirely (verified on Bazel 7, 8 and 9).

## Development traces

Start [Jaeger](https://www.jaegertracing.io/docs/2.22/getting-started/) with OTLP/HTTP on port 4318, then run:

```sh
ZELITH_OTLP_ENDPOINT=http://127.0.0.1:4318 mise exec -- pnpm tauri dev
```

View native timings under `zelith-dev` in [Jaeger](http://localhost:16686).
Export is debug-only and opt-in. Inputs, artifacts and inherited OTLP credentials stay local.
Background threads use separate traces; exit may drop traces.

To see whether Analytics delays a history save, compare `analytics.query`
and `bes.save.database`. For the process-wide store mutex, `store.lock.wait`
measures acquisition and `store.lock.hold` measures time under the guard.
The `request` field identifies a read, write or close. For a read-only WAL
connection, Analytics runs its transaction between the `read` and `close`
spans. Other operations, including initialization and migration, hold the
mutex through SQLite close. SQLite lock waits are part of the database work.

Each BES stream has a `bes.stream` trace. `bes.receive` includes time waiting
for Bazel to send events and close its request stream. Its `append_ms` field
totals the time spent waiting for event writes. `bes.save` covers the
blocking-worker queue, final persistence after EOF, and the history notification.
`bes.ack` records when Zelith queues acknowledgements for the gRPC response,
including response backpressure. Bazel's logs report whether it received them.
Measure the receiver's tail from `bes.receive.build_finished` to the end
of `bes.ack`. For time spent copying files before EOF, check
`bes.save.profile` and `bes.save.execution_log`.
