<script lang="ts">
  import { ArrowClockwise, CaretDown, CaretRight } from "phosphor-svelte";
  import { tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import ModuleRepos, { type ModuleRecordSelection } from "./ModuleRepos.svelte";
  import ModuleRecordDetails from "./ModuleRecordDetails.svelte";
  import { moduleRows, type Modules, type ModulesState } from "./modules";
  import type { ModulesSnapshot } from "./types";

  let {
    view,
    missingKey,
    bazelAvailable,
    onload,
    onexplain,
    onselect,
    onrepos,
  }: {
    view: ModulesState;
    missingKey: string | null;
    bazelAvailable: boolean;
    onload: () => void;
    onexplain: Modules["explain"];
    onselect: (key: string | null) => void;
    onrepos: () => void;
  } = $props();

  let list: HTMLElement;
  const graphToggles = new SvelteSet<string>();
  let explanation = $state.raw<{
    key: string;
    request: Promise<ModulesSnapshot>;
    toggled: SvelteSet<string>;
  } | null>(null);
  const toggled = $derived(explanation?.toggled ?? graphToggles);
  let query = $state("");
  const snapshot = $derived(view.snapshot);
  const selected = $derived(view.selected);
  const root = $derived(snapshot?.root);
  const disabled = $derived(!bazelAvailable || view.busy !== null);
  const canExplain = $derived(!disabled && selected && selected !== root);

  function explain(key: string) {
    const request = onexplain(key);
    if (!request) return;
    explanation = { key, request, toggled: new SvelteSet() };
    // On narrow windows the inspector covers the tree.
    if (!list.clientWidth) onselect(null);
    list.scrollTop = 0;
  }

  function toggle(path: string) {
    if (!toggled.delete(path)) toggled.add(path);
  }
</script>

<main bind:this={list} class="content" data-focus-region="list" tabindex="-1" aria-label="Modules">
  <div class="page-center">
    <header class="view-head">
      <div class="row">
        <h1 class="view-title">Modules</h1>
        {#if snapshot && !explanation}
          <button
            type="button"
            class="button button-ghost icon-button"
            aria-label="Refresh modules"
            title="Refresh modules"
            aria-busy={view.busy === "load"}
            {disabled}
            onclick={onload}
          >
            <ArrowClockwise size={14} aria-hidden="true" />
          </button>
        {/if}
        {#if snapshot}
          <div class="sub-switch push" role="group" aria-label="Module tree">
            <button type="button" aria-pressed={!explanation} onclick={() => explanation = null}>Graph</button>
            <button
              type="button"
              aria-pressed={!!explanation}
              disabled={!explanation && !canExplain}
              onclick={() => !explanation && selected && explain(selected.key)}
            >Explain</button>
          </div>
        {/if}
      </div>
    </header>
    {#if !bazelAvailable}
      <Notice tone="neutral">Bazel is unavailable. Install Bazel or Bazelisk to load modules.</Notice>
    {/if}
    {#if !explanation && view.loadError !== null}
      <Notice tone={snapshot ? "warning" : "error"} onaction={disabled ? undefined : onload}>
        {snapshot ? "Refresh failed. Showing the previous module graph." : "Could not load the module graph."}
        <NoticeDetails text={view.loadError} />
      </Notice>
    {/if}
    {#if missingKey}
      <Notice tone="error">Not Found — {missingKey}</Notice>
    {/if}
    {#snippet tree(graph: ModulesSnapshot)}
      {const rows = $derived(moduleRows(graph, explanation ? "" : query, toggled, !!explanation))}
      {#if graph.warning}
        <Notice tone="warning">
          Bazel returned a partial module graph. Some module extensions failed.
          <NoticeDetails
            text={graph.warning}
            summary="Show Bazel output"
            preClass="code-block code-box"
          />
        </Notice>
      {/if}
      <div class="scroll-x">
        <table class="lens-table" aria-label={explanation ? "Module explanation" : "Module graph"}>
          <thead><tr><th>Module</th></tr></thead>
          <tbody>
            {#each rows as { module, path, level, open, indirect } (path)}
              {const active = $derived(module.key === selected?.key)}
              <tr
                class={{ selectable: true, selected: active }}
                onclick={(event) => {
                  if (!(event.target as Element).closest("button, details")) onselect(module.key);
                }}
              >
                <td class="branch" style:--level={level}>
                  <div class="row dense mono">
                    {#if module.dependencies.length || module.indirectDependencies?.length}
                      <button
                        type="button"
                        class="button button-ghost caret"
                        aria-expanded={open}
                        aria-label="{open ? 'Collapse' : 'Expand'} {module.key}"
                        onclick={() => toggle(path)}
                      >
                        {#if open}<CaretDown size={12} />{:else}<CaretRight size={12} />{/if}
                      </button>
                    {:else}
                      <span class="caret"></span>
                    {/if}
                    <button
                      type="button"
                      class="table-link mono"
                      data-list-row
                      aria-pressed={active}
                      onkeydown={rowKeydown}
                      onclick={() => onselect(module.key)}
                    >{module.key}</button>
                    {#if indirect}<span class="dim">Indirect</span>{/if}
                  </div>
                  {#if explanation && module.originalVersion !== undefined}
                    <details class="resolution breakable">
                      <summary>Requested <code>{module.originalVersion}</code></summary>
                      {#if module.resolutionReason !== undefined}
                        <div><span class="dim">resolutionReason</span> <code>{module.resolutionReason}</code></div>
                      {/if}
                      {#if module.resolvedRequestedBy?.length}
                        <div><span class="dim">resolvedRequestedBy</span> <code>{module.resolvedRequestedBy.join(", ")}</code></div>
                      {/if}
                    </details>
                  {/if}
                </td>
              </tr>
            {:else}
              <tr><td class="dim">No modules to display.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/snippet}
    {#if !snapshot}
      {#if view.loadError === null}
        <p>
          Run <code>bazel mod graph</code> to load dependencies.
          With a cold cache, Bazel may take a few minutes to resolve dependencies.
        </p>
        <button type="button" class="button button-primary" {disabled} onclick={onload}>
          {view.busy === "load" ? "Loading modules…" : "Load modules"}
        </button>
      {/if}
    {:else if explanation}
      {const key = $derived(explanation.key)}
      <h2 class="section-head mono breakable">bazel mod explain {key} --verbose</h2>
      {#await explanation.request}
        <p class="dim" role="status">Loading explanation…</p>
      {:then graph}
        {@render tree(graph)}
      {:catch error}
        <Notice tone="error" onaction={disabled ? undefined : () => explain(key)}>
          Could not explain {key}.
          <NoticeDetails text={String(error)} />
        </Notice>
      {/await}
    {:else}
      <input
        class="input full module-search"
        type="search"
        aria-label="Search modules"
        placeholder="Search modules…"
        bind:value={query}
      />
      {@render tree(snapshot)}
    {/if}
  </div>
</main>

{#if selected}
  {#key selected}
    {let recordSelection = $state.raw<ModuleRecordSelection | null>(null)}
    {const isRoot = $derived(selected === root)}
    {const closeRecord = async () => {
      const trigger = recordSelection?.trigger;
      recordSelection = null;
      await tick();
      trigger?.focus();
    }}
    <aside data-focus-region="content" tabindex="-1" class="stack inspector" aria-label="Module details">
      <header class="split view-head">
        <div class="grow">
          <h2 class="view-title mono">{selected.key}</h2>
          {#if isRoot}<span class="dim">Root module</span>{/if}
        </div>
        {#if !isRoot && selected.key !== explanation?.key}
          <button type="button" class="button" {disabled} onclick={() => explain(selected.key)}>Explain</button>
        {/if}
        <button
          type="button"
          class="button button-ghost icon-button"
          aria-label="Close module details"
          onclick={() => onselect(null)}>✕</button
        >
      </header>
      <section class="section">
        <h3 class="section-head">Dependencies</h3>
        <ul class="list mono">
          {#each selected.dependencies as child}
            <li>
              <button type="button" class="table-link mono" onclick={() => onselect(child.key)}
                >{child.key}</button
              >
            </li>
          {:else}
            <li class="dim">None</li>
          {/each}
        </ul>
        {#if selected.cycles?.length}
          <h4 class="mono">cycles</h4>
          <ul class="list mono">
            {#each selected.cycles as child}<li>{child.key}</li>{/each}
          </ul>
        {/if}
      </section>
      <ModuleRepos {view} {disabled} {onrepos} bind:selection={recordSelection} />
    </aside>
    {#if recordSelection}
      {#key recordSelection}
        <ModuleRecordDetails item={recordSelection.item} onclose={closeRecord} />
      {/key}
    {/if}
  {/key}
{/if}

<style>
  .resolution {
    margin-left: 28px;
    font-size: 12px;
  }
  .branch {
    position: relative;
    padding-left: calc(12px + var(--level) * 24px);
  }
  .branch::before {
    content: "";
    position: absolute;
    inset: 0 auto 0 24px;
    width: calc(var(--level) * 24px);
    background: repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px 24px);
    pointer-events: none;
  }
  .caret {
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--muted-foreground);
  }
  .caret[aria-expanded="true"] {
    color: var(--primary);
  }
  .module-search {
    margin-bottom: 12px;
  }
</style>
