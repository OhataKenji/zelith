# Security

**Treat Bazel invocation history as sensitive.**
Zelith redacts specific fields, not every occurrence of a secret.
If a test prints its environment, the same token that Zelith hides in `--test_env` can appear in the test log.

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

## Before you run Bazel

Open only workspaces you trust. Bazel can run code from the workspace with your permissions.

Zelith's local Build Event Service (BES) listens on loopback and does not authenticate senders.
A process that can reach the listener can name a file you own as a test log or profile, and Zelith may copy it into a recording.
Do not forward the BES port to other machines.

## When Zelith records an invocation

By default, builds, tests, runs and queries started in Zelith send events to its local BES.
[CLI invocations](../README.md#record-cli-invocations-optional) use the same service when you configure Bazel to send events to it.

In both cases, Zelith redacts selected [Build Event Protocol (BEP)](https://bazel.build/remote/bep) fields **before** writing events to disk or extracting history fields for SQLite.
The same rules apply if the upload stops partway through.
Redaction does not change what Bazel executes, writes to its own files or sends to other services.

### What Zelith redacts

**Environment values and raw command lines (Tier 0).**
Bazel can report environment variables you never typed.
Zelith keeps variable names but hides assigned values, including those you set explicitly.
It replaces raw copies of the command line with `<REDACTED>` because they can repeat those values.

**Known credentials and URLs (Tier 1).**
Zelith hides specific request headers, registry logins and JVM passwords.
In known service, download and repository URLs, it hides user information, query strings and fragments.
For example, `https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
Hosts, ports and paths can remain visible. **Do not put secrets in URL paths.**

<details>
<summary>Which Bazel options and BEP fields do these rules cover?</summary>

The option rules apply to explicit and effective startup and command options in `OptionsParsed`, flag policy values, and both `option_value` and `combined_form` in structured command lines.
Zelith matches metadata keys in `--build_metadata`, `BuildMetadata` and `WorkspaceStatus` regardless of ASCII case, with or without a `STABLE_` or `VOLATILE_` prefix.

**Environment variables**

- `--client_env`, `--action_env`, `--host_action_env`, `--repo_env`, `--test_env` and `--run_env`
- `ExecRequestConstructed.environment_variable`, including non-text values

`--test_env=NAME` inherits a value from the client environment.
Bazel 9.3.1 accepts `--test_env==NAME` to unset a variable; Bazel 8.7.0 rejects that syntax. Neither form contains an assigned value to hide.
Zelith masks empty assignments (`--test_env=NAME=`) and malformed unsets (`--test_env==NAME=value`), including assignments in `environment_variable_to_clear`.

**Raw command lines**

- `BuildStarted.options_description`, `UnstructuredCommandLine.args` and the contents of the wrapper's `tool` command line
- The values of `--default_override`, `--invocation_policy`, `--experimental_tool_command_line` and the `EXPLICIT_COMMAND_LINE` metadata key

**Credentials**

- **Headers:** Zelith hides the entire value, including the header name, for `--bes_header`, `--remote_header`, `--remote_cache_header`, `--remote_exec_header` and `--remote_downloader_header`.
- **Registry logins:** In `--remote_default_exec_properties`, Zelith matches `container-registry-username` and `container-registry-password` regardless of ASCII case and hides their values. It hides the entire legacy `--remote_default_platform_properties` message.
- **JVM passwords:** In `--host_jvm_args`, Zelith hides `-D` values for `http.proxyPassword`, `https.proxyPassword`, `javax.net.ssl.keyStorePassword` and `javax.net.ssl.trustStorePassword`.

**URLs**

- **Downloads:** `--registry` and `FetchId.url` in both the event ID and its parent's `children`. Masked fetch URLs include an attempt-specific tag so that distinct signed downloads can still be matched to their parent.
- **Remote services:** `--remote_cache`, `--remote_http_cache`, `--remote_rest_cache`, `--remote_executor`, `--remote_downloader`, `--experimental_remote_downloader`, `--experimental_remote_output_service`, `--remote_proxy`, `--remote_cache_proxy` and `--remote_bytestream_uri_prefix`.
- **BES:** `--bes_backend`, `--bes_proxy` and `--bes_results_url`.
- **Repository metadata:** `REPO_URL`, `GIT_URL`, `GIT_REPOSITORY_URL`, `CI_REPOSITORY_URL`, `CIRCLE_REPOSITORY_URL`, `BUILDKITE_REPO`, `GITHUB_REPOSITORY` and `TRAVIS_REPO_SLUG`.

Zelith also hides the login in Git's `user@host:path` form and hides the whole value for ambiguous addresses.

Zelith re-encodes the targeted events, dropping protobuf fields it does not know about in those events.
It preserves the original bytes of unrelated events.

</details>

### Where secrets can remain

**Other settings and arguments (Tier 2).**
Zelith does not look for secrets in `--define`, Starlark build settings such as `--//pkg:api_key=demo`, `--jvmopt`, `--test_arg` or arguments after `--` in `bazel run`.
Action command lines, other metadata, custom execution properties and artifact URIs can also contain secrets.

**Output and files (Tier 3).**
Zelith does not scan standard output, standard error, error messages, test logs or profiles.
Even Bazel can repeat settings in its output, for example with `--announce_rc`.

## Handling saved recordings

**Zelith does not automatically delete old recordings or redact them when you upgrade.**
Opening a recording, copying it or replaying a completed upload does not apply the new rules.
History, Compare and the Run dialog can still show the original values.

### Before sharing a recording

History shows only part of the data on disk.
Even if you see `<REDACTED>` in History, check the actual text or files you plan to share.
**Prefer a short, reviewed excerpt to an entire recording.**

Zelith stores recordings in its app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

If you need to share files from an invocation, check **every attempt** under `invocations/<invocation_id>/attempt/<number>/`, including incomplete attempts.

- `bep.binpb.zst` can contain usernames (`BuildStarted.user`), machine names (`BuildStarted.host`), local paths, artifact URLs (`File.uri`), arguments and output (`Progress.stdout` and `Progress.stderr`).
- `profile.json.gz` and `test_logs/`, when present, are separate copies of Bazel artifacts. Zelith does not redact their contents.

Do not share the entire app data directory. Files alongside `invocations/` can reveal information about other workspaces:

- `zelith.db` stores workspace paths, target patterns and query expressions. Git `origin` URLs saved during workspace registration can include SSH usernames and private repository names, even when Zelith hides the login in BEP metadata.
- SQLite can store recent changes in `zelith.db-wal` before writing them to `zelith.db`. It uses `zelith.db-shm` as an index for the write-ahead log.
- `workspace.json` contains the last workspace path and the target patterns selected for discovery.

### If you shared a credential

Revoke or rotate the credential. Deleting the local recording does not remove shared copies or backups.

### Re-run and Compare

**Re-run** fills the Run dialog with the explicit command options Bazel reported in `explicitCmdLine`, except `--invocation_id`.
It does not restore startup options. Arguments after `--` in `bazel run` can appear elsewhere in the recording without appearing in `explicitCmdLine`.

**Before running, replace each `<REDACTED>` marker or remove the corresponding option.**
Zelith passes any markers you leave in the field to Bazel as literal text.
For example, `--test_env=TOKEN=<REDACTED>` sets `TOKEN` to the string `<REDACTED>`, not the original token.

In tests with Bazel 8.7.0 and 9.3.1, `--remote_cache=https://<REDACTED>@cache.example` caused Bazel to crash (exit code 37).
Both versions rejected `--remote_header=<REDACTED>` (exit code 2) because the header must be a `name=value` pair.

**Compare** reports a change when visible parts differ, such as a variable name or a cache host.
If the visible parts match but a value is hidden, the result is unknown, not equal.
Compare labels rows with redacted values and leaves those values unhighlighted even when another option changes.
Compare cannot distinguish a literal `<REDACTED>` from a hidden value.
