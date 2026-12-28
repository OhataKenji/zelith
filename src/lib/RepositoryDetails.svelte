<script lang="ts">
  import { onMount } from "svelte";
  import { plainKey } from "./focus";
  import type { ModuleRepo } from "./types";

  let { repo, onclose }: { repo: ModuleRepo; onclose: () => void } = $props();
  let pane: HTMLElement;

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
  aria-label="Repository details"
  data-focus-region="content"
  tabindex="-1"
  bind:this={pane}
  onkeydowncapture={onKeydown}
>
  <header class="split view-head">
    <div>
      <h2 class="view-title mono">{repo.originalName}</h2>
      <span class="dim">Repository</span>
    </div>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label="Close repository details"
      onclick={onclose}>✕</button
    >
  </header>
  <dl class="properties">
    <dt>Apparent name</dt><dd class="mono">{repo.apparentName ?? "—"}</dd>
    <dt>Repository rule</dt><dd class="mono">{repo.repoRuleName}</dd>
    <dt>Canonical name</dt><dd class="mono">{repo.canonicalName}</dd>
    {#if repo.repoRuleBzlLabel}
      <dt>.bzl file</dt><dd class="mono">{repo.repoRuleBzlLabel}</dd>
    {/if}
  </dl>
</aside>

<style>
  .properties dt {
    padding-block: 12px 4px;
    border-bottom: none;
  }
  .properties dd {
    padding-bottom: 12px;
    font-size: 13px;
  }
</style>
