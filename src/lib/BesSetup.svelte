<script lang="ts">
  import CopyButton from "./CopyButton.svelte";
  import { COMPACT_EXECUTION_LOG, LOCAL_UPLOAD } from "./invocation/options";

  let { endpoint }: { endpoint: string | null } = $props();

  const DEFAULT_ENDPOINT = "grpc://127.0.0.1:4718";
  const BAZELRC = `build --bes_backend=${DEFAULT_ENDPOINT}
build ${LOCAL_UPLOAD}
build --bes_timeout=5s
build --experimental_collect_system_network_usage
build ${COMPACT_EXECUTION_LOG}`;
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
    Temporary port: pass this option on each Bazel command this session, not in
    <code>.bazelrc</code>.
  </p>
  {@render copyBlock(`--bes_backend=${endpoint}`, "Copy session option")}
{/if}
