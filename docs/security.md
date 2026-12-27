# Security

Zelith runs Bazel locally and records build history on your machine.
This guide describes what Zelith protects and what it does not.

## 1. Execution

Bazel and its child processes run with your OS user permissions.
Even `bazel query` can [evaluate `BUILD` files and the `.bzl` files they load](https://bazel.build/rules/rules-tutorial#evaluation-model).

Open only workspaces you trust.

## 2. Local Build Event Service (BES)

By default, invocations started in Zelith send build events to its local Build Event Service (BES).
[CLI invocations](../README.md#record-cli-invocations-optional) can use it too.

The BES listens on `127.0.0.1` without authentication.
Any local process that can reach the port can submit events, including processes run by other users.

For example:

- History records cannot prove that you ran a command or chose its options.
- Build events reference profiles, execution logs, and test logs by local file path, so a forged event can make Zelith copy any regular file you own into history.
- A local process can also make Zelith delete a file you own named `zelith_tmp_bazel_compact_exec_log.binpb.zst` by reporting its directory as the workspace.

## 3. Storage and redaction

### Where history is stored and who can read it

History files are stored unencrypted.
Any program running as your OS user can read or modify them.

Zelith sets history directories to mode `0700` and creates database and event files with mode `0600`.
It leaves `workspace.json` with the OS default permissions.

Zelith immediately unlinks its temporary Console log, whereas output sent in build events can remain on disk.

History lives in Zelith's app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

Files per invocation attempt under `invocations/<invocation_id>/attempt/<number>/`:

- `bep.binpb.zst`: Build events, which can include usernames, machine names, paths, artifact URLs, arguments, standard output, and standard error.
- `profile.json.gz`: Copied Bazel profile.
- `execution_log.binpb.zst`: Copied Bazel compact execution log.
- `test_logs/`: Copied failed test logs.

Files shared across invocations in the app data directory:

- `zelith.db` (and SQLite's `zelith.db-wal` / `zelith.db-shm` files): Workspace paths, target patterns, query expressions, and, when available, Git `origin` URLs.
- `workspace.json`: Last workspace path and target patterns selected for discovery.

Zelith reads `origin` directly from Git, independently of build events.
It skips URLs with passwords, query strings, or fragments.
Usernames can remain only in `ssh://` URLs and `user@host:path` remotes.
Private repository names can remain.

### Compact execution logs

Zelith saves a copy of each local compact execution log that Bazel reports.
It skips files larger than 512 MiB.
The copy includes any passwords or tokens in command arguments or environment variables.
Opening Execution log in Compare can display unredacted environment variables, arguments, and file paths, including unchanged ones. Check them before sharing screenshots.

Zelith deletes `%workspace%/zelith_tmp_bazel_compact_exec_log.binpb.zst` as soon as it copies the file. It leaves other logs in place.

- If you run builds at the same time, give each build its own log file. Otherwise, one build can overwrite another’s log before Zelith copies it.
- To stop Bazel from writing new logs, remove `--execution_log_compact_file` from your Bazel options. Zelith keeps the copies it already has.
- To delete copies from all workspaces, quit Zelith and stop any running builds. In the [app data directory](#where-history-is-stored-and-who-can-read-it), review and delete files matching `invocations/*/attempt/*/execution_log.binpb.zst`. This also removes copies from interrupted builds.

### Redaction

Redaction applies only to specific structured [Build Event Protocol (BEP)](https://bazel.build/remote/bep) fields before saving events or extracting fields for `zelith.db`.
It runs even if an upload stops early, and it does not scan stdout, stderr, test logs, execution logs, or profiles.

| Source             | Bazel reports                                 | Zelith saves                                          |
| ------------------ | --------------------------------------------- | ----------------------------------------------------- |
| Environment option | `--test_env=TOKEN=demo`                       | `--test_env=TOKEN=<REDACTED>`                         |
| Request header     | `--remote_header=X-Token=demo`                | `--remote_header=<REDACTED>`                          |
| URL field          | `https://ci@cache.example/project-1?key=demo` | `https://<REDACTED>@cache.example/project-1?key=demo` |
| Test argument      | `--test_arg=TOKEN=demo`                       | `--test_arg=TOKEN=demo`                               |
| Test output        | `TOKEN=demo`                                  | `TOKEN=demo`                                          |

#### Examples of redacted `BuildEvent` fields

- Selected flags such as `--test_env`, `--remote_header`, and `--remote_cache` in `options_parsed.cmd_line`
- `exec_request.environment_variable[].value`

#### Where secrets can remain

Examples:

- Secrets in URL paths, hosts, or ports.
- `--define`, `--jvmopt`, `--test_arg`, Starlark settings such as `--//pkg:api_key=demo`, and arguments after `--` in `bazel run`.
- Action command lines, other metadata, custom execution properties, and artifact URLs.
- Output on stdout and stderr, including settings printed by `--announce_rc`.
  Bazel may repeat a URL with credentials in a download warning even when Zelith redacts it in the recorded options.
- Bazel's own files, and the test logs, execution logs and profiles Zelith copies without redaction.

Redaction runs only when a recording is saved.
Upgrading Zelith, or opening and copying an existing recording, does not apply new redaction rules to old data.

For exact coverage in the version of Zelith that created a recording, check the [redaction rules and tests](../src-tauri/src/store/redact.rs) and [event storage code and tests](../src-tauri/src/store/events.rs).

### External services and sharing

Zelith's redaction applies only to what Zelith saves.
Data that Bazel sends to remote caches, execution services, or other build event servers follows your Bazel settings.

The Invocations view shows only part of what is stored on disk.
Before sharing a log or recording directory, check all files you include—such as other attempts, test logs, profiles, and `zelith.db`—for secrets.
