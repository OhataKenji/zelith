<script lang="ts">
  import { ArrowClockwise, ArrowRight, Check, FileCode, Play, X } from "phosphor-svelte";
  import { untrack } from "svelte";
  import { canSend, type createSession, type SessionView } from "./session";
  import { impactIndex, route, traceImpact } from "./impact";
  import { formatOptions, zelithRunFlags } from "./invocation/options";
  import type { InvocationRecord } from "./types";
  import { createIndex, labelTarget } from "./search";
  import { targetError } from "./target";
  import CopyButton from "./CopyButton.svelte";
  import ImpactMap from "./ImpactMap.svelte";
  import RunHistory from "./RunHistory.svelte";
  import Notice from "./Notice.svelte";
  import SearchInput from "./SearchInput.svelte";

  let { view, session, runs, onselect }: {
    runs: Map<string, InvocationRecord[]>;
    view: SessionView;
    session: ReturnType<typeof createSession>;
    onselect: (label: string) => void;
  } = $props();

  const scan = $derived(view.impact);
  const available = $derived(Boolean(view.core?.bazel && view.core.besEndpoint));
  $effect(() => {
    if (view.page === "impact" && available && scan?.phase === "empty") {
      untrack(session.loadImpact);
    }
  });
  const data = $derived(scan?.value);
  const index = $derived(impactIndex(data ?? { changes: null, warning: null, rules: [] }));
  const search = $derived(createIndex([...index.sources].map((path) => labelTarget(path, "source"))));
  const changes = $derived(data?.changes ?? []);
  const suggestions = $derived([...index.sources]
    .sort((a, b) => (index.consumers.get(b)?.length ?? 0) - (index.consumers.get(a)?.length ?? 0))
    .slice(0, 5));
  const unmapped = $derived(changes.filter((path) => !index.consumers.has(path)));
  const mapped = $derived(changes.filter((path) => index.consumers.has(path)));
  let manual = $state<string[] | null>(null);
  const selected = $derived(manual ?? mapped);
  const selectedSet = $derived(new Set(selected));
  const changedSet = $derived(new Set(changes));
  let input = $state("");
  const hits = $derived(traceImpact(index, selected));
  const rows = $derived([...hits.values()]);
  const tests = $derived(rows.filter((hit) => hit.test));
  let focus = $derived(tests[0]?.label ?? rows.at(-1)?.label ?? "");
  const known = $derived(new Set(view.snapshot?.targets.map((item) => item.label)));
  const files = $derived([...new Set([...mapped, ...selected])]);
  let filter = $state("");
  let mode = $derived<"test" | "build">(tests.length ? "test" : "build");
  const candidates = $derived(mode === "test" ? tests : rows);
  const needle = $derived(filter.trim().toLowerCase());
  const filtered = $derived(candidates.filter((hit) => hit.label.toLowerCase().includes(needle)));
  let limit = $state(50);
  let excluded = $state.raw(new Set<string>());
  $effect(() => {
    void candidates;
    excluded = new Set();
    limit = 50;
  });
  const labels = $derived(filtered.filter((hit) => !excluded.has(hit.label)).map((hit) => hit.label));
  const command = $derived("bazel " + mode + " " + formatOptions(labels));
  const oversized = $derived(new TextEncoder().encode(labels.join(" ")).length > 65536);
  const runnable = $derived(labels.length > 0 && !oversized && labels.every((label) =>
    label.startsWith("//") && !targetError(label)) && canSend(view, labels[0]));

  function toggleAll(checked: boolean) {
    const next = new Set(excluded);
    for (const { label } of filtered) {
      if (checked) next.delete(label);
      else next.add(label);
    }
    excluded = next;
  }

  function toggleTarget(label: string) {
    const next = new Set(excluded);
    if (!next.delete(label)) next.add(label);
    excluded = next;
  }

  function run(cmd: "build" | "test", [first, ...rest]: string[]) {
    const flags = zelithRunFlags(view.core?.besEndpoint ?? null);
    session.start(cmd, first, [formatOptions(rest), flags].filter(Boolean).join(" "));
  }

  export function showSource(path: string): void {
    manual = [path];
    filter = "";
  }

  function rescan() {
    manual = null;
    filter = "";
    input = "";
    session.loadImpact();
  }

  function toggle(file: string) {
    manual = selectedSet.has(file) ? selected.filter((s) => s !== file) : [...selected, file];
  }

  function addFile(event: SubmitEvent) {
    event.preventDefault();
    if (!index.sources.has(input)) return;
    if (!selectedSet.has(input)) manual = [...selected, input];
    input = "";
  }

  function trace(label: string) {
    if (hits.has(label)) focus = label;
    else showSource(label);
  }
