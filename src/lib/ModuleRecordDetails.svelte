<script lang="ts">
  import { onMount } from "svelte";
  import { plainKey } from "./focus";
  import type { ExtensionUsage, ModuleRepo } from "./types";

  let { item, onclose }: { item: ExtensionUsage | ModuleRepo; onclose: () => void } = $props();
  let pane: HTMLElement;

  const title = $derived("key" in item ? item.key : (item.apparentName ?? item.canonicalName));
  const isExtension = $derived("key" in item);
  const repoFields = ["used_repos", "unused_repos"] as const;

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
  aria-label={isExtension ? "Extension details" : "Repository details"}
  data-focus-region="content"
  tabindex="-1"
  bind:this={pane}
  onkeydowncapture={onKeydown}
>
  <header class="split view-head">
    <div>
      <h2 class={["view-title mono", { "extension-title": isExtension }]}>{title}</h2>
      <span class="dim">{isExtension ? "Module extension" : "Repository"}</span>
    </div>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label={isExtension ? "Close extension details" : "Close repository details"}
      onclick={onclose}
    >
      ✕
    </button>
  </header>
  <dl class="properties">
    {#if "key" in item}
      {#if item.unexpanded !== undefined}
        <dt>unexpanded</dt>
        <dd class="mono">{item.unexpanded}</dd>
      {/if}
      {#each repoFields as field}
        {#if item[field]?.length}
          <dt>{field}</dt>
          <dd>
            <ul class="list mono breakable">
              {#each item[field] as name}<li>{name}</li>{/each}
            </ul>
          </dd>
        {/if}
      {/each}
    {:else}
      {#if item.originalName}
        <dt>Original name</dt>
        <dd class="mono">{item.originalName}</dd>
      {/if}
      <dt>Apparent name</dt>
      <dd class="mono">{item.apparentName ?? "—"}</dd>
      <dt>Repository rule</dt>
      <dd class="mono">{item.repoRuleName}</dd>
      <dt>Canonical name</dt>
      <dd class="mono">{item.canonicalName}</dd>
      {#if item.repoRuleBzlLabel}
        <dt>.bzl file</dt>
        <dd class="mono">{item.repoRuleBzlLabel}</dd>
      {/if}
    {/if}
  </dl>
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
  }
</style>
