<script lang="ts">
  import { CaretRight } from "phosphor-svelte";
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
        {const group = $derived(typeof (Array.isArray(field) ? field[0] : field) === "object")}
        <div class={{ "rule-group": group }} data-field={key}>
          <dt>{key}</dt>
          <dd>{@render value(field)}</dd>
        </div>
      {/each}
    </dl>
  {:else}
    <span class={{ "rule-literal": typeof item !== "string" }}>{String(item)}</span>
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
          <span></span><span>name</span><span>type</span>
        </div>
        {#each attribute as attr, index (attr)}
          {const { name, type, ...fields } = $derived(attr)}
          {#snippet row(expandable: boolean)}
            <span class="row dim">
              {#if expandable}<CaretRight size={12} weight="bold" />{/if}
              [{index}]
            </span>
            <strong><span class="sr-only">name </span>{name}</strong>
            {#if type !== undefined}
              <span class="rule-type"><span class="sr-only">type </span>{type}</span>
            {/if}
          {/snippet}
          {#if Object.keys(fields).length}
            <details>
              <summary class="rule-columns custom-summary">{@render row(true)}</summary>
              {@render value(fields)}
            </details>
          {:else}
            <div class="rule-columns">{@render row(false)}</div>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{:else}
  <p class="dim">Bazel did not return rule class information.</p>
{/if}
