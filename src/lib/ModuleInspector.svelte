<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ModuleNode } from "./types";
  import type { ModulesState } from "./modules";
  import { tabKeydown } from "./tabs";
  import ModuleExtensions from "./ModuleExtensions.svelte";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";

  let {
    selected, root, rootLabel, view, disabled, onselect, onexplain, onrepos, bazelWarning,
  }: {
    selected: ModuleNode;
    root: ModuleNode;
    rootLabel: string | undefined;
    view: ModulesState;
    disabled: boolean;
    onselect: (key: string | null) => void;
    onexplain: () => void;
    onrepos: () => void;
    bazelWarning: Snippet<["explanation", string]>;
  } = $props();
  const isRoot = $derived(selected.key === root.key);
  let tab = $state("Dependencies");
</script>

{#snippet relations(title: string, keys: string[])}
  <section class="section">
    <h3>{title}</h3>
    <ul class="list mono">
      {#each keys as key (key)}
        <li>
          <button type="button" class="table-link" onclick={() => onselect(key)}
            >{key === root.key ? rootLabel : key}</button
          >
        </li>
      {:else}
        <li class="dim">None</li>
      {/each}
    </ul>
  </section>
{/snippet}

<aside data-focus-region="content" tabindex="-1" class="stack inspector" aria-label="Module details">
  <header class="row view-head">
    <div>
      <h2 class="view-title mono">{isRoot ? rootLabel : selected.key}</h2>
      <span class="dim">{isRoot ? "Root module" : selected.direct ? "Direct dependency" : "Transitive dependency"}</span>
    </div>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label="Close"
      onclick={() => onselect(null)}>✕</button
    >
  </header>
  <div class="tabs section" role="tablist" aria-label="Module views">
    {#each ["Dependencies", "Extensions"] as name}
      <button
        type="button"
        role="tab"
        id="module-tab-{name}"
        aria-selected={tab === name}
        tabindex={tab === name ? 0 : -1}
        aria-controls={tab === name ? "module-panel" : undefined}
        onclick={() => (tab = name)}
        onkeydown={tabKeydown}>{name}</button
      >
    {/each}
  </div>
  <div id="module-panel" role="tabpanel" aria-labelledby="module-tab-{tab}">
    {#if tab === "Extensions"}
      <ModuleExtensions usages={selected.extensionUsages ?? []} {view} {disabled} {onrepos} />
    {:else}
      {#if !isRoot || selected.requiredBy.length}
        {@render relations("Required by", selected.requiredBy)}
      {/if}
      {@render relations("Dependencies", selected.dependencies)}
      {#if !isRoot}
        <section class="section">
          <div class="row section-head">
            <h3>Explain (MVS)</h3>
            <button type="button" class="button" {disabled} onclick={onexplain}>
              {view.busy === "explain" ? "Explanation in progress…" : "Explain"}
            </button>
          </div>
          {#if view.explanation && "error" in view.explanation}
            <Notice tone="error" onaction={disabled ? undefined : onexplain}>
              Could not explain the selected module.
              <NoticeDetails text={view.explanation.error} />
            </Notice>
          {:else if view.explanation !== null}
            {#if view.explanation.warning}
              {@render bazelWarning("explanation", view.explanation.warning)}
            {/if}
            <pre class="code-block code-box">{view.explanation.text}</pre>
          {/if}
        </section>
      {/if}
    {/if}
  </div>
</aside>
