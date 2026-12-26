<script lang="ts">
  import CopyButton from "./CopyButton.svelte";

  let { endpoint, executionLogPath }: { endpoint: string | null; executionLogPath?: string } = $props();

  const DEFAULT_ENDPOINT = "grpc://127.0.0.1:4718";
  const BAZELRC = `build --bes_backend=${DEFAULT_ENDPOINT}
build --experimental_build_event_upload_strategy=local
build --bes_timeout=5s
build --experimental_collect_system_network_usage`;
</script>

{#snippet copyBlock(text: string, label: string)}
  <div class="command-preview command">
    <pre class="code-block"><code>{text}</code></pre>
    <CopyButton {text} {label} />
  </div>
{/snippet}
<p class="caption flush scope-help">
  Add to your workspace's <code>.bazelrc</code> to record CLI invocations such as builds and tests:
</p>
{@render copyBlock(BAZELRC, "Copy .bazelrc settings")}
{#if endpoint && endpoint !== DEFAULT_ENDPOINT}
  <p class="caption flush scope-help">
    Temporary port: pass this option on each Bazel command this session, not in <code>.bazelrc</code>.
  </p>
  {@render copyBlock(`--bes_backend=${endpoint}`, "Copy session option")}
{/if}
{#if endpoint && executionLogPath}
  <h3 class="section-head execution-log-heading">Execution logs (optional)</h3>
  <p class="caption flush scope-help">
    To keep each build's compact log, add these lines to your private <code>.bazelrc</code> for this
    workspace. All enabled workspaces share one output file. Run builds in sequence.
  </p>
  <p class="caption scope-help">
    <strong>Arguments and environment variables may contain credentials.</strong>
    Zelith saves them unmasked and unencrypted beside the build events. Workspaces with the same Git
    remote can access them. Check the files before sharing a recording.
  </p>
  {@render copyBlock(
    `build --experimental_build_event_upload_strategy=local
build --bes_upload_mode=wait_for_upload_complete
build ${JSON.stringify("--execution_log_compact_file=" + executionLogPath)}`,
    "Copy execution log settings",
  )}
  <details class="caption scope-help execution-log-cleanup">
    <summary>Stop recording and remove execution logs</summary>
    <p>
      Remove <code>--execution_log_compact_file</code> to stop recording. Existing logs remain.
      Quit Zelith and stop all builds. From the app data directory below, review and delete only
      files matching these patterns across all workspaces.
    </p>
    <pre class="code-block">{executionLogPath.split("/").slice(0, -2).join("/")}</pre>
    <pre class="code-block">invocations/*/attempt/*/execution_log.binpb.zst
invocations/*/attempt/*/execution_log.binpb.zst.tmp</pre>
    <p>The last Bazel output remains at <code>execution-logs/current.binpb.zst</code>. Delete it separately if needed.</p>
  </details>
{/if}
