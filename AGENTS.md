# AGENTS.md

See [README.md](README.md) for the project overview and
[docs/development.md](docs/development.md) for development setup and checks.

## Workflow

- Before editing or reviewing code, read and follow
  [docs/styleguide.md](docs/styleguide.md), including the linked
  guide for the relevant language.
- When you change code, update the corresponding TLA+ proofs in the same change.
- Before creating or updating a PR description, read and follow
  [.github/pull_request_template.md](.github/pull_request_template.md),
  including instructions in HTML comments.

## Writing

- Use established terminology from primary sources. Do not coin new terms.
- See [Zelith terminology](docs/terminology.csv) if needed.

## Bazel Data Model

Zelith's UI reflects Bazel's data model directly so users build an accurate intuition for Bazel.

- Base UI views directly on Bazel CLI JSON and protobuf outputs.
- Do not reshape, merge, rename, or infer data in ways that hide or distort Bazel's data model.

## Observability

Observability helps us understand how Zelith behaves and investigate unexpected
problems without knowing its implementation.

- Pass trace context across Tauri IPC to follow operations from TypeScript to Rust.
- Distinguish Bazel waits from disk and network I/O in [development traces](docs/development.md#development-traces).
- In Rust, use `zelith::operations` and default to `skip_all`. Keep sensitive
  data, including Bazel inputs and artifacts, out of traces.

## /README.md

The root README is the entry point for first-time visitors.

- Keep only information that helps them understand Zelith's value,
  get started, or avoid costly mistakes.
- Omit obvious explanations, exhaustive feature descriptions,
  and routine operating instructions.
- Put detailed guides in docs/ when needed.

## Compatibility

This project is still in development. Do not preserve backward
compatibility unless explicitly requested. Implement changes as if the
new design had been in place from the beginning: remove obsolete paths
rather than adding compatibility layers or legacy fallbacks, and update
affected callers, tests, and documentation together.

## Policy

- This repository is PUBLIC. Do not commit or push private or sensitive data.
- Store temporary files outside the repository, for example in `/tmp`.
  Set browser profile directories, including Chrome's `--user-data-dir`,
  outside the repository as well.
