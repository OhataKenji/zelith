<script lang="ts">
  import { CaretDown, CaretRight } from "phosphor-svelte";
  import type { Snippet } from "svelte";
  import type { ComparisonRow as Row } from "../invocation-diff";
  import ComparisonRow from "./ComparisonRow.svelte";

  let { label, hint, rows = [], children }: {
    label: string;
    hint?: string;
    rows?: Row[];
    children?: Snippet;
  } = $props();

  let open = $state(false);
</script>

<tbody>
  <tr>
    <th scope="rowgroup" colspan="3">
      <button type="button" class="table-link row full" aria-expanded={open} onclick={() => open = !open}>
        {#if open}<CaretDown />{:else}<CaretRight />{/if}
        {label}
        {#if hint}<span class="caption">{hint}</span>{/if}
        {#if rows.some(row => row.status === "changed")}<span class="caption">Changed</span>{/if}
      </button>
    </th>
  </tr>
  {#if open}
    {#each rows as row (row.label)}
      <ComparisonRow {row} />
    {/each}
    {@render children?.()}
  {/if}
</tbody>
