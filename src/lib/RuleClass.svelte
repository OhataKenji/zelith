<script lang="ts">
  import { CaretRight } from "phosphor-svelte";
  import TargetDoc from "./TargetDoc.svelte";
  import type { RuleInfo } from "./types";

  let { info }: { info: RuleInfo | null } = $props();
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

{#if info}
  {const { attribute, ...rule } = $derived(info)}
  <div class="rule-info mono text-sm breakable">
    <div class="card">{@render value(rule)}</div>
    {#if attribute}
      <h2 class="target-section-head">attribute <span class="dim">({attribute.length})</span></h2>
      <div class="card rule-attributes">
        <div class="rule-columns dim" aria-hidden="true">
          <span>name</span><span>type</span>
        </div>
        {#each attribute as attr (attr)}
          {const { name, type, ...fields } = $derived(attr)}
          {#snippet row()}
            <span><span class="sr-only">name </span>{name}</span>
            {#if type !== undefined}
              <span><span class="sr-only">type </span>{type}</span>
            {/if}
          {/snippet}
          {#if Object.keys(fields).length}
            <details>
              <summary class="rule-columns custom-summary">
                <CaretRight size={12} />{@render row()}
              </summary>
              {@render value(fields)}
            </details>
          {:else}
            <div class="rule-columns">{@render row()}</div>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{:else}
  <p class="dim">Bazel did not return rule class information.</p>
{/if}
