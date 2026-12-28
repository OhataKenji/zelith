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

To trace a debug build, start [Jaeger](https://www.jaegertracing.io/docs/2.22/getting-started/) with OTLP/HTTP on port 4318
and run

```sh
ZELITH_OTLP_ENDPOINT=http://127.0.0.1:4318 mise exec -- pnpm tauri dev
```

Select `zelith-dev` in [Jaeger](http://localhost:16686). In traces from
TypeScript to Rust, `bazel.wait` shows time spent waiting for Bazel.

Keep inputs, artifacts and credentials out of traces.
