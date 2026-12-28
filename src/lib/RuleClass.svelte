<script lang="ts">
  import TargetDoc from "./TargetDoc.svelte";
  import type { RuleAttribute, RuleClassInfo } from "./types";

  let { info }: { info: RuleClassInfo | null } = $props();
</script>

{#snippet attributes(rows: RuleAttribute[])}
  <table class="lens-table rule-attributes breakable">
    <thead>
      <tr><th>Attribute</th><th>Type</th><th>Required</th><th>Default</th><th>Allowed values</th></tr>
    </thead>
    {#each rows as attr}
      <tbody>
        <tr>
          <td><strong class="mono">{attr.name}</strong></td>
          <td class="mono">{attr.type ?? "—"}</td>
          <td>{attr.mandatory ? "Yes" : "No"}</td>
          <td class="mono">{attr.defaultValue || "—"}</td>
          <td class="mono">{attr.values.join(", ") || "—"}</td>
        </tr>
        {#if attr.doc || attr.requiredProviders.length}
          <tr>
            <td colspan="5" class="dim">
              {#if attr.doc}<div class="target-doc"><TargetDoc text={attr.doc} /></div>{/if}
              {#if attr.requiredProviders.length}
                Requires <code>{attr.requiredProviders.map(group => group.join(" and ")).join(" or ")}</code>
              {/if}
            </td>
          </tr>
        {/if}
      </tbody>
    {/each}
  </table>
{/snippet}

{#if info}
  {const native = $derived(info.file === "<native>" ? [] : info.attributes.filter(attr => attr.nativelyDefined))}
  <div class="row wrap target-section-head configuration">
    {#if info.file}<span class="dim">Defined in</span> <code>{info.file}</code>{/if}
    {#if info.test}<span class="rule-class">Test</span>{/if}
    {#if info.executable}<span class="rule-class">Executable</span>{/if}
  </div>
  {#if info.doc}<div class="target-doc"><TargetDoc text={info.doc} /></div>{/if}
  {#if info.advertisedProviders.length}
    <div class="row wrap configuration target-section-head">
      <span class="dim">Advertised providers</span>
      {#each info.advertisedProviders as name}<code>{name}</code>{/each}
    </div>
  {/if}
  <h2 class="caption target-section-head">Attributes</h2>
  {@render attributes(native.length ? info.attributes.filter(attr => !attr.nativelyDefined) : info.attributes)}
  {#if native.length}
    <details class="target-section-head">
      <summary>Native attributes ({native.length})</summary>
      {@render attributes(native)}
    </details>
  {/if}
{:else}
  <p class="dim">Bazel did not return rule class information.</p>
{/if}