</script>

<header class="split wrap view-head">
  <div>
    <h1 class="view-title">Change impact</h1>
    <div class="view-meta breakable">
      Trace local changes to builds and tests in <span class="mono">{view.state?.scope.include.join(" ")}</span>
    </div>
  </div>
  <button class="button" disabled={!available || scan?.phase === "loading"} onclick={rescan}>
    <ArrowClockwise size={15} /> Rescan
  </button>
</header>

{#if !available}
  <Notice tone="warning">Impact needs Bazel and the local build event receiver.</Notice>
{:else if scan?.phase === "failed"}
  <Notice tone="error" onaction={rescan}>{scan.error}</Notice>
{:else if !data}
  <p class="dim" role="status">Reading Git changes and Bazel dependencies…</p>
{:else}
  {#if data.warning}
    <Notice tone="warning">Partial graph. Some paths may be missing. {data.warning}</Notice>
  {/if}
  <section class="inputs">
    <div class="split wrap section-head">
      <div class="row">
        <h2>Working tree</h2>
        <span class="caption dim">{changes.length} changed</span>
        {#if changes.length}
          <button class="plain small-link" onclick={() => manual = null}>All changes</button>
        {/if}
        {#if selected.length}
          <button class="plain small-link" onclick={() => manual = []}>Clear</button>
        {/if}
      </div>
      <form class="row tight" onsubmit={addFile}>
        <div class="grow">
          <SearchInput class="input caption" index={search} value={input} placeholder="Try another source file…" aria-label="Search source files" oninput={(v) => input = v} />
        </div>
        <button class="button" disabled={!index.sources.has(input) || selectedSet.has(input)}>Add</button>
      </form>
    </div>
    {#if !changes.length}
      <p class="dim">{data.changes ? "No local Git changes." : "Git changes unavailable."} Pick a source file to explore a hypothetical change.</p>
    {/if}
    {#if !files.length}
      <div class="row wrap">
        {#each suggestions as path (path)}
          <button class="button file mono" title={path} onclick={() => showSource(path)}>
            <FileCode size={13} /> <span class="truncate">{path}</span>
          </button>
        {:else}
          <p class="dim">No direct source files found. Check your workspace target patterns.</p>
        {/each}
      </div>
    {/if}
    <div class="row wrap files">
      {#each files as file (file)}
          <button class="button file mono" aria-pressed={selectedSet.has(file)} title={file} onclick={() => toggle(file)}>
            {#if selectedSet.has(file)}<Check size={13} />{:else}<FileCode size={13} />{/if}
            <span class="truncate">{file}</span>
            {#if !changedSet.has(file)}<small>what if</small><X size={12}/>{/if}
          </button>
      {/each}
    </div>
    {#if unmapped.length}
      <details class="unmapped caption">
        <summary>{unmapped.length} without a known owner · Check these separately</summary>
        {#each unmapped as file (file)}<div class="mono breakable">{file}</div>{/each}
      </details>
    {/if}
  </section>
  {#if focus}
    <section class="panel">
      <div class="split wrap panel-head">
        <div class="row wrap counts" aria-live="polite">
          <span><b>{selected.length}</b> {selected.length === 1 ? "file" : "files"}</span><ArrowRight size={14} />
          <span><b>{hits.size}</b> {hits.size === 1 ? "target" : "targets"}</span><ArrowRight size={14} />
          <span><b>{tests.length}</b> {tests.length === 1 ? "test" : "tests"}</span>
        </div>
        <span class="caption dim">One shortest path per target</span>
      </div>
      <ImpactMap {hits} {focus} onfocus={trace} />
      <div class="row wrap trail mono">
        {#each route(hits, focus) as step, i (step)}
          {#if i > 0}<ArrowRight size={12} />{/if}
          {#if known.has(step)}
            <button class="plain table-link breakable" onclick={() => onselect(step)} title="Open target">{step}</button>
          {:else}
            <span class="breakable">{step}</span>
          {/if}
        {/each}
      </div>
    </section>
    <p class="caption dim">
      Bazel query follows explicit dependencies across configurations. Actual builds may differ.
      {#if changes.some((file) => /(^|\/)BUILD(\.bazel)?$/.test(file))}BUILD changes include every rule in the package.{/if}
    </p>
    {#if !tests.length}
      <Notice tone="neutral">No tests found along these paths. Review the affected build targets below.</Notice>
    {/if}
    <div class="split wrap section-head">
      <div class="sub-switch" role="group" aria-label="Affected targets">
        <button aria-pressed={mode === "test"} disabled={!tests.length} onclick={() => mode = "test"}>Tests {tests.length}</button>
        <button aria-pressed={mode === "build"} onclick={() => mode = "build"}>Build targets {rows.length}</button>
      </div>
      <input class="field caption" type="search" placeholder="Filter targets…" aria-label="Filter affected targets" bind:value={filter} />
    </div>
    <div class="row wrap action">
      <code class="grow mono truncate" title={command}>{labels.length ? command : "Select targets below"}</code>
      <CopyButton text={command} disabled={!labels.length} label={"Copy affected " + mode + " command"} />
      <button class="button button-primary" disabled={!runnable} onclick={() => run(mode, labels)}>
        <Play weight="fill" size={13} />
        {#if mode === "test"}Run {labels.length} {labels.length === 1 ? "test" : "tests"}
        {:else}Build {labels.length} {labels.length === 1 ? "target" : "targets"}{/if}
      </button>
    </div>
    {#if oversized}<Notice tone="warning">Select fewer targets to fit the 64 KiB history limit.</Notice>{/if}
    <div class="scroll-x">
      <table class="lens-table">
        <thead><tr><th><input type="checkbox" aria-label="Select all filtered targets" checked={labels.length > 0 && labels.length === filtered.length}
            indeterminate={labels.length > 0 && labels.length < filtered.length}
            disabled={!filtered.length}
            onchange={(event) => toggleAll(event.currentTarget.checked)} /></th><th>Target</th><th>Rule</th><th>Distance</th><th>Recent local runs</th><th></th></tr></thead>
        <tbody>
          {#each filtered.slice(0, limit) as hit (hit.label)}
            {@const history = runs.get(mode + " " + hit.label)}
            <tr class:current={focus === hit.label}>
              <td><input type="checkbox" aria-label={"Include " + hit.label} checked={!excluded.has(hit.label)} onchange={() => toggleTarget(hit.label)} /></td>
              <td><button class="plain table-link mono" title="Trace path" aria-pressed={focus === hit.label} onclick={() => trace(hit.label)}>{hit.label}</button></td>
              <td class="dim">{index.rules.get(hit.label)?.ruleClass}</td>
              <td>{hit.depth === 1 ? "Direct" : hit.depth + " hops"}</td>
              <td>
                {#if history}
                  <RunHistory runs={history} onopen={session.selectInvocation} />
                {:else}<span class="dim">—</span>{/if}
              </td>
              <td><button class="button" disabled={!canSend(view, hit.label)} onclick={() => run(mode, [hit.label])}>{mode === "test" ? "Test" : "Build"}</button></td>
            </tr>
          {:else}
            <tr><td colspan="6">No matching targets.</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if filtered.length > limit}<button class="button" onclick={() => limit += 50}>Show more</button>{/if}
  {:else if selected.length}
    <Notice tone="warning">No owner found in this graph. Rescan after changing the workspace.</Notice>
  {:else if files.length}
    <p class="dim">Select a file above or add another source file to trace its impact.</p>
  {/if}
{/if}

<style>
  .inputs { margin-bottom: 18px; }
  form { width: min(100%, 320px); }
  .small-link { color: var(--primary); font-size: 12px; }
  .small-link:hover { text-decoration: underline; }
  .files { max-height: 138px; overflow: auto; }
  .file { height: 29px; max-width: 100%; padding: 0 9px; font-size: 11.5px; }
  .file[aria-pressed="true"] { color: var(--info); border-color: color-mix(in srgb, var(--info) 40%, var(--background)); background: var(--info-muted); }
  .unmapped { color: var(--warning); margin-top: 10px; }
  .panel, .action { border: var(--control-border); border-radius: var(--radius-lg); background: var(--surface-panel); overflow: hidden; }
  .panel-head, .trail { padding: 12px 15px; gap: 8px; }
  .panel-head { border-bottom: var(--divider); }
  .counts { gap: 12px; font-size: 12px; color: var(--muted-foreground); }
  .counts b { font-size: 15px; margin-right: 3px; color: var(--foreground); }
  .counts span:last-child b { color: var(--primary); }
  .trail { border-top: var(--divider); font-size: 11.5px; color: var(--info); }
  .action { padding: 9px 12px; font-size: 12px; }
  .action code { min-width: 140px; }
  .sub-switch button, td { white-space: nowrap; }
  .current { background: var(--hover); }
  input[type="checkbox"] { accent-color: var(--primary); vertical-align: middle; }
  td:first-child { width: 34px; }
  .action { margin-bottom: 8px; }
  td:last-child { text-align: right; }
  td .button { height: 26px; min-width: 58px; }
</style>
