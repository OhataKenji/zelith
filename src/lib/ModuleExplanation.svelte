<script lang="ts">
  import type { ModulesState } from "./modules";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import type { ModuleNode } from "./types";

  let { view, disabled, onexplain }: {
    view: ModulesState;
    disabled: boolean;
    onexplain: () => void;
  } = $props();

  const explanation = $derived(view.explanation);
</script>

{#snippet path(node: ModuleNode, indirect = false)}
  <li>
    <code class={{ target: node.key === view.selected?.key }}>{node.key}</code>
    {#if indirect}<span class="caption">Indirect</span>{/if}
    {#if node.originalVersion !== undefined}
      <details class="text-xs">
        <summary>Requested <code>{node.originalVersion}</code></summary>
        {#if node.resolutionReason !== undefined}
          <div><span class="dim">resolutionReason</span> <code>{node.resolutionReason}</code></div>
        {/if}
        {#if node.resolvedRequestedBy?.length}
          <div><span class="dim">resolvedRequestedBy</span> <code>{node.resolvedRequestedBy.join(", ")}</code></div>
        {/if}
      </details>
    {/if}
    {#if node.dependencies.length || node.indirectDependencies?.length}
      <ul>
        {#each node.dependencies as child}{@render path(child)}{/each}
        {#each node.indirectDependencies ?? [] as child}{@render path(child, true)}{/each}
      </ul>
    {/if}
  </li>
{/snippet}

<section class="section">
  <h3 class="section-head">Explain</h3>
  {#if explanation && "error" in explanation}
    <Notice tone="warning" onaction={disabled ? undefined : onexplain}>
      <code>bazel mod explain</code> failed.
      <NoticeDetails text={explanation.error} />
    </Notice>
  {:else if view.busy === "explanation"}
    <p class="dim" role="status">Running <code>bazel mod explain</code>…</p>
  {:else if explanation}
    {#if explanation.warning}
      <Notice tone="warning">
        Bazel returned a partial explanation. Some module extensions failed.
        <NoticeDetails text={explanation.warning} summary="Show Bazel output" />
      </Notice>
    {/if}
    <ul class="breakable text-sm">{@render path(explanation.root)}</ul>
  {/if}
</section>

<style>
  li > ul {
    border-left: var(--control-border);
    margin-left: 4px;
    padding-left: 12px;
  }
  li + li {
    margin-top: 4px;
  }
  .target {
    color: var(--primary);
    font-weight: 600;
  }
</style>
