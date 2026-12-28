<script lang="ts">
  import type { RuleInfo } from "./types";

  let { info }: { info: RuleInfo | null } = $props();
</script>

{#snippet value(item: unknown)}
  {#if Array.isArray(item)}
    <ol start="0">
      {#each item as entry}
        <li>{@render value(entry)}</li>
      {/each}
    </ol>
  {:else if item !== null && typeof item === "object"}
    <dl>
      {#each Object.entries(item) as [key, field]}
        <dt>{key}</dt>
        <dd>{@render value(field)}</dd>
      {/each}
    </dl>
  {:else}
    <span>{String(item)}</span>
  {/if}
{/snippet}

{#if info}
  {const { attribute, ...rule } = $derived(info)}
  <div class="rule-info mono text-sm breakable">
    <div class="card">{@render value(rule)}</div>
    {#if attribute}
      <h2 class="caption target-section-head">attribute</h2>
      <div class="card">{@render value(attribute)}</div>
    {/if}
  </div>
{:else}
  <p class="dim">Bazel did not return rule class information.</p>
{/if}
