<script lang="ts">
  import { ArrowClockwise } from "phosphor-svelte";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import { filterModules, type ModuleDepth, type ModulesState } from "./modules";

  let {
    view,
    missingKey,
    bazelAvailable,
    onload,
    onselect,
    onexplain,
  }: {
    view: ModulesState;
    missingKey: string | null;
    bazelAvailable: boolean;
    onload: () => void;
    onselect: (key: string | null) => void;
    onexplain: () => void;
  } = $props();

  let depth = $state<ModuleDepth>("all");
  let query = $state("");
  const snapshot = $derived(view.snapshot);
  const selected = $derived(snapshot?.modules.find((node) => node.key === view.selectedKey));
  const disabled = $derived(!bazelAvailable || view.busy !== null);
</script>

{#snippet bazelWarning(subject: "module graph" | "explanation", output: string)}
  <Notice tone="warning">
    Bazel returned a partial {subject}. Some module extensions failed.
    <details>
      <summary>Show Bazel output</summary>
      <pre class="code-block code-box">{output}</pre>
    </details>
  </Notice>
{/snippet}

{#snippet relations(title: string, keys: string[])}
  <section class="section">
    <h3>{title}</h3>
    <ul class="list mono">
      {#each keys as key (key)}
        <li>
          {#if key === snapshot?.rootKey}
            {snapshot.rootLabel}
          {:else}
            <button type="button" class="table-link" onclick={() => onselect(key)}>{key}</button>
          {/if}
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
        <details>
          <summary>Show details</summary>
          <pre>{view.loadError}</pre>
        </details>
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
      <table class="lens-table">
        <thead><tr><th>Module</th><th>Depth</th><th>Required by</th></tr></thead>
        <tbody>
          {#each filterModules(snapshot.modules, query, depth) as node (node.key)}
            <tr
              class="selectable"
              class:selected={node.key === view.selectedKey}
              onclick={(e) => {
                if (!(e.target as HTMLElement).closest("button")) onselect(node.key);
              }}
            >
              <td>
                <button
                  type="button"
                  class="table-link mono"
                  data-list-row
                  onkeydown={rowKeydown}
                  aria-pressed={node.key === view.selectedKey}
                  onclick={() => onselect(node.key)}
                >{node.key}</button>
              </td>
              <td>{node.direct ? "direct" : "transitive"}</td>
              <td>{node.requiredBy.length}</td>
            </tr>
          {:else}
            <tr><td colspan="3" class="dim">No modules to display.</td></tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</main>

{#if selected}
  <aside data-focus-region="content" tabindex="-1" class="stack inspector" aria-label="Module details">
    <header class="row view-head">
      <div>
        <h2 class="view-title mono">{selected.key}</h2>
        <span class="badge">{selected.direct ? "direct" : "transitive"}</span>
      </div>
      <button
        type="button"
        class="button button-ghost icon-button"
        aria-label="Close"
        onclick={() => onselect(null)}>✕</button
      >
    </header>
    {@render relations("Required by", selected.requiredBy)}
    {@render relations("Dependencies", selected.dependencies)}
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
          <details>
            <summary>Show details</summary>
            <pre>{view.explanation.error}</pre>
          </details>
        </Notice>
      {:else if view.explanation !== null}
        {#if view.explanation.warning}
          {@render bazelWarning("explanation", view.explanation.warning)}
        {/if}
        <pre class="code-block code-box">{view.explanation.text}</pre>
      {/if}
    </section>
  </aside>
{/if}

<style>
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
