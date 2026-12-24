# Security

Zelith runs Bazel under your account and stores history locally.
It restricts access to history files but does not verify who sent each event or remove every secret.

| Boundary                        | Protection                                           | Limit                                                                 |
| ------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| [Execution](#execution)         | No shell interprets Run dialog input.                | Workspace code can use your permissions.                              |
| [Communication](#communication) | The event service listens locally.                   | Senders are unauthenticated. Bazel can send data elsewhere.           |
| [Storage](#storage)             | Zelith redacts selected fields before saving events. | Programs running as you can read the files. Logs can contain secrets. |
| [Presentation](#presentation)   | Query results appear as text or images.              | Results can be inaccurate. Saved arguments may be unsafe to run.      |

## Execution

Zelith splits Run dialog input into arguments and passes them directly to Bazel.
No shell expands variables or runs commands in that input.

**Open only workspaces you trust.** Zelith does not sandbox Bazel or its child processes.
Workspace code can read or change your files.
Even without a build, `bazel query` can [evaluate `BUILD` files and the `.bzl` files they load](https://bazel.build/rules/rules-tutorial#evaluation-model) to list targets.
Large queries can consume substantial CPU time and memory.

## Communication

### Incoming build events

By default, builds, tests, runs and queries started in Zelith send events to its local Build Event Service (BES).
[CLI invocations](../README.md#record-cli-invocations-optional) can use it too.

The BES listens on `127.0.0.1` (loopback) without authentication.
Any process with access to the port can submit events, even under another account.
History cannot prove you ran a command or chose its options.

The BES accepts references to [local files](#what-zelith-stores) but does not return their contents.
Do not forward the port.

### Outgoing data

Zelith analyzes history locally. Its redaction rules do not apply to data Bazel sends elsewhere.
Check your Bazel settings for remote caches, execution services and other build event servers.

Only debug builds with `ZELITH_OTLP_ENDPOINT` set can export [development traces](development.md#development-traces).
These contain operations and timings, not Bazel inputs or artifacts.

## Storage

### What Zelith stores

Zelith immediately unlinks its temporary Console log. The file disappears when the last handle closes.
Output sent in build events can persist.

Zelith stores history in its app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

An invocation can have multiple upload attempts, each under `invocations/<invocation_id>/attempt/<number>/`.

- `bep.binpb.zst`: Build events can include usernames, machine names, paths, artifact URLs, arguments, standard output and standard error.
- `profile.json.gz`: Zelith stops copying profiles over 512 MiB. A partial copy can remain.
- `test_logs/`: Up to 16 MiB per failed test log and 64 MiB of log text per attempt.

Zelith copies profiles and logs only from regular local files you own.
It does not check whether Bazel created them, so an event can trigger a copy of an unrelated file.

Files shared across invocations in the app data directory:

- `zelith.db`: Workspace paths, target patterns, query expressions and, when available, Git `origin` URLs.
- `zelith.db-wal`: Can contain recent database changes. SQLite indexes this log in `zelith.db-shm`.
- `workspace.json`: Last workspace path and target patterns selected for discovery.

Zelith reads `origin` directly from Git, independently of build events.
It skips URLs with passwords, query strings or fragments, and non-SSH URLs with usernames.
SSH usernames and private repository names can remain.

### What Zelith redacts

Zelith redacts **specific fields**, not every occurrence of a secret.
It applies the rules to each [Build Event Protocol (BEP)](https://bazel.build/remote/bep) event before writing it to disk or extracting fields for SQLite.
This holds even if the upload stops early.

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

**Environment variables.** In recognized environment options and execution requests, Zelith keeps variable names but hides assigned values, including those Bazel reports automatically.
It also hides raw copies of the Bazel command line that can repeat those values.

**Credentials.** Zelith hides selected request headers, registry credentials and JVM passwords.

**URLs.** In recognized fields for remote services, repositories and downloads, Zelith hides user information, query strings and fragments.
`https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
Hosts, ports and paths can remain visible, including secrets in paths.

**Where secrets can remain:**

- `--define`, `--jvmopt`, `--test_arg`, Starlark settings like `--//pkg:api_key=demo` and arguments after `--` in `bazel run`.
- Action command lines, other metadata, custom execution properties and artifact URLs.
- Unredacted output and errors, including settings Bazel prints with `--announce_rc`.
- Bazel's own files and the test logs and profiles Zelith copies without redaction.

These examples are not exhaustive. If you are unsure whether Zelith hides a value, assume it can appear in the recording.
For exact coverage, check the [redaction rules and tests](../src-tauri/src/store/redact.rs) and [event storage code and tests](../src-tauri/src/store/events.rs) for the version of Zelith that made the recording.

### Who can read or change history

Unix permissions restrict direct file access, not [who can add records through the BES](#incoming-build-events).

Zelith sets history directories to `0700` and creates database and event files with mode `0600`.
It sets no explicit mode for `workspace.json`.

Programs running as you can read or change these unencrypted files.
History is not a tamper-proof audit log.

### How long records last

Recordings never expire automatically, even for incomplete uploads. History has no overall size limit.
Upgrading, opening or copying a recording, or replaying a completed upload does not apply new redaction rules to old data.

## Presentation

### Query results and profiles

Query displays raw output as text and SVG graphs as images, not inline markup.
This prevents SVG scripts from running in the page.

Timing uses a bundled Perfetto viewer on a separate origin.
Its single-use link grants access only to the selected profile.
Neither view verifies the source or accuracy of the data.

### History and Compare

Workspace filters limit visibility, not access.
History can include workspaces sharing a Git `origin` URL.
History, Compare and the Run dialog can expose unredacted values from older recordings.

Compare shows changes to variable names or cache hosts.
If the visible parts match but a value is hidden, the result is **unknown**, not equal.
Compare marks the row but does not highlight the hidden value as a change.
It cannot distinguish a literal `<REDACTED>` from a redaction.

### Re-run

Zelith does not verify that saved arguments are safe.
**Review the command, target pattern and all options in the Run dialog.**

Re-run restores the command options Bazel recorded as explicit, except `--invocation_id`.
It skips startup options. Arguments after `--` in `bazel run` may be recorded but absent from this list.

Replace each `<REDACTED>` marker or remove its option. Bazel receives remaining markers literally:
`--test_env=TOKEN=<REDACTED>` sets `TOKEN` to `<REDACTED>`.

Markers in URLs or headers can cause Bazel to reject the command or crash.

---

> [!IMPORTANT]
> **Sharing a recording**
>
> History shows only part of [what is on disk](#what-zelith-stores).
> Prefer a short excerpt checked for secrets. Before sharing a directory, check every attempt, including incomplete ones.
> Revoke or rotate exposed credentials. Deleting local recordings leaves shared copies and backups intact.
