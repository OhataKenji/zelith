<script lang="ts">
  import { ArrowClockwise, CaretDown, CaretRight } from "phosphor-svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import ModuleInspector from "./ModuleInspector.svelte";
  import { findModule, moduleRows, type ModuleDepth, type ModulesState } from "./modules";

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
  const selected = $derived(findModule(snapshot, view.selectedKey));
  const root = $derived(snapshot?.root);
  const rootLabel = $derived(
    root?.name && root.name !== root.key
      ? root.name + (root.version ? "@" + root.version : "")
      : root?.key,
  );
  const rows = $derived(snapshot ? moduleRows(snapshot, query, depth, toggled) : []);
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
            <tr><th>Module</th><th>From root</th><th>Dependencies</th><th>Required by</th></tr>
          </thead>
          <tbody>
            {#each rows as row (row.path)}
              {const node = $derived(row.node)}
              {const isRoot = $derived(row.key === snapshot.root.key)}
              {const label = $derived(isRoot ? rootLabel : row.key)}
              {const expandable = $derived(!row.cycle && node.dependencies.length)}
              <tr
                class={{ selectable: true, selected: row.key === view.selectedKey }}
                onclick={(event) => {
                  if ((event.target as Element).closest("button")) return;
                  if (expandable) toggle(row.path);
                  else onselect(row.key);
                }}
              >
                <td>
                  <div class="row dense branch" style:--level={row.level}>
                    {#if expandable}
                      <button
                        type="button"
                        class="button button-ghost caret"
                        aria-expanded={row.open}
                        aria-label="{row.open ? 'Collapse' : 'Expand'} {label}"
                        onclick={() => toggle(row.path)}
                      >
                        {#if row.open}<CaretDown size={12} />{:else}<CaretRight size={12} />{/if}
                      </button>
                    {:else}
                      <span class="caret"></span>
                    {/if}
                    <button
                      type="button"
                      class="table-link mono"
                      data-list-row
                      aria-pressed={row.key === view.selectedKey}
                      onkeydown={rowKeydown}
                      onclick={() => onselect(row.key)}
                    >{label}</button>
                    {#if row.cycle}<span class="caption">Cycle</span>{/if}
                  </div>
                </td>
                <td class="dim">{isRoot ? "root" : node.direct ? "direct" : "transitive"}</td>
                <td>{node.dependencies.length}</td>
                <td>{isRoot && !node.requiredBy.length ? "—" : node.requiredBy.length}</td>
              </tr>
            {:else}
              <tr><td colspan="4" class="dim">No modules to display.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
</main>

{#if selected && root}
  {#key selected.key}
    <ModuleInspector {selected} {root} {rootLabel} {view} {disabled} {onselect} {onexplain} {onrepos} {bazelWarning} />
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
  th {
    white-space: nowrap;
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
