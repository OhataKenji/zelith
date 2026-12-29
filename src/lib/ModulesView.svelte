<script lang="ts">
  import { ArrowClockwise, CaretDown, CaretRight } from "phosphor-svelte";
  import { tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { rowKeydown } from "./focus";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import ModuleRepos, { type ModuleRecordSelection } from "./ModuleRepos.svelte";
  import ModuleRecordDetails from "./ModuleRecordDetails.svelte";
  import { moduleRows, type ModuleDetail, type ModulesState } from "./modules";

  let {
    view,
    missingKey,
    bazelAvailable,
    onload,
    onselect,
    onread,
    onextension,
  }: {
    view: ModulesState;
    missingKey: string | null;
    bazelAvailable: boolean;
    onload: () => void;
    onselect: (key: string | null) => void;
    onextension: (key: string) => Promise<string> | undefined;
    onread: (kind: ModuleDetail) => void;
  } = $props();

  const toggled = new SvelteSet<string>();
  let query = $state("");
  const snapshot = $derived(view.snapshot);
  const selected = $derived(view.selected);
  const explanation = $derived(view.explanation);
  const isRoot = $derived(selected === snapshot?.root);
  const rows = $derived(snapshot ? moduleRows(snapshot, query, toggled) : []);
  const disabled = $derived(!bazelAvailable || view.busy !== null);

  $effect(() => {
    if (!selected || disabled) return;
    if (view.repos === null) onread("repos");
    else if (!isRoot && explanation === null) onread("explanation");
  });

  function toggle(path: string) {
    if (!toggled.delete(path)) toggled.add(path);
  }
</script>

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
      <Notice tone="neutral">
        Bazel is unavailable. Install Bazel or Bazelisk to load modules.
      </Notice>
    {/if}
    {#if view.loadError !== null}
      <Notice tone={snapshot ? "warning" : "error"} onaction={disabled ? undefined : onload}>
        {snapshot
          ? "Refresh failed. Showing the previous module graph."
          : "Could not load the module graph."}
        <NoticeDetails text={view.loadError} />
      </Notice>
    {/if}
    {#if missingKey}
      <Notice tone="error">Not Found — {missingKey}</Notice>
    {/if}
    {#if snapshot?.warning}
      <Notice tone="warning">
        Bazel returned a partial module graph. Some module extensions failed.
        <NoticeDetails
          text={snapshot.warning}
          summary="Show Bazel output"
          preClass="code-block code-box"
        />
      </Notice>
    {/if}
    {#if !snapshot}
      {#if view.loadError === null}
        <p>
          Run <code>bazel mod graph</code> to load dependencies. With a cold cache, Bazel may take a
          few minutes to resolve dependencies.
        </p>
        <button type="button" class="button button-primary" {disabled} onclick={onload}>
          {view.busy === "load" ? "Loading modules…" : "Load modules"}
        </button>
      {/if}
    {:else}
      <input
        class="input module-search"
        type="search"
        aria-label="Search modules"
        placeholder="Search modules…"
        bind:value={query}
      />
      <div class="scroll-x">
        <table class="lens-table" aria-label="Module graph">
          <thead>
            <tr>
              <th>Module</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as { module, path, level, open } (path)}
              <tr
                class="selectable"
                onclick={(event) => {
                  if (!(event.target as Element).closest("button")) onselect(module.key);
                }}
              >
                <td class="branch" style:--level={level}>
                  <div class="row dense mono">
                    {#if module.dependencies.length}
                      <button
                        type="button"
                        class="button button-ghost button-sm icon-button caret"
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
                      aria-pressed={module.key === selected?.key}
                      onkeydown={rowKeydown}
                      onclick={() => onselect(module.key)}
                    >
                      {module.key}
                    </button>
                  </div>
                </td>
              </tr>
            {:else}
              <tr>
                <td class="dim">No modules to display.</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
</main>

{#if selected}
  {#key selected}
    {let recordSelection = $state.raw<ModuleRecordSelection | null>(null)}
    {const closeRecord = async () => {
      const trigger = recordSelection?.trigger;
      recordSelection = null;
      await tick();
      trigger?.focus();
    }}
    <aside
      data-focus-region="content"
      tabindex="-1"
      class="stack inspector"
      aria-label="Module details"
    >
      <header class="split view-head">
        <div class="grow">
          <h2 class="view-title mono">{selected.key}</h2>
          {#if isRoot}<span class="dim">Root module</span>{/if}
        </div>
        <button
          type="button"
          class="button button-ghost icon-button"
          aria-label="Close module details"
          onclick={() => onselect(null)}
        >
          ✕
        </button>
      </header>
      <section class="section">
        <h3 class="section-head">Dependencies</h3>
        <ul class="list mono">
          {#each selected.dependencies as child}
            <li>
              <button type="button" class="table-link mono" onclick={() => onselect(child.key)}>
                {child.key}
              </button>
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
      <ModuleRepos
        {view}
        {disabled}
        onrepos={() => onread("repos")}
        bind:selection={recordSelection}
      />
      {#if !isRoot && (view.repos !== null || explanation)}
        <section class="section">
          <h3 class="section-head">Explain</h3>
          {#if explanation && "error" in explanation}
            <Notice tone="warning" onaction={disabled ? undefined : () => onread("explanation")}>
              <code>bazel mod explain</code> failed.
              <NoticeDetails text={explanation.error} />
            </Notice>
          {:else if view.busy === "explanation"}
            <p class="dim" role="status">Running <code>bazel mod explain</code>…</p>
          {:else if explanation}
            {#if explanation.warning}
              <Notice tone="warning">
                Bazel returned a partial explanation. Some module extensions failed.
                <NoticeDetails text={explanation.warning} summary="Show Bazel output" />
              </Notice>
            {/if}
            <pre class="code-block raw-output">{explanation.text}</pre>
          {/if}
        </section>
      {/if}
    </aside>
    {#if recordSelection}
      {#key recordSelection}
        <ModuleRecordDetails
          item={recordSelection.item}
          {disabled}
          {onextension}
          onclose={closeRecord}
        />
      {/key}
    {/if}
  {/key}
{/if}

<style>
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
    color: var(--muted-foreground);
  }
  .caret[aria-expanded="true"] {
    color: var(--primary);
  }
  .module-search {
    margin-bottom: 12px;
  }
</style>
