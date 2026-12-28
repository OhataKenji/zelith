<script lang="ts">
  import { ArrowClockwise, CaretDown, CaretRight } from "phosphor-svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import ModuleExtensions from "./ModuleExtensions.svelte";
  import { tabKeydown } from "./tabs";
  import { moduleRows, type ModuleDepth, type ModulesState } from "./modules";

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
  let depth = $state<ModuleDepth>("all");
  let query = $state("");
  const snapshot = $derived(view.snapshot);
  const selected = $derived(view.selected);
  const root = $derived(snapshot?.root);
  const rows = $derived(snapshot ? moduleRows(snapshot, query, depth, toggled) : []);
  const disabled = $derived(!bazelAvailable || view.busy !== null);

  function label(key: string) {
    if (key !== root?.key || !root.name || root.name === key) return key;
    return root.version ? root.name + "@" + root.version : root.name;
  }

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

{#snippet relations(title: string, keys: string[])}
  <section class="section">
    <h3>{title}</h3>
    <ul class="list mono">
      {#each keys as key (key)}
        <li>
          <button type="button" class="table-link" onclick={() => onselect(key)}>{label(key)}</button>
        </li>
      {:else}
        <li class="dim">None</li>
      {/each}
    </ul>
  </section>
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
      <div class="row wrap module-filters">
        <input
          class="input"
          type="search"
          aria-label="Search modules"
          placeholder="Search modules…"
          bind:value={query}
        />
        <select class="input" aria-label="Dependency depth" bind:value={depth}>
          <option value="all">All</option>
          <option value="direct">Direct</option>
          <option value="transitive">Transitive</option>
        </select>
      </div>
      <div class="scroll-x">
        <table class="lens-table" aria-label="Module dependencies">
          <thead>
            <tr>
              <th>Module</th>
              <th>Dependency</th>
              <th>Direct dependencies</th>
              <th>Module extensions</th>
              <th>Reverse dependencies</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as { node, path, cycle, open, level } (path)}
              {const isRoot = $derived(node === root)}
              {const expandable = $derived(!cycle && node.dependencies.length)}
              <tr
                class={{ selectable: true, selected: node === selected }}
                onclick={(event) => {
                  if ((event.target as Element).closest("button")) return;
                  if (expandable) toggle(path);
                  else onselect(node.key);
                }}
              >
                <td>
                  <div class="row dense branch" style:--level={level}>
                    {#if expandable}
                      <button
                        type="button"
                        class="button button-ghost caret"
                        aria-expanded={open}
                        aria-label="{open ? 'Collapse' : 'Expand'} {label(node.key)}"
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
                      aria-pressed={node === selected}
                      onkeydown={rowKeydown}
                      onclick={() => onselect(node.key)}
                    >{label(node.key)}</button>
                    {#if cycle}<span class="caption">Cycle</span>{/if}
                  </div>
                </td>
                <td class="dim">{isRoot ? "root" : node.direct ? "direct" : "transitive"}</td>
                <td>{node.dependencies.length}</td>
                <td>{node.extensionUsages?.length ?? 0}</td>
                <td>{isRoot && !node.requiredBy.length ? "—" : node.requiredBy.length}</td>
              </tr>
            {:else}
              <tr><td colspan="5" class="dim">No modules to display.</td></tr>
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
          <h2 class="view-title mono">{label(selected.key)}</h2>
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
            onkeydown={tabKeydown}>{name === "Extensions" ? "Module extensions" : name}</button
          >
        {/each}
      </div>
      <div id="module-panel" role="tabpanel" aria-labelledby="module-tab-{tab}">
        {#if tab === "Extensions"}
          <ModuleExtensions {view} {disabled} {onrepos} />
        {:else}
          {#if !isRoot || selected.requiredBy.length}
            {@render relations("Reverse dependencies", selected.requiredBy)}
          {/if}
          {@render relations("Direct dependencies", selected.dependencies)}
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
  .caret {
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--muted-foreground);
  }
  th:first-child {
    min-width: 240px;
    width: 100%;
  }
  .caret[aria-expanded="true"] {
    color: var(--primary);
  }
  .module-filters {
    margin-bottom: 12px;
  }
  select.input {
    flex: none;
    width: auto;
  }
  input.input {
    flex: 1 1 12em;
  }
</style>
