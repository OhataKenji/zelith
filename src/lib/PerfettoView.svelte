<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { COMMANDS } from "./commands";
  import type { AnalyticsFilter } from "./analytics";
  import Notice from "./Notice.svelte";

  let {
    workspace,
    scope,
    id,
  }: {
    workspace: string;
    scope: AnalyticsFilter["scope"];
    id: string;
  } = $props();

  // The parent keys this component by workspace+id; `attempt` only bumps on
  // manual retry, so prepare runs once per mount or retry.
  let attempt = $state(0);
  const viewer = $derived.by(() => {
    void attempt;
    return invoke<string>(COMMANDS.prepareInvocationTiming, { workspace, scope, id });
  });
</script>

<div class="pane">
  {#await viewer}
    <p class="panel-empty" role="status">Loading timing viewer…</p>
  {:then url}
    <iframe src={url} sandbox="allow-scripts allow-same-origin" title="Invocation timing"></iframe>
  {:catch error}
    <div class="perfetto-notice">
      <Notice tone="error" onaction={() => attempt++}>{String(error)}</Notice>
    </div>
  {/await}
</div>

<style>
  iframe {
    flex: 1;
    width: 100%;
    border: 0;
    min-height: 0;
  }
</style>
