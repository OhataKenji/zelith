<script lang="ts">
  import { formatDoc } from "./doc";

  let { text, attribute = false }: { text: string; attribute?: boolean } = $props();
  const doc = $derived(formatDoc(text, attribute));
  let expanded = $state(false);
  const expandable = $derived(doc.full !== doc.summary);
</script>

{#if doc.full}
  <div class="doc-string">
    <div class="doc-text" class:dim={attribute}>{expanded ? doc.full : doc.summary}</div>
    {#if expandable}
      <button
        type="button"
        class="button button-ghost doc-toggle"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        {#if attribute}{expanded ? "less" : "more"}{:else}{expanded ? "Show less" : "Show full rule docs"}{/if}
      </button>
    {/if}
  </div>
{/if}

<style>
  .doc-string {
    margin-top: 0.35rem;
  }

  .doc-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .doc-toggle {
    padding: 0;
    font-size: inherit;
  }
</style>
