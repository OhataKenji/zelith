<script lang="ts">
  import TargetDoc from "./TargetDoc.svelte";

  let { fields }: { fields: Record<string, unknown> } = $props();
</script>

{#snippet value(item: unknown)}
  {#if Array.isArray(item)}
    <ul>
      {#each item as entry}
        <li>{@render value(entry)}</li>
      {/each}
    </ul>
  {:else if item !== null && typeof item === "object"}
    <dl>
      {#each Object.entries(item) as [key, field]}
        {const group = $derived(typeof (Array.isArray(field) ? field[0] : field) === "object")}
        <div class={{ "rule-group": group }} data-field={key}>
          <dt>{key}</dt>
          {#if key === "docString" && typeof field === "string"}
            <dd class="target-doc"><TargetDoc text={field} /></dd>
          {:else}
            <dd>{@render value(field)}</dd>
          {/if}
        </div>
      {/each}
    </dl>
  {:else}
    <span>{String(item)}</span>
  {/if}
{/snippet}

{@render value(fields)}
