<script lang="ts">
  import { CaretRight } from "phosphor-svelte";
  import ProtoFields from "./ProtoFields.svelte";
  import type { RuleInfo } from "./types";

  let { info }: { info: RuleInfo | null } = $props();
</script>

{#if info}
  {const { attribute, ...rule } = $derived(info)}
  <div class="rule-info mono text-sm breakable">
    <div class="card"><ProtoFields fields={rule} /></div>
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
              <ProtoFields {fields} />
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
