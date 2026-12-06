<script lang="ts">
  import { formatDoc } from "./doc";

  let { text, attribute = false }: { text: string; attribute?: boolean } = $props();
  const doc = $derived(formatDoc(text, attribute));
  const expandable = $derived(doc.full !== doc.summary);
</script>

{#if doc.full}
  <div class="doc-string">
    <div class="doc-text" class:dim={attribute}>{doc.summary}</div>
    {#if expandable}
      <details>
        <summary class="button button-ghost doc-toggle"
          ><span class="when-closed">{attribute ? "more" : "Show full rule docs"}</span
          ><span class="when-open">{attribute ? "less" : "Show less"}</span></summary
        >
        <div class="doc-text" class:dim={attribute}>{doc.full.slice(doc.summary.length)}</div>
      </details>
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

  .when-open,
  details[open] .when-closed {
    display: none;
  }

  details[open] .when-open {
    display: inline;
  }

  .doc-toggle {
    padding: 0;
    font-size: inherit;
    cursor: pointer;
  }
</style>
