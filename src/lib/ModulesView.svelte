<script lang="ts">
  import { ArrowClockwise, CaretDown, CaretRight } from "phosphor-svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import ModuleExtensions from "./ModuleExtensions.svelte";
  import { tabKeydown } from "./tabs";
  import { moduleRows, type ModulesState } from "./modules";

  let {
    view,
    missingKey,
    bazelAvailable,
    onload,
    onselect,
    onexplain,
    onrepos,
  }: {
    view: ModulesState;
    missingKey: string | null;
    bazelAvailable: boolean;
    onload: () => void;
    onselect: (key: string | null) => void;
    onexplain: () => void;
    onrepos: () => void;
  } = $props();

  const toggled = new SvelteSet<string>();
  let query = $state("");
  const snapshot = $derived(view.snapshot);
  const selected = $derived(view.selected);
  const root = $derived(snapshot?.root);
  const rows = $derived(snapshot ? moduleRows(snapshot, query, toggled) : []);
  const disabled = $derived(!bazelAvailable || view.busy !== null);

  function toggle(path: string) {
    if (!toggled.delete(path)) toggled.add(path);
  }
</script>

{#snippet bazelWarning(subject: "module graph" | "explanation", output: string)}
  <Notice tone="warning">
    Bazel returned a partial {subject}. Some module extensions failed.
    <NoticeDetails text={output} summary="Show Bazel output" preClass="code-block code-box" />
  </Notice>
{/snippet}

<main class="content" data-focus-region="list" tabindex="-1" aria-label="Modules">
  <div class="page-center">
    <header class="view-head">
      <div class="row">
        <h1 class="view-title">Modules</h1>
        {#if snapshot}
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
      </div>
    </header>
    {#if !bazelAvailable}
      <Notice tone="neutral">Bazel is unavailable. Install Bazel or Bazelisk to load modules.</Notice>
    {/if}
    {#if view.loadError !== null}
      <Notice tone={snapshot ? "warning" : "error"} onaction={disabled ? undefined : onload}>
        {snapshot ? "Refresh failed. Showing the previous module graph." : "Could not load the module graph."}
        <NoticeDetails text={view.loadError} />
      </Notice>
    {/if}
    {#if missingKey}
      <Notice tone="error">Not Found — {missingKey}</Notice>
    {/if}
    {#if snapshot?.warning}
      {@render bazelWarning("module graph", snapshot.warning)}
    {/if}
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
    {:else}
      <input
        class="input full module-search"
        type="search"
        aria-label="Search modules"
        placeholder="Search modules…"
        bind:value={query}
      />
      <div class="scroll-x">
        <table class="lens-table" aria-label="Module graph">
          <thead><tr><th>Module</th></tr></thead>
          <tbody>
            {#each rows as { module, label, path, level, open, unexpanded } (path)}
              {const expandable = $derived(open !== undefined)}
              <tr
                class={{ selectable: expandable || !!module, selected: module === selected }}
                onclick={(event) => {
                  if ((event.target as Element).closest("button")) return;
                  if (expandable) toggle(path);
                  else if (module) onselect(module.key);
                }}
              >
                <td>
                  <div class="row dense branch mono" style:--level={level}>
                    {#if expandable}
                      <button
                        type="button"
                        class="button button-ghost caret"
                        aria-expanded={open}
                        aria-label="{open ? 'Collapse' : 'Expand'} {label}"
                        data-list-row={module ? undefined : true}
                        onkeydown={(event) => {
                          if (!module && event.key !== "Enter") rowKeydown(event);
                        }}
                        onclick={() => toggle(path)}
                      >
                        {#if open}<CaretDown size={12} />{:else}<CaretRight size={12} />{/if}
                      </button>
                    {:else}
                      <span class="caret"></span>
                    {/if}
                    {#if module}
                      <button
                        type="button"
                        class="table-link mono"
                        data-list-row
                        aria-pressed={module === selected}
                        onkeydown={rowKeydown}
                        onclick={() => onselect(module.key)}
                      >{module.key}</button>
                    {:else}
                      <span class={{ dim: expandable }}>{label}</span>
                    {/if}
                    {#if unexpanded !== undefined}<span class="caption">unexpanded: {unexpanded}</span>{/if}
                  </div>
                </td>
              </tr>
            {:else}
              <tr><td class="dim">No modules to display.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
</main>

{#if selected}
  {#key selected.key}
    {let tab = $state("Dependencies")}
    {const isRoot = $derived(selected === root)}
    <aside data-focus-region="content" tabindex="-1" class="stack inspector" aria-label="Module details">
      <header class="row view-head">
        <div>
          <h2 class="view-title mono">{selected.key}</h2>
          {#if isRoot}<span class="dim">Root module</span>{/if}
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
            onkeydown={tabKeydown}>{name === "Extensions" ? "Module extensions" : name}</button
          >
        {/each}
      </div>
      <div id="module-panel" role="tabpanel" aria-labelledby="module-tab-{tab}">
        {#if tab === "Extensions"}
          <ModuleExtensions {view} {disabled} {onrepos} />
        {:else}
          <section class="section">
            <h3>Direct dependencies</h3>
            <ul class="list mono">
              {#each selected.dependencies as child}
                <li>
                  <button type="button" class="table-link" onclick={() => onselect(child.key)}
                    >{child.key}</button
                  >
                </li>
              {:else}
                <li class="dim">None</li>
              {/each}
            </ul>
          </section>
          {#if !isRoot}
            <section class="section">
              <div class="row section-head">
                <h3 class="mono">bazel mod explain</h3>
                <button type="button" class="button" {disabled} onclick={onexplain}>
                  {view.busy === "explanation" ? "Explanation in progress…" : "Explain"}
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
  {/key}
{/if}

<style>
  .branch {
    position: relative;
    padding-left: calc(var(--level) * 24px);
  }
  .branch::before {
    content: "";
    position: absolute;
    inset: -10px auto -10px 12px;
    width: calc(var(--level) * 24px);
    background: repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px 24px);
    pointer-events: none;
  }
  .branch .caption {
    margin-left: 8px;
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
