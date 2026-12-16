<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import {
    ArrowSquareOut,
    CaretDown,
    CaretUp,
    Cube,
    FileCode,
    TerminalWindow,
    MagnifyingGlass,
    X,
  } from "phosphor-svelte";
  import { producerBatch, type ActionLookup } from "./query";
  import {
    actionGraph,
    artifactRole,
    type Item,
    frontier,
    executable,
    expandGraph,
    expandable,
    fileName,
    neighbors,
    missingInputs,
    type Focus,
  } from "./build-flow";
  import { displayPath, shortOutputPath } from "./model";
  import type {
    BuildPlan,
    BuildArtifacts,
    ConfiguredDep,
    Target,
    TargetAction,
    TargetActions,
    TargetDetail,
  } from "./types";
  import CopyButton from "./CopyButton.svelte";
  import ActionDetails from "./ActionDetails.svelte";
  import ActionGraph from "./ActionGraph.svelte";
  import Notice from "./Notice.svelte";

  let {
    plan,
    flagsBar,
    loading,
    detail,
    initialFile,
    onfind,
    onsource,
    targets,
    onselect,
  }: {
    plan: BuildPlan;
    flagsBar: Snippet<[Snippet?]>;
    loading: boolean;
    detail: TargetDetail;
    initialFile?: string;
    onfind: (lookup: ActionLookup) => Promise<TargetActions>;
    onsource: (path: string) => void;
    targets: Map<string, Target>;
    onselect: (label: string) => void;
  } = $props();

  const empty: BuildArtifacts = {
    outputs: [],
    runfiles: [],
    launcher: null,
    outputCount: 0,
    runfileCount: 0,
  };
  const artifacts = $derived(plan.artifacts ?? empty);
  const launcher = $derived(executable(detail.target.ruleClass, artifacts));
  const edges = $derived(plan.transitions?.deps ?? []);
  // Show only one list or inspector at a time.
  type Panel = "deps" | "runfiles" | "outputs" | "actions" | "details" | TargetAction | null;
  let panel = $state.raw<Panel>(null);
  const connections = $derived(typeof panel === "object" ? panel : null);
  const inspecting = $derived(panel === "details" || connections !== null);
  let graphArea = $state<HTMLDivElement>();
  let areaHeight = $state(0);
  $effect(() => {
    if (inspecting && areaHeight) graphArea?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  let filter = $state("");
  function toggle(name: Panel) {
    filter = "";
    panel = name === panel ? null : name;
  }
  let focus = $state.raw<Focus | null>(
    untrack(() => (initialFile ? { kind: "file", path: initialFile } : null)),
  );
  // Keep the starting graph stable while accumulating exact producer lookups.
  const maxExtra = 100;
  const checked = new SvelteSet<string>();
  let extra = $state.raw<TargetAction[]>([]);
  let additional = $state.raw<TargetAction[]>([]);
  let open = $state.raw<Item[]>([]);
  let selected = $state.raw<Item | null>(null);
  let busy = $state("");
  let error = $state("");
  let searched = $state(false);
  let partial = $state(false);
  let revision = 0;
  let disposed = false;
  onDestroy(() => {
    disposed = true;
  });
  const seed = $derived(expandGraph(artifacts, plan.actions?.actions ?? [], extra));
  const graph = $derived(additional.length ? expandGraph(artifacts, seed.actions, additional) : seed);
  const diagram = $derived(actionGraph(seed, focus, { graph, open }));
  const current = $derived(typeof selected === "string" ? graph.producers.get(selected) : selected);
  const adjacent = $derived(current ? neighbors(graph, current) : null);
  const limited = $derived(diagram.limited);
  const room = $derived(maxExtra - extra.length - additional.length);
  const canLookup = (path: string) => room > 0 && !checked.has(path);
  const canExpand = (item: Item) => expandable(graph, diagram, item, canLookup);
  function pendingInputs(action: TargetAction) {
    return missingInputs(graph, action).filter(canLookup).slice(0, Math.min(room, producerBatch));
  }
  const batch = $derived(current && open.includes(current) ? pendingInputs(current) : []);
  const shown = $derived(loading ? 0 : diagram.actions.length);
  const outputs = $derived([...graph.outputs]);
  const paths = $derived(panel === "runfiles" ? [...graph.runfiles] : outputs);
  const match = (value: string) => value.toLowerCase().includes(filter.toLowerCase().trim());
  const term = $derived(focus?.kind === "search" ? focus.text : "");
  const title = $derived(
    focus?.kind === "file"
      ? shortOutputPath(focus.path)
      : focus?.kind === "owner"
        ? focus.label
        : focus?.kind === "action"
          ? focus.action.mnemonic
          : "",
  );

  function show(next: Focus | null) {
    toggle(null);
    revision++;
    open = [];
    if (additional.length) {
      extra = [...extra, ...additional];
      additional = [];
    }
    focus = next;
    selected = null;
    if (!next) {
      extra = [];
      checked.clear();
      searched = false;
      partial = false;
    }
    error = "";
  }

  // Each explicit search follows at most three producer batches. Typing
  // never runs Bazel and an obsolete view cannot start the next batch.
  async function load(lookup?: ActionLookup, expanding = false) {
    if (busy || loading) return;
    busy = "Reading dependency actions…";
    const request = revision;
    error = "";
    try {
      if (lookup) await retrieve(request, lookup, expanding);
      else await searchInputs(request);
    } catch (e) {
      if (revision === request) error = String(e);
    } finally {
      busy = "";
    }
  }

  async function retrieve(request: number, lookup: ActionLookup, expanding: boolean) {
    const result = await onfind(lookup);
    if (disposed || revision !== request) return;
    const fresh = result.actions.filter((a) => !a.outputs.some((p) => graph.producers.has(p)));
    if (expanding && "paths" in lookup) lookup.paths.forEach((path) => checked.add(path));
    partial ||= result.truncated || fresh.length > room;
    if (expanding) additional = [...additional, ...fresh.slice(0, room)];
    else extra = [...extra, ...fresh.slice(0, room)];
    if (!result.actions.length && expanding)
      error = "No producers found for these inputs within four dependency levels.";
  }

  async function searchInputs(request: number) {
    const tried = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const paths = frontier(graph, tried).slice(0, producerBatch);
      if (!paths.length || !room) break;
      paths.forEach((p) => tried.add(p));
      await retrieve(request, { paths }, false);
      if (disposed || revision !== request) return;
    }
    partial ||= frontier(graph, tried).length > 0;
    searched = true;
  }

  function search(event: SubmitEvent) {
    event.preventDefault();
    if (term.trim() && !searched) void load();
  }

  function trace(path: string) {
    show({ kind: "file", path });
    if (!graph.isSource(path) && !graph.producers.has(path)) void load({ paths: [path] });
  }

  function dependency(dep: ConfiguredDep) {
    const path = dep.label.slice(2).replace(":", "/").replace(/^\//, "");
    if (graph.files.has(path) && graph.isSource(path)) {
      trace(path);
      return;
    }
    show({ kind: "owner", label: dep.label });
    void load({ dependency: dep.label });
  }

  function collapse(item?: Item) {
    open = item === undefined ? [] : [...diagram.expanded].filter((anchor) => anchor !== item);
    const inspected = connections ?? selected;
    if (!item || !inspecting || !inspected || !diagram.nodes.has(inspected)) {
      toggle(null);
      selected = null;
    }
    error = "";
  }

  function toggleBranch(item: Item) {
    if (busy) return;
    if (diagram.expanded.has(item)) return collapse(item);
    if (!inspecting) {
      toggle(null);
      selected = item;
    }
    error = "";
    open = [...diagram.expanded, item];
    if (typeof item === "string" && graph.producers.has(item)) return;
    const paths = typeof item === "string" ? [item] : pendingInputs(item);
    if (paths.length) void load({ paths }, true);
  }

  function chooseFile(path: string) {
    if (busy) return;
    if (!diagram.nodes.has(path)) return trace(path);
    toggle(null);
    if (canExpand(path) && !diagram.expanded.has(path)) return toggleBranch(path);
    selected = path;
  }

  function inspect(item: Item) {
    if (busy) return;
    if (typeof item !== "string" && !diagram.nodes.has(item)) show({ kind: "action", action: item });
    if (selected === item && panel === "details") {
      selected = null;
      toggle(null);
      return;
    }
    selected = item;
    panel = "details";
  }

  function inputCount(action: TargetAction) {
    const count = action.inputs.length;
    if (!count && action.inputsTruncated) return "Partial inputs";
    const visible = diagram.nodes.get(action)?.parents.length ?? 0;
    const label = count === 1 && !action.inputsTruncated ? "input" : "inputs";
    const total = count + (action.inputsTruncated ? "+" : "");
    return (visible < count ? visible + " of " : "") + total + " " + label;
  }

</script>

{#snippet deps()}
  {#if edges.length}
    <button class="plain row push plan-disclosure" aria-expanded={panel === "deps"}
      onclick={() => toggle("deps")}>
      Direct deps <span class="mono">{edges.length}{plan.transitions?.depsTruncated ? "+" : ""}</span>
      {#if panel === "deps"}<CaretUp size={12}/>{:else}<CaretDown size={12}/>{/if}
    </button>
  {/if}
{/snippet}

<div class="plan">
  {@render flagsBar(deps)}
  {#if plan.transitions && panel === "deps"}
    <div class="scroll edge-list">
      {#each edges as dep}
        <div class="row edge mono">
          <span class="dim truncate" title={dep.attribute}>{dep.attribute ?? "—"}</span>
          {#if dep.label.startsWith("//")}
            <button class="plain dep truncate" disabled={loading || !!busy}
              title={"Trace " + dep.label} onclick={() => dependency(dep)}>{dep.label}</button>
          {:else}
            <span class="truncate" title={dep.label}>{dep.label}</span>
          {/if}
          {#if targets.has(dep.label)}
            <button class="plain row" title={"Open " + dep.label} aria-label={"Open " + dep.label} onclick={() => onselect(dep.label)}><ArrowSquareOut size={14}/></button>
          {/if}
          <span class="dim truncate push" title={dep.transition ?? undefined}>{dep.transition ?? ""} {dep.destination ?? ""}</span>
        </div>
      {/each}
      {#if plan.transitions.depsTruncated}<p class="dim">Only the first {edges.length} dependencies are available.</p>{/if}
    </div>
  {/if}
  {#if plan.artifacts}
    <div class="row wrap plan-row">
      <h2 class="caption">Default outputs</h2>
      {#if !outputs.length}<span class="dim">None</span>{/if}
      {#each outputs.slice(0, 2) as path}
        {@const Icon = path === launcher ? TerminalWindow : graph.isSource(path) ? FileCode : Cube}
        <button class="plain row product" title={path} disabled={loading || !!busy}
          onclick={() => chooseFile(path)}>
          <Icon size={16} weight="duotone" />
          <span class="mono truncate">{displayPath(shortOutputPath(path), detail.target.pkg)}</span>
          <span class="dim">{artifactRole(graph, path, launcher)}</span>
        </button>
      {/each}
      {#if outputs.length > 2 || artifacts.outputCount > outputs.length}
        <button class="plain row plan-disclosure" aria-expanded={panel === "outputs"}
          onclick={() => toggle("outputs")}>All outputs ({artifacts.outputCount}) <CaretDown size={12}/></button>
      {/if}
      {#if artifacts.runfileCount || artifacts.runfilesPartial}
        <button class="plain row push plan-disclosure" aria-expanded={panel === "runfiles"}
          onclick={() => toggle("runfiles")}>
          Runfiles <span class="mono">{artifacts.runfileCount}{artifacts.runfilesPartial ? "+" : ""}</span>
          {#if panel === "runfiles"}<CaretUp size={12}/>{:else}<CaretDown size={12}/>{/if}
        </button>
      {/if}
    </div>
    {#if panel === "runfiles" || panel === "outputs"}
      {@const count = panel === "runfiles" ? artifacts.runfileCount : artifacts.outputCount}
      {@const shown = paths.filter(match)}
      <div class="collection">
        {#if paths.length > 10}
          <input type="search" class="input" placeholder="Filter by path" aria-label="Filter by path" bind:value={filter}/>
        {/if}
        {#if count > paths.length || (panel === "runfiles" && artifacts.runfilesPartial)}
          <p class="dim">Partial list · {paths.length} paths available</p>
        {/if}
        <div class="scroll path-list">
          {#each shown as path}
            <button class="plain row other" title={path} disabled={loading || !!busy}
              onclick={() => chooseFile(path)}>
              <span class="mono breakable">{shortOutputPath(path)}</span>
              <span class="dim push">{artifactRole(graph,path,launcher)}</span>
            </button>
          {:else}
            <p class="dim">{filter ? "No matching files." : "No files reported."}</p>
          {/each}
        </div>
      </div>
    {/if}
  {/if}

  <div class="row wrap plan-row graph-tools">
    <h2 class="caption">Action graph</h2>
    {#if !loading && graph.actions.length}
      <button class="plain row plan-disclosure count" aria-expanded={panel === "actions"}
        title="Browse loaded actions" onclick={() => toggle("actions")}>
        <span aria-live="polite">{shown} of {graph.actions.length} loaded actions</span>
        {#if panel === "actions"}<CaretUp size={12}/>{:else}<CaretDown size={12}/>{/if}
      </button>
    {/if}
    {#if title}
      <button class="plain row push chosen" title="Show default outputs" aria-label="Show default outputs" onclick={() => show(null)}>
        <span class="mono truncate">{title}</span><X size={13}/>
      </button>
    {:else if !loading && panel !== "actions" && (graph.files.size || term)}
      <form class="row push search" class:searching={term} onsubmit={search}>
        <label class="row grow tight" title="Find a file or action">
          <MagnifyingGlass size={14}/>
          <input type="search" aria-label="Find a file or action" placeholder="Find" value={term}
            oninput={(event) => {const text=event.currentTarget.value;show(text.trim()?{kind:"search",text}:null);}}/>
        </label>
        {#if term && !searched}
          <button class="plain table-link" disabled={!!busy}>Search dependencies ↵</button>
        {/if}
      </form>
    {/if}
  </div>
  {#if panel === "actions"}
    <div class="collection">
      <input type="search" class="input" placeholder="Filter by action, target or output"
        aria-label="Filter loaded actions" bind:value={filter}/>
      <div class="scroll path-list">
        {#each graph.actions.filter(a => match(a.mnemonic) || match(a.owner) || a.outputs.some(match)) as action}
          <button class="plain row mono other listed" disabled={!!busy} onclick={() => inspect(action)}>
            <span class="truncate">{action.mnemonic}</span>
            <span class="truncate dim" title={action.output}>{shortOutputPath(action.output)}</span>
            {#if action.configuration?.isTool}<span class="dim">exec</span>{/if}
          </button>
        {:else}<p class="dim">No matching actions.</p>{/each}
      </div>
    </div>
  {/if}
  {#if error}<Notice tone="warning">{error}</Notice>{/if}
  {#if loading}
    <p class="dim" role="status">Reading {plan.artifacts ? "actions" : "target dependencies and outputs"}…</p>
  {:else}
    {#if diagram.nodes.size}
      <div class="graph-area" bind:this={graphArea} bind:clientHeight={areaHeight} class:inspecting>
        <ActionGraph {graph} {diagram} {launcher} {selected} {canExpand} {focus} busy={!!busy}
          inspecting={panel === "details"} oninspect={inspect} ontogglebranch={toggleBranch} owner={detail.target.label}/>
        <div class="graph-info">
          {#if busy || selected || connections || limited || !shown || diagram.expanded.size > 1}
            <div class="row wrap context">
              <div class="row explanation" role="status">
                {#if busy && !inspecting}
                  <span>{busy}</span>
                {:else if typeof selected === "string"}
                  {@const users = graph.consumers.get(selected)}
                  <strong class="mono truncate" title={selected}>{fileName(selected)}</strong>
                  {#if panel === "details"}
                    <span>{artifactRole(graph, selected, launcher)}</span>
                  {:else if graph.isSource(selected)}
                    <span>Source file</span>
                  {:else if current}
                    <span>made by</span> <strong class="mono">{current.mnemonic}</strong>
                  {:else}
                    <span>Producer unavailable</span>
                  {/if}
                  {#if users?.length && panel !== "details"}
                    <span>· used by</span> <strong class="mono">{users.length === 1 ? users[0].mnemonic : users.length + " actions"}</strong>
                  {/if}
                {:else if selected && adjacent}
                  <strong class="mono truncate">{selected.mnemonic}</strong>
                  <span>{inputCount(selected)}</span>
                  <span>→</span>
                  <strong class="mono truncate" title={selected.output}>{fileName(selected.output)}{selected.outputs.length > 1 ? " +" + (selected.outputs.length-1) : ""}</strong>
                  {#if adjacent.after.size}
                    <span>· used by {adjacent.after.size} {adjacent.after.size === 1 ? "action" : "actions"}</span>
                  {/if}
                {:else if limited}
                  <span>{limited.mnemonic} · {inputCount(limited)} shown</span>
                {:else if !shown}
                  <span>{[...diagram.nodes.keys()].every(item => typeof item === "string" && graph.isSource(item))
                    ? "Source files have no generating action." : "No producer found in the loaded actions."}</span>
                {/if}
              </div>
              {#if !busy || inspecting}
                {#if selected}
                  <button class="plain row plan-disclosure push" aria-expanded={panel === "details"}
                    onclick={() => toggle("details")}>
                    Details {#if panel === "details"}<CaretUp size={12}/>{:else}<CaretDown size={12}/>{/if}
                  </button>
                {/if}
                {@const more = selected ? (typeof selected === "string" ? null : selected) : connections ?? limited}
                {#if more}
                  <button class="plain row plan-disclosure" class:push={!selected}
                    aria-expanded={connections === more} onclick={() => toggle(more)}>
                    Inputs &amp; uses
                    {#if connections === more}<CaretUp size={12}/>{:else}<CaretDown size={12}/>{/if}
                  </button>
                {/if}
                {#if busy && inspecting}
                  <span role="status">{busy}</span>
                {:else if batch.length}
                  <button class="plain table-link" onclick={() => load({ paths: batch }, true)}>Find producers for {batch.length} more {batch.length === 1 ? "input" : "inputs"}</button>
                {/if}
                {#if !busy && diagram.expanded.size > 1}
                  <button class="plain" class:push={!selected && !more} onclick={() => collapse()}>Collapse all</button>
                {/if}
              {/if}
            </div>
          {/if}
          {#if diagram.full}
            <p class="dim" role="status">The graph is full. Collapse a branch to make room for more connections.</p>
          {/if}
          {#if connections}
            {@const consumers = [...neighbors(graph, connections).after].filter(([a, paths]) => match(a.mnemonic) || match(a.owner) || paths.some(match))}
            {@const inputs = connections.inputs.filter(match)}
            <div class="collection">
              <input type="search" class="input" placeholder="Filter inputs and consumers" aria-label="Filter inputs and consumers" bind:value={filter}/>
              <div class="scroll path-list">
                {#if !inputs.length && !consumers.length}
                  <p class="dim">{filter ? "No matching connections." : "No inputs or consumers in the loaded actions."}</p>
                {/if}
                {#each consumers as [action, paths]}
                  <button class="plain row other" disabled={!!busy} onclick={() => inspect(action)}>
                    <span class="dim no-shrink">Used by</span><strong class="mono">{action.mnemonic}</strong>
                    <span class="mono truncate" title={paths.join("\n")}>{fileName(paths[0])}{paths.length > 1 ? " +" + (paths.length - 1) : ""}</span>
                    <span class="mono dim push">{action.owner}</span>
                  </button>
                {/each}
                {#each inputs as path}
                  <button class="plain row other" title={path} disabled={!!busy} onclick={() => chooseFile(path)}>
                    <span class="dim">Input</span><span class="mono truncate">{shortOutputPath(path)}</span>
                    <span class="mono dim push">{graph.producers.get(path)?.mnemonic ?? (graph.isSource(path) ? "Source" : "")}</span>
                  </button>
                {/each}
                {#if connections.inputsTruncated}<p class="dim">Partial inputs · {connections.inputs.length} loaded</p>{/if}
              </div>
            </div>
          {/if}
          {#if selected && panel === "details"}
            {#key selected}
              <div class="scroll inspect" role="region" aria-label="Node details">
                {#if typeof selected === "string"}
                  {@const file = selected}
                  <div class="row wrap">
                    <code class="breakable">{file}</code>
                    <CopyButton text={file} label="Copy file path"/>
                    {#if graph.isSource(file) && !file.startsWith("external/")}
                      <button class="plain table-link" onclick={() => onsource(file)}>Check change impact</button>
                    {/if}
                  </div>
                  {#if current}
                    {@const producer = current}
                    <div class="row wrap">
                      <span class="dim">Produced by</span>
                      <button class="plain table-link" onclick={() => inspect(producer)}>{producer.mnemonic}</button>
                    </div>
                  {/if}
                  {#if graph.consumers.has(file)}
                    <div class="row wrap">
                      <span class="dim">Used by</span>
                      {#each graph.consumers.get(file) ?? [] as consumer}
                        <button class="plain table-link" title={consumer.output} onclick={() => inspect(consumer)}>{consumer.mnemonic}</button>
                      {/each}
                    </div>
                  {/if}
                {:else}
                  <ActionDetails action={selected} showOwner={true} oninputclick={chooseFile}/>
                {/if}
              </div>
            {/key}
          {/if}
        </div>
      </div>
    {:else if busy}
      <p class="dim" role="status">{busy}</p>
    {:else if !error}
      <p class="dim" role="status">
        {#if focus}
          No match in the loaded actions.
        {:else if graph.actions.length}
          No default outputs reported. <button class="plain table-link" onclick={() => toggle("actions")}>Browse loaded actions</button>
        {:else}
          No default outputs or actions reported for this target.
        {/if}
      </p>
    {/if}
    {#if !busy && !room}
      <p class="dim">Reached the limit of {maxExtra} additional actions. <button class="plain table-link" onclick={() => show(null)}>Clear loaded dependencies</button></p>
    {:else if plan.actions?.truncated || partial}
      <p class="dim">Only part of the action graph is available. Choose an output to trace its producer.</p>
    {/if}
  {/if}
</div>

<style>
  .plan { font-size: 12px; }
  .product { min-width: 0; max-width: 100%; gap: 7px; min-height: 28px; }
  .product .mono { font-weight: 600; }
  .product :global(svg) { color: var(--primary); flex-shrink: 0; }
  .product .dim { white-space: nowrap; }
  .count:not([aria-expanded=true]), .product { color: var(--foreground); }
  .plain:enabled:hover { color: var(--primary); }
  .collection { padding: 6px; background: var(--surface-code); margin-bottom: 10px; }
  .collection .input { font-size: 12px; width: 100%; }
  .collection p { margin: 6px; }
  .path-list { max-height: 210px; }
  .other { padding: 6px 8px; width: 100%; }
  .other .push { white-space: nowrap; }
  .listed span:first-child { width: min(40%,200px); flex-shrink: 0; }
  .edge-list { max-height: 230px; padding: 6px; margin-bottom: 12px; background: var(--surface-code); }
  .edge { padding: 4px 6px; }
  .edge > :first-child { width: min(22%, 140px); flex-shrink: 0; }
  .edge .push { max-width: 42%; }
  .edge:hover, .other:hover { background: var(--hover); }
  .graph-tools { margin-bottom: 10px; }
  .search { width: 48px; min-height: 28px; border-bottom: 1px solid transparent; }
  .search:focus-within, .searching { width: min(100%, 305px); border-color: var(--primary); color: var(--primary); }
  .search input { min-width: 0; flex: 1; background: none; padding: 3px 0; border: 0; outline: 0; color: var(--foreground); }
  .search label { min-height: 28px; cursor: text; }
  .search input::placeholder { color: var(--muted-foreground); }
  .search:not(:focus-within) input:placeholder-shown { text-align: right; }
  .search input:placeholder-shown::-webkit-search-cancel-button { display: none; }
  .chosen { max-width: 55%; color: var(--primary); }
  .graph-area {
    --graph-height: clamp(338px, 100dvh - 376px, 520px);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    overflow-anchor: none;
  }
  .graph-info { min-width: 0; background: var(--surface-panel); }
  .inspecting .graph-info {
    display: flex;
    flex-direction: column;
    height: clamp(180px, 28dvh + 38px, 260px);
    overflow: auto;
  }
  .inspecting .collection { min-height: 0; display: flex; flex-direction: column; gap: 4px; }
  .inspecting .collection .input { flex: none; }
  .graph-info .collection { margin-bottom: 0; }
  .context {
    padding: 3px 12px;
    flex: none;
    min-height: 37px;
    gap: 5px 16px;
    border-top: var(--divider);
    background: var(--surface-panel);
    color: var(--muted-foreground);
  }
  .explanation { min-width: 0; flex-wrap: wrap; gap: 4px 7px; }
  .explanation strong { max-width: 220px; color: var(--foreground); font-weight: 500; }
  .inspect { flex: 1; padding: 12px; background: var(--surface-code); }
  .inspect :global(.action-details) { margin: 0; padding: 0; border: 0; }
  .inspect :global(.action-command) { max-height: min(120px, 16vh); }
  @container (660px <= width < 880px) {
    .inspect :global(.action-details) {
      display: grid;
      grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
      grid-template-rows: auto 1fr;
      column-gap: 24px;
    }
    .inspect :global(.action-section:first-child) { grid-row: span 3; }
    .inspect :global(.action-section:not(:first-child)) { grid-column: 2; }
    .inspect :global(.action-details > p) { grid-column: 1 / -1; }
  }
  @container (min-width: 880px) {
    .graph-area.inspecting {
      --graph-height: clamp(350px, 100dvh - 338px, 560px);
      grid-template-columns: minmax(0, 1fr) clamp(332px, 37%, 396px);
    }
    .inspecting .graph-info {
      height: var(--graph-height);
      border-block: var(--divider);
      border-left: 1px solid var(--border);
      background: var(--surface-code);
    }
    .inspecting .context { padding: 12px 14px 6px; border-top: 0; border-bottom: var(--divider); }
    .inspecting .context .push { margin-left: 0; }
    .inspecting .context .plan-disclosure { border-bottom: 2px solid transparent; }
    .inspecting .context .plan-disclosure[aria-expanded=true] { border-color: var(--primary); }
    .inspecting .context .plan-disclosure :global(svg) { display: none; }
    .inspecting .explanation { flex-basis: 100%; }
    .inspecting .explanation strong:first-child { color: var(--primary); font-weight: 600; }
    .inspecting .explanation strong { max-width: 100%; }
    .inspecting .path-list { max-height: none; }
    .inspecting .inspect { padding: 12px 14px; }
    .inspect :global(.action-command) { max-height: 9lh; }
    .inspect :global(.action-details > p) { white-space: normal; overflow-wrap: anywhere; }
    .inspect :global(.action-input) { white-space: normal; text-align: left; overflow-wrap: anywhere; max-width: 100%; }
    .inspecting .other .push { max-width: 35%; overflow: hidden; text-overflow: ellipsis; }
    .inspecting .other:has(strong) { flex-wrap: wrap; gap: 2px 8px; }
    .inspecting .other:has(strong) .push { flex-basis: 100%; max-width: 100%; }
  }
  .inspect > .row:not(:last-child) { margin-bottom: 8px; }
</style>
