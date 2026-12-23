# What Zelith records in invocation history

Zelith redacts specific fields when it saves [Bazel Build Event Protocol (BEP)](https://bazel.build/remote/bep) events.
It does not search for the same value elsewhere. **If a test prints a secret, the log can still contain it.**

| Source             | Bazel reports                  | Zelith saves                  |
| ------------------ | ------------------------------ | ----------------------------- |
| Environment option | `--test_env=TOKEN=demo`        | `--test_env=TOKEN=<REDACTED>` |
| Request header     | `--remote_header=X-Token=demo` | `--remote_header=<REDACTED>`  |
| Test argument      | `--test_arg=TOKEN=demo`        | `--test_arg=TOKEN=demo`       |
| Test output        | `TOKEN=demo`                   | `TOKEN=demo`                  |

**Upgrading does not rewrite old recordings.** Opening, replaying a completed upload, or copying a recording does not add any protection.
History, Compare and the Run dialog can still show original values from older recordings.

## Before sharing a recording

History shows only part of the data. Do not assume that a file is safe to share because you see `<REDACTED>` in the UI.
Prefer a short, reviewed excerpt to an entire invocation directory.

Zelith stores `zelith.db` and `invocations/` in its app data directory:

- macOS: `~/Library/Application Support/io.github.ohatakenji.zelith/`
- Linux: `$XDG_DATA_HOME/io.github.ohatakenji.zelith/` (normally `~/.local/share/io.github.ohatakenji.zelith/`)

Check **every attempt** under `invocations/<invocation_id>/attempt/<number>/`, including earlier, incomplete attempts.

- `bep.binpb.zst` can contain usernames (`BuildStarted.user`), machine names (`BuildStarted.host`), local paths, artifact URLs (`File.uri`), arguments and output.
- `profile.json.gz` and `test_logs/`, when present, are separate copies of Bazel artifacts. Zelith does not redact their contents.
- `zelith.db` can contain workspace paths, target patterns, query expressions and other invocation details. It covers more than one invocation.

If you shared a credential, revoke or rotate it. Removing the local recording does not remove copies or backups.

## What changes on receipt

Zelith applies the following rules **before** extracting history fields for SQLite and writing BEP events to disk, even if the upload stops partway through.
It re-encodes the targeted events, dropping protobuf fields it does not know about in those events. It preserves the original bytes of unrelated events.
This does not change what Bazel executes, what Bazel writes to its own files, or what other services receive.

Zelith's local Build Event Service (BES) listens on loopback without authenticating senders. Use trusted workspaces and keep the listener local.
These rules cover ordinary Bazel reports, not arbitrary data from a malicious sender.

### Tier 0: Environment values and raw command lines

Bazel can report environment variables that you never typed. Zelith masks assigned values in these fields, including values you set explicitly:

- `--client_env`, `--action_env`, `--host_action_env`, `--repo_env`, `--test_env` and `--run_env`
- `ExecRequestConstructed.environment_variable`, including non-text values

Names remain visible. `--test_env=NAME` inherits a value from the client environment.
Bazel 9.3.1 accepts `--test_env==NAME` to unset a variable; Bazel 8.7.0 rejects that syntax. Neither form contains an assigned value to hide.
Zelith masks empty assignments (`--test_env=NAME=`) and malformed unsets (`--test_env==NAME=value`), including assignments in `environment_variable_to_clear`.

Zelith replaces these raw copies with `<REDACTED>`:

- `BuildStarted.options_description`, `UnstructuredCommandLine.args` and the contents of the wrapper's `tool` command line
- The values of `--default_override`, `--invocation_policy`, `--experimental_tool_command_line` and the `EXPLICIT_COMMAND_LINE` metadata key

### Tier 1: Known credentials and URLs

- **Headers:** Zelith hides the entire value, including the header name, for `--bes_header`, `--remote_header`, `--remote_cache_header`, `--remote_exec_header` and `--remote_downloader_header`.
- **Registry logins:** In `--remote_default_exec_properties`, Zelith matches `container-registry-username` and `container-registry-password` regardless of ASCII case and hides their values. It hides the entire legacy `--remote_default_platform_properties` message.
- **JVM passwords:** In `--host_jvm_args`, Zelith hides `-D` values for `http.proxyPassword`, `https.proxyPassword`, `javax.net.ssl.keyStorePassword` and `javax.net.ssl.trustStorePassword`.

For the URLs listed here, Zelith hides user information, query strings and fragments.
For example, `https://user@cache.example/project?key=demo` becomes `https://<REDACTED>@cache.example/project?<REDACTED>`.
It keeps hosts, ports and paths when it can identify them, hides the login in Git's `user@host:path` form, and hides the whole value for ambiguous addresses.
**Secrets embedded in paths are not protected.**

- **Downloads:** `--registry` and `FetchId.url` in both the event ID and its parent's `children`. Masked fetch URLs include an attempt-specific tag so that distinct signed downloads can still be matched to their parent.
- **Remote services:** `--remote_cache`, `--remote_http_cache`, `--remote_rest_cache`, `--remote_executor`, `--remote_downloader`, `--experimental_remote_downloader`, `--experimental_remote_output_service`, `--remote_proxy`, `--remote_cache_proxy` and `--remote_bytestream_uri_prefix`.
- **BES:** `--bes_backend`, `--bes_proxy` and `--bes_results_url`.
- **Repository metadata:** `REPO_URL`, `GIT_URL`, `GIT_REPOSITORY_URL`, `CI_REPOSITORY_URL`, `CIRCLE_REPOSITORY_URL`, `BUILDKITE_REPO`, `GITHUB_REPOSITORY` and `TRAVIS_REPO_SLUG`.

Both tiers cover the explicit and effective startup and command options in `OptionsParsed`, flag policy values, and the `option_value` and `combined_form` copies in structured command lines.
Metadata keys match regardless of ASCII case, with or without a `STABLE_` or `VOLATILE_` prefix, in `--build_metadata`, `BuildMetadata` and `WorkspaceStatus`.

## What stays visible

- **Tier 2: Other settings and arguments.** Zelith does not infer secrets in `--define`, `--test_arg`, arguments passed to a program by `bazel run`, action command lines, other metadata, custom execution properties or artifact URIs.
- **Tier 3: Output.** Zelith does not scan `Progress.stdout`, `Progress.stderr`, errors, files, test logs or profiles. Even Bazel itself can repeat settings in output, for example with `--announce_rc`.

## Re-run and Compare

Re-run fills the editable field with the explicit command options Bazel reported in `explicitCmdLine`, except `--invocation_id`. It does not restore startup options.
Zelith passes the text you leave in the field to Bazel, including any `<REDACTED>` markers.
For example, if you leave `--test_env=TOKEN=<REDACTED>` unchanged, Bazel receives the literal string `<REDACTED>` as the value of `TOKEN`.

**Replace redacted URLs and headers or remove those options before running.**
Bazel 8.7.0 and 9.3.1 crash on `--remote_cache=https://<REDACTED>@cache.example` (exit code 37).
Both reject `--remote_header=<REDACTED>` (exit code 2) because the header must be a `name=value` pair.

Arguments after `--` in `bazel run` go to the program. They can appear elsewhere in the recording even when Bazel does not list them among the options used for Re-run.

Compare reports a change when visible parts differ, such as a variable name or a cache host.
If the visible parts match but a value is hidden, the result is unknown, not equal.
Compare labels rows with redacted values and leaves those values unhighlighted even when another option changes.
Compare cannot distinguish a literal `<REDACTED>` from a hidden value.
