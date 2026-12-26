<script lang="ts">
  import { isTauri } from "@tauri-apps/api/core";
  import { appDataDir } from "@tauri-apps/api/path";
  import CopyButton from "./CopyButton.svelte";

  let { endpoint, showExecutionLog = false }: { endpoint: string | null; showExecutionLog?: boolean } = $props();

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

{#if showExecutionLog && endpoint}
  <details class="caption command">
    <summary>Save compact execution logs (optional)</summary>
    <p class="scope-help">
      Add these lines to this workspace’s private <code>.bazelrc</code>.
      <strong>Arguments and environment variables are saved unmasked and unencrypted.</strong>
      They may include credentials. Workspaces with the same Git origin share history.
      Run builds sequentially to avoid saving another build’s log.
    </p>
    {#await isTauri() ? appDataDir() : "/demo/App Data" then dir}
      {@render copyBlock(
        `build --experimental_build_event_upload_strategy=local
build --bes_upload_mode=wait_for_upload_complete
build ${JSON.stringify("--execution_log_compact_file=" + dir + "/execution_log.binpb.zst")}`,
        "Copy execution log settings",
      )}
      <p class="scope-help">
        Remove <code>--execution_log_compact_file</code> to stop recording. To delete all copies,
        quit Zelith and stop all builds. Under <code>{dir}</code>, review and delete files matching
        <code>invocations/*/attempt/*/execution_log.binpb.zst</code> across all workspaces.
        Delete the Bazel output above separately.
      </p>
    {:catch}
      <p>Could not locate Zelith’s app data directory.</p>
    {/await}
  </details>
{/if}
