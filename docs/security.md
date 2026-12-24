# Security

Zelith runs Bazel under your account and keeps build history on your machine.
It limits access to that history, but it does not isolate workspace code or remove every copy of a secret.

| Boundary                        | How Zelith protects you                                                              | Where that protection ends                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| [Execution](#execution)         | The Run dialog does not run your input as a shell script.                            | Workspace code can run with your permissions.                                         |
| [Communication](#communication) | The build event service listens only on your machine.                                | It does not verify senders or stop Bazel from sending data elsewhere.                 |
| [Storage](#storage)             | File permissions restrict access. Zelith hides selected values before saving events. | Programs running as you can read the files. Logs can still contain secrets.           |
| [Presentation](#presentation)   | Zelith displays query results as text or images, not page code.                      | It does not verify that the results are true or that saved arguments are safe to run. |

## Execution

Zelith splits the text in the Run dialog into arguments and passes them directly to Bazel.
It does not ask a shell to expand variables or run commands in that text.

**Open only workspaces you trust.** Zelith does not sandbox Bazel or the programs it starts.
Workspace code can read or change files that your account can access.
Even a query can use substantial CPU time and memory.

## Communication

### Incoming build events

By default, builds, tests, runs and queries started in Zelith send events to its local Build Event Service (BES).
You can [configure CLI invocations](../README.md#record-cli-invocations-optional) to use the same service.

The BES listens on `127.0.0.1` (loopback). It does not authenticate senders.
Any process that can reach the port can submit events, including references to [local files](#what-zelith-stores).
The BES does not return the contents of those files to the sender.
Do not forward the port to other machines.

### Outgoing data

Zelith analyzes history locally. Bazel can still send build data to a remote cache, an execution service or another build event server.
Check your Bazel settings for those destinations. Zelith's redaction rules do not apply to that traffic.

Debug builds can export [development traces](development.md#development-traces) only when you set `ZELITH_OTLP_ENDPOINT`.
These traces report operations and timings, not Bazel inputs or artifacts.

## Storage

### What Zelith stores

Zelith captures Console output in a temporary file.
The same output can persist if Bazel also sends it in a build event.

Zelith stores history in its app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

Each Bazel invocation can have several upload attempts.
Zelith stores each attempt under `invocations/<invocation_id>/attempt/<number>/`.

- `bep.binpb.zst` contains build events. These can include usernames (`BuildStarted.user`), machine names (`BuildStarted.host`), paths, artifact URLs (`File.uri`), arguments and output (`Progress.stdout` and `Progress.stderr`).
- `profile.json.gz` and `test_logs/` hold copies of the profile and failed test logs when available.

For these copies, Zelith checks that the event points to a local, regular file you own.
It does **not** check that Bazel created the file. An event can cause Zelith to copy an unrelated file into your history.
Zelith accepts profiles up to 512 MiB and keeps up to 16 MiB per failed test log, with a total of 64 MiB of log text per attempt.

The app data directory also contains files shared across invocations:

- `zelith.db` stores workspace paths, target patterns and query expressions. Zelith reads Git `origin` separately from build events. It skips URLs with passwords, queries or fragments, but can store SSH usernames and private repository names.
- `zelith.db-wal` can hold recent changes to the database. SQLite uses `zelith.db-shm` as an index for this log.
- `workspace.json` records the last workspace path and the target patterns you selected for discovery.

### What Zelith redacts

Zelith hides values based on **where they appear**, not whether they look like secrets.
It applies these rules to [Build Event Protocol (BEP)](https://bazel.build/remote/bep) events **before** writing them to disk or extracting fields for SQLite.
The same rules apply if the upload stops partway through.

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

**Environment variables and command lines.**
In environment options and execution requests, Zelith keeps variable names but hides assigned values, even for variables you never typed.
It replaces raw copies of the command line because they can repeat those values.

**Credentials and URLs.**
Zelith hides specific headers, registry logins and JVM passwords.
For known service, download and repository URLs, it hides user information, query strings and fragments.
For example, `https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
The host, port and path can remain visible, including any secret in the path.

**Other arguments and output.**
Zelith does not search for secrets in `--define`, `--jvmopt`, `--test_arg`, Starlark settings such as `--//pkg:api_key=demo` or arguments after `--` in `bazel run`.
Action command lines, other metadata, custom execution properties and artifact URLs can also contain secrets.
Zelith does not redact output or error messages. Bazel itself can print settings with `--announce_rc`.
The rules do not change Bazel's own files or the contents of the test logs and profiles Zelith copies.

<details>
<summary>Exact redaction rules for Bazel options and event fields</summary>

**Event fields**

- `OptionsParsed`: Apply the rules to both explicit and effective startup and command options, including flag policy values.
- Structured command lines: Check both `option_value` and `combined_form`.
- `--build_metadata`, `BuildMetadata` and `WorkspaceStatus`: Match the keys below regardless of ASCII case, with or without a `STABLE_` or `VOLATILE_` prefix.

The [receiver](../src-tauri/src/store/events.rs) re-encodes events handled by the [redaction rules](../src-tauri/src/store/redact.rs).
This drops unknown protobuf fields in those events. Other events keep their original bytes.

**Environment variables and raw command lines**

- Hide assigned values in `--client_env`, `--action_env`, `--host_action_env`, `--repo_env`, `--test_env` and `--run_env`.
- Hide all values in `ExecRequestConstructed.environment_variable`, including non-text values. Hide entries containing `=` in `environment_variable_to_clear`.
- Replace `BuildStarted.options_description`, `UnstructuredCommandLine.args` and the contents of the `tool` command line with `<REDACTED>`.
- Replace the values of `--default_override`, `--invocation_policy`, `--experimental_tool_command_line` and the `EXPLICIT_COMMAND_LINE` metadata key.

`--test_env=NAME` inherits a value. Bazel 9.3.1 accepts `--test_env==NAME` to unset it; Bazel 8.7.0 rejects that syntax.
Neither form contains an assignment to hide.
Zelith hides empty assignments (`--test_env=NAME=`) and malformed unsets (`--test_env==NAME=value`).

**Credentials**

- Headers: Hide the name and value in `--bes_header`, `--remote_header`, `--remote_cache_header`, `--remote_exec_header` and `--remote_downloader_header`.
- Registry logins: In `--remote_default_exec_properties`, hide the values of `container-registry-username` and `container-registry-password`. Match names regardless of ASCII case. Hide the entire legacy `--remote_default_platform_properties` message.
- JVM passwords: In `--host_jvm_args`, hide `-D` values for `http.proxyPassword`, `https.proxyPassword`, `javax.net.ssl.keyStorePassword` and `javax.net.ssl.trustStorePassword`.

**URLs**

- Downloads: `--registry` and `FetchId.url` in the event ID and its parent's `children`.
- Remote services: `--remote_cache`, `--remote_http_cache`, `--remote_rest_cache`, `--remote_executor`, `--remote_downloader`, `--experimental_remote_downloader`, `--experimental_remote_output_service`, `--remote_proxy`, `--remote_cache_proxy` and `--remote_bytestream_uri_prefix`.
- BES: `--bes_backend`, `--bes_proxy` and `--bes_results_url`.
- Repository metadata: `REPO_URL`, `GIT_URL`, `GIT_REPOSITORY_URL`, `CI_REPOSITORY_URL`, `CIRCLE_REPOSITORY_URL`, `BUILDKITE_REPO`, `GITHUB_REPOSITORY` and `TRAVIS_REPO_SLUG`.

Hide the login in Git's `user@host:path` form. Hide the whole value if the address is ambiguous.
For a redacted fetch URL, use the same tag in the event and its parent.
The tag distinguishes signed downloads within one upload attempt and changes between attempts.

</details>

### Who can read or change history

Zelith uses Unix permissions to keep other ordinary user accounts out of your history.
It sets history directories to `0700` and creates the database and event files with mode `0600`.
Zelith does not encrypt these files. Programs running under your account can read or change them.
History is not a tamper-proof audit log.

### How long records last

Zelith does not automatically delete old recordings, even for incomplete uploads.
The limits on individual files do not cap the total disk space history can use.
Upgrading, opening a recording, copying it or replaying a completed upload does not apply new redaction rules to old data.

## Presentation

### Query results and profiles

The Query view displays raw output as text. It shows each SVG graph as an image instead of inserting the SVG into the page as markup.
This keeps the graph from running scripts in the page. It does not tell you whether the output is accurate.

The Timing view opens the selected profile in a bundled Perfetto viewer on a separate origin.
Zelith gives the viewer a single-use link to read that profile, not access to the whole history directory.

### History and Compare

Filtering by workspace changes what you see, not what you can access.
History can show invocations from several workspaces with the same Git `origin` URL.
History, Compare and the Run dialog can show values that older recordings saved in full.

**Compare** can show that a variable name or a cache host changed.
If the visible parts match but a value is hidden, the result is **unknown**, not equal.
Compare marks the row but does not highlight the hidden value as a change.
It cannot tell a literal `<REDACTED>` from a value Zelith hid.

### Re-run

Re-run copies the saved command options from `explicitCmdLine` into the Run dialog, except `--invocation_id`.
It does not restore startup options.
Arguments after `--` in `bazel run` can appear elsewhere in the recording without appearing in that list.

**Replace each `<REDACTED>` marker or remove its option before running.**
Zelith passes any markers you leave in the field to Bazel as literal text.
For example, `--test_env=TOKEN=<REDACTED>` sets `TOKEN` to the string `<REDACTED>`.

In tests, Bazel 8.7.0 and 9.3.1 crashed on `--remote_cache=https://<REDACTED>@cache.example` (exit code 37).
Both rejected `--remote_header=<REDACTED>` (exit code 2).

---

> [!IMPORTANT]
> **Sharing a recording**
>
> History shows only part of [what is on disk](#what-zelith-stores).
> Share a short excerpt after checking it for secrets. If you share a directory, check every attempt, including incomplete ones.
> If you shared a credential, revoke or rotate it. Deleting the local recording does not remove shared copies or backups.
