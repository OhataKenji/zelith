# Security

Zelith restricts who can read your local Bazel history.
It also hides values in specific fields before it saves build events.
It does not sandbox Bazel or remove every copy of a secret.

| What you do                                     | How Zelith protects you                                                                                 | Where that protection ends                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [Run Bazel](#running-bazel)                     | Zelith does not run text from the Run dialog as shell commands.                                         | Workspace code can run with your permissions and use the network.                 |
| [Record a build](#access-to-invocation-history) | Only local processes can connect directly. Other ordinary user accounts cannot read your history files. | Local senders need no authentication. Programs running as you can read the files. |
| [Pass a secret](#what-zelith-redacts)           | Zelith hides the value in `--test_env=TOKEN=demo`.                                                      | The same value can appear in a test argument or log.                              |
| [Use saved history](#using-saved-history)       | Re-run and Compare cannot recover a value from `<REDACTED>`.                                            | Earlier recordings and other files can still contain the original value.          |

## Running Bazel

### Workspace code

Zelith splits the text in the Run dialog into arguments.
It does not ask a shell to expand variables or run commands in that text.
This protects the launch step only. Zelith does not sandbox Bazel or the programs it runs.
Open only workspaces you trust.

### Network access

Zelith reads and analyzes your history on your machine.
The Timing view uses a bundled Perfetto viewer. It does not upload your profile to a website.

Bazel can still send data to a remote cache, an execution service or a build event server.
Your Bazel settings control those connections.
Zelith redacts its own records, not the data Bazel sends or the files Bazel writes.

Debug builds can export [development traces](development.md#development-traces) only when you set `ZELITH_OTLP_ENDPOINT`.
These traces report operations and timings, not Bazel inputs or artifacts.

## Access to invocation history

### Who can send events

By default, builds, tests, runs and queries started in Zelith send events to its local Build Event Service (BES).
You can [configure Bazel on the command line](../README.md#record-cli-invocations-optional) to use the same service.

The BES listens on the loopback interface (`127.0.0.1`).
It does not check who sent an event. A record in History is not proof that you started that invocation.
Do not forward the BES port to other machines.

An event can name a local file as a failed test log or a profile.
Zelith checks that the file is a regular file you own, but not that Bazel created it.
It may copy the contents into your local history. It does not send them back to the event sender.

### Who can read the files

Zelith uses Unix permissions to keep other ordinary user accounts out of your history.
It sets history directories to `0700` and creates the database and event files with mode `0600`.
Zelith does not encrypt these files. Programs running under your account can read them.

Workspaces do not have separate access permissions.
History can show invocations from multiple workspaces with the same Git `origin` URL.

## What Zelith redacts

Zelith decides what to hide by **where a value appears**, not by whether it looks like a secret.
For each [Build Event Protocol (BEP)](https://bazel.build/remote/bep) event, Zelith applies the rules before writing the event to disk or extracting history fields for SQLite.
The same rules apply even if the upload stops partway through.

### The same value in different fields

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

**Environment variables and command lines.**
Zelith keeps variable names but hides assigned values, even when Bazel reports variables you never typed.
It replaces raw copies of the command line because they can repeat those values.

**Credentials and URLs.**
Zelith hides specific headers, registry logins and JVM passwords.
For the URLs listed below, it hides user information, query strings and fragments.
For example, `https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
The host, port and path can remain visible, including any secret in the path.

**Other arguments and output.**
Zelith does not search for secrets in `--define`, `--jvmopt`, `--test_arg`, Starlark settings such as `--//pkg:api_key=demo` or arguments after `--` in `bazel run`.
Action command lines, other metadata, custom execution properties and artifact URLs can also contain secrets.
Zelith does not redact output, error messages, test logs or profiles.
Bazel itself can print settings with `--announce_rc`.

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

## Using saved history

### What stays on disk

Zelith does not automatically delete recordings or apply new redaction rules to old ones.
Upgrading, opening a recording, copying it or replaying a completed upload does not hide old values.
History, Compare and the Run dialog can still show them.

Zelith stores history in its app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

One Bazel invocation can have several upload attempts, including incomplete ones.
Each attempt has its own directory under `invocations/<invocation_id>/attempt/<number>/`.

- `bep.binpb.zst` can contain usernames (`BuildStarted.user`), machine names (`BuildStarted.host`), paths, artifact URLs (`File.uri`), arguments and output (`Progress.stdout` and `Progress.stderr`).
- `profile.json.gz` and `test_logs/` can contain copies of Bazel profiles and failed test logs. Zelith does not redact these copies.

Other files in the app data directory cover more than one invocation:

- `zelith.db` stores workspace paths, target patterns and query expressions. Zelith reads Git `origin` separately from BEP. The database can retain SSH usernames and private repository names even when the BEP record hides the login.
- `zelith.db-wal` can hold recent changes to the database. SQLite uses `zelith.db-shm` as an index for this log.
- `workspace.json` records the last workspace path and the target patterns you selected for discovery.

### Re-run and Compare

**Re-run** copies the saved options from `explicitCmdLine` into the Run dialog, except `--invocation_id`.
It does not restore startup options.
Arguments after `--` in `bazel run` can appear in the recording but not in that list.

Replace each `<REDACTED>` marker or remove its option before running.
If you leave `--test_env=TOKEN=<REDACTED>` unchanged, Bazel receives the literal string `<REDACTED>` as the value of `TOKEN`.

In tests, Bazel 8.7.0 and 9.3.1 crashed on `--remote_cache=https://<REDACTED>@cache.example` (exit code 37).
Both rejected `--remote_header=<REDACTED>` (exit code 2).

**Compare** can show that a variable name or a cache host changed.
If the visible parts match but a value is hidden, the result is **unknown**, not equal.
Compare marks the row but does not highlight the hidden value as a change.
It cannot tell a literal `<REDACTED>` from a value Zelith hid.

### Sharing a recording

History shows only part of what is on disk.
Check the text or files you plan to share. Prefer a short excerpt to a whole directory.
If you share an invocation directory, check every attempt, including incomplete ones.

If you shared a credential, revoke or rotate it.
Deleting the local recording does not remove shared copies or backups.
