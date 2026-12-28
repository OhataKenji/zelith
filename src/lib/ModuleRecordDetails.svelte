<script lang="ts">
  import { onMount } from "svelte";
  import { plainKey } from "./focus";
  import type { ExtensionUsage, ModuleRepo } from "./types";

  let { item, onclose }: { item: ExtensionUsage | ModuleRepo; onclose: () => void } = $props();
  let pane: HTMLElement;

  const usage = $derived("key" in item ? item : undefined);
  const repo = $derived("key" in item ? undefined : item);
  const title = $derived(usage?.key ?? repo?.apparentName ?? repo?.canonicalName);

  onMount(() => pane.focus());

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && plainKey(event)) {
      event.preventDefault();
      onclose();
    }
  }
</script>

<aside
  class="stack inspector"
  aria-label={usage ? "Extension details" : "Repository details"}
  data-focus-region="content"
  tabindex="-1"
  bind:this={pane}
  onkeydowncapture={onKeydown}
>
  <header class="split view-head">
    <div>
      <h2 class={["view-title mono", { "extension-title": usage !== undefined }]}>{title}</h2>
      <span class="dim">{usage ? "Module extension" : "Repository"}</span>
    </div>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label={usage ? "Close extension details" : "Close repository details"}
      onclick={onclose}>✕</button
    >
  </header>
  {#if usage}
    <dl class="properties">
      {#if usage.unexpanded !== undefined}
        <dt>unexpanded</dt><dd class="mono">{usage.unexpanded}</dd>
      {/if}
      {#if usage.used_repos?.length}
        <dt>used_repos</dt>
        <dd>
          <ul class="list mono breakable">
            {#each usage.used_repos as name}<li>{name}</li>{/each}
          </ul>
        </dd>
      {/if}
      {#if usage.unused_repos?.length}
        <dt>unused_repos</dt>
        <dd>
          <ul class="list mono breakable">
            {#each usage.unused_repos as name}<li>{name}</li>{/each}
          </ul>
        </dd>
      {/if}
    </dl>
  {:else if repo}
    <dl class="properties">
      {#if repo.originalName}
        <dt>Original name</dt><dd class="mono">{repo.originalName}</dd>
      {/if}
      <dt>Apparent name</dt><dd class="mono">{repo.apparentName ?? "—"}</dd>
      <dt>Repository rule</dt><dd class="mono">{repo.repoRuleName}</dd>
      <dt>Canonical name</dt><dd class="mono">{repo.canonicalName}</dd>
      {#if repo.repoRuleBzlLabel}
        <dt>.bzl file</dt><dd class="mono">{repo.repoRuleBzlLabel}</dd>
      {/if}
    </dl>
  {/if}
</aside>

<style>
  .extension-title {
    font-size: 15px;
  }
  .properties dt {
    padding-block: 12px 4px;
    border-bottom: none;
  }
  .properties dd {
    padding-bottom: 12px;
    font-size: 13px;
  }
</style>
