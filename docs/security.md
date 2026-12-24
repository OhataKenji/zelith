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

- `bep.binpb.zst`: Build events can include usernames (`BuildStarted.user`), machine names (`BuildStarted.host`), paths, artifact URLs (`File.uri`), arguments and output (`Progress.stdout`, `Progress.stderr`).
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

Zelith redacts **specific fields** rather than scanning for secrets.
It applies the rules to each [Build Event Protocol (BEP)](https://bazel.build/remote/bep) event before writing it to disk or extracting fields for SQLite.
This holds even if the upload stops early.

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

**Environment variables.** In environment options and execution requests, Zelith keeps names but hides assigned values, including those Bazel reports automatically.
It also hides raw command lines that can repeat them.

**Credentials.** Zelith hides specific headers, registry logins and JVM passwords.
For the URLs listed below, it hides user information, query strings and fragments.
`https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
Hosts, ports and paths can remain visible, including secrets in paths.

**Where secrets can remain:**

- `--define`, `--jvmopt`, `--test_arg`, Starlark settings like `--//pkg:api_key=demo` and arguments after `--` in `bazel run`.
- Action command lines, other metadata, custom execution properties and artifact URLs.
- Unredacted output and errors, including settings Bazel prints with `--announce_rc`.
- Bazel's own files and the test logs and profiles Zelith copies without redaction.

<details>
<summary>Exact redaction rules for Bazel options and event fields</summary>

**Event fields**

- `OptionsParsed`: Check explicit and effective startup and command options, including flag policy values.
- Structured command lines: Check `option_value` and `combined_form`.
- `--build_metadata`, `BuildMetadata` and `WorkspaceStatus`: Match `EXPLICIT_COMMAND_LINE` and repository keys ignoring ASCII case and optional `STABLE_` or `VOLATILE_` prefixes.

The [receiver](../src-tauri/src/store/events.rs) re-encodes events handled by the [redaction rules](../src-tauri/src/store/redact.rs), dropping unknown protobuf fields.
Other events retain their original bytes.

**Environment variables and raw command lines**

- Hide assigned values in `--client_env`, `--action_env`, `--host_action_env`, `--repo_env`, `--test_env` and `--run_env`.
- Hide all values in `ExecRequestConstructed.environment_variable`, including non-text values. Hide entries containing `=` in `environment_variable_to_clear`.
- Replace `BuildStarted.options_description`, `UnstructuredCommandLine.args` and the contents of the `tool` command line with `<REDACTED>`.
- Replace the values of `--default_override`, `--invocation_policy`, `--experimental_tool_command_line` and the `EXPLICIT_COMMAND_LINE` metadata key.

`--test_env=NAME` inherits a value. `--test_env==NAME` unsets it in Bazel 9.3.1 but fails in 8.7.0.
Neither assigns a value. Zelith hides empty assignments (`--test_env=NAME=`) and malformed unsets (`--test_env==NAME=value`).

**Credentials**

- Headers: Hide the name and value in `--bes_header`, `--remote_header`, `--remote_cache_header`, `--remote_exec_header` and `--remote_downloader_header`.
- Registry logins: In `--remote_default_exec_properties`, hide `container-registry-username` and `container-registry-password` values, ignoring ASCII case in names. Hide the entire legacy `--remote_default_platform_properties` message.
- JVM passwords: In `--host_jvm_args`, hide `-D` values for `http.proxyPassword`, `https.proxyPassword`, `javax.net.ssl.keyStorePassword` and `javax.net.ssl.trustStorePassword`.

**URLs**

- Downloads: `--registry` and `FetchId.url` in the event ID and its parent's `children`.
- Remote services: `--remote_cache`, `--remote_http_cache`, `--remote_rest_cache`, `--remote_executor`, `--remote_downloader`, `--experimental_remote_downloader`, `--experimental_remote_output_service`, `--remote_proxy`, `--remote_cache_proxy` and `--remote_bytestream_uri_prefix`.
- BES: `--bes_backend`, `--bes_proxy` and `--bes_results_url`.
- Repository metadata: `REPO_URL`, `GIT_URL`, `GIT_REPOSITORY_URL`, `CI_REPOSITORY_URL`, `CIRCLE_REPOSITORY_URL`, `BUILDKITE_REPO`, `GITHUB_REPOSITORY` and `TRAVIS_REPO_SLUG`.

Hide the login in Git's `user@host:path` form and the entire value for ambiguous addresses.
Use the same tag for a redacted fetch URL in the event and its parent.
Tags distinguish signed downloads within an attempt and change between attempts.

</details>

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

Re-run restores explicit command options (`explicitCmdLine`) except `--invocation_id`.
It skips startup options. Arguments after `--` in `bazel run` may be recorded but absent from this list.

Replace each `<REDACTED>` marker or remove its option. Bazel receives remaining markers literally:
`--test_env=TOKEN=<REDACTED>` sets `TOKEN` to `<REDACTED>`.

Bazel 8.7.0 and 9.3.1 crashed on `--remote_cache=https://<REDACTED>@cache.example` (exit code 37).
Both rejected `--remote_header=<REDACTED>` (exit code 2).

---

> [!IMPORTANT]
> **Sharing a recording**
>
> History shows only part of [what is on disk](#what-zelith-stores).
> Prefer a short excerpt checked for secrets. Before sharing a directory, check every attempt, including incomplete ones.
> Revoke or rotate exposed credentials. Deleting local recordings leaves shared copies and backups intact.
