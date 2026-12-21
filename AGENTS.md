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

## Observability

> Observability lets you understand a system from the outside by letting
> you ask questions about that system without knowing its inner workings.
>
> — [OpenTelemetry](https://opentelemetry.io/docs/concepts/observability-primer/#what-is-observability)

- In TypeScript and Rust, record operation outcomes and failure reasons.
- Pass trace context across IPC.
- For slow operations, use [spans](docs/development.md#development-traces)
  to distinguish CPU work, rendering, disk I/O, network I/O, and Bazel waits.
- In Rust, use the `zelith::operations` target and default to `skip_all`
  with `#[tracing::instrument]`.
- Never record sensitive data. Avoid per-item spans in hot loops.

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
