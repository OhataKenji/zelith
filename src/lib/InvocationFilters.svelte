<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { MagnifyingGlass, SlidersHorizontal, X } from "phosphor-svelte";
  import { OUTCOMES, analyticsDateError, type DailyAnalytics } from "./analytics";
  import { COMMANDS } from "./commands";
  import { DEFAULT_FILTER, dateRange, invocationSort, type InvocationFilter } from "./invocation";

  let {
    value,
    onchange,
    history = false,
    active = true,
    workspace,
    workspaces = [],
  }: {
    value: InvocationFilter;
    onchange: (next: InvocationFilter) => void;
    history?: boolean;
    active?: boolean;
    workspace: string;
    workspaces?: DailyAnalytics["workspaces"];
  } = $props();
  const commands = ["build", "test", "run", "query", "cquery", "aquery"];
  let editingCommand = $state(false);
  const custom = $derived(value.cmd && value.cmd !== "*" && !commands.includes(value.cmd));
  type Dates = Pick<InvocationFilter, "start" | "end">;
  let draft = $state.raw<Dates | null>(null);
  const hasDates = $derived(Boolean(value.start || value.end));
  const dates = $derived(dateRange(value));
  const inputs = $derived(draft ? dateRange(draft) : dates);
  const error = $derived(analyticsDateError(inputs));

  function discardDrafts() {
    draft = null;
    editingCommand = false;
  }

  $effect(() => {
    if (!active) discardDrafts();
  });

  function editDate(key: keyof Dates, date: string) {
    const next = { start: value.start, end: value.end, ...draft, [key]: date || null };
    if (analyticsDateError(dateRange(next))) {
      draft = next;
      return;
    }
    patch(next);
  }

  function focusCommand(input: HTMLInputElement) {
    input.focus();
    input.select();
  }

  function finishCommand(input: HTMLInputElement) {
    const cmd = input.value.trim();
    editingCommand = false;
    if (/^[a-zA-Z0-9_-]{1,64}$/.test(cmd)) patch({ cmd });
  }

  let expanded = $state(false);
  let search = $derived(value.search ?? "");
  $effect(() => {
    if (search === (value.search ?? "")) return;
    const timer = setTimeout(() => patch({ search }), 150);
    return () => clearTimeout(timer);
  });

  let candidates = $state.raw<DailyAnalytics["workspaces"]>([]);
  let loading = $state(false);
  let loadError = $state(false);
  const options = $derived(history ? candidates : workspaces);
  // A Git-relative path can never be "/". The empty value means Unknown.
  const allRoots = "/";
  const rootLabel = $derived(value.rootRelpath === null ? undefined : value.rootRelpath || "Unknown");
  const roots = $derived.by(() => {
    const paths = new Set(options.map(w => w.rootRelpath ?? ""));
    // Keep restored selections visible while workspace options load.
    if (value.rootRelpath !== null) paths.add(value.rootRelpath);
    return [...paths].sort();
  });
  const period = $derived(dates.start === dates.end ? dates.start : dates.start + " – " + dates.end);
  const chips = $derived([
    { label: hasDates && period, clear: { start: null, end: null } },
    { label: value.cmd === "*" ? "All commands" : value.cmd, clear: { cmd: null } },
    { label: rootLabel && `Git-relative path: ${rootLabel}`, clear: { rootRelpath: null } },
    { label: value.workspace?.path, clear: { workspace: null } },
    { label: value.outcome && `Result: ${value.outcome}`, clear: { outcome: null } },
    { label: value.status !== "all" && `Status: ${value.status}`, clear: { status: "all" as const } },
    { label: value.commandArguments, clear: { commandArguments: null } },
    { label: value.minDurationMs && `≥ ${value.minDurationMs / 1000}s`, clear: { minDurationMs: undefined } },
  ].filter(chip => chip.label));

  function patch(fields: Partial<InvocationFilter>) {
    if ("start" in fields || "end" in fields) draft = null;
    if ("cmd" in fields) editingCommand = false;
    onchange({ ...value, ...(history && { search }), ...fields });
  }

  export function resetFilters(): void {
    discardDrafts();
    search = "";
    onchange(history && value.sort ? { ...DEFAULT_FILTER, sort: value.sort } : DEFAULT_FILTER);
  }

  async function toggle() {
    expanded = !expanded;
    if (!expanded) return discardDrafts();
    // A single-day query supplies every workspace even for an empty list.
    if (loading) return;
    loading = true;
    loadError = false;
    try {
      const today = dateRange(DEFAULT_FILTER).end;
      const data = await invoke<DailyAnalytics>(COMMANDS.getAnalytics, {
        workspace,
        filter: { start: today, end: today },
      });
      candidates = data.workspaces;
    } catch {
      loadError = true;
    } finally {
      loading = false;
    }
  }
</script>

{#snippet fields()}
  <div class="fields caption">
    <label>Start date<input class="field" type="date" aria-invalid={!!error} value={inputs.start}
      onchange={(e) => editDate("start", e.currentTarget.value)} /></label>
    <div class="date-end">
      <label>End date<input class="field" type="date" aria-invalid={!!error} value={inputs.end}
        onchange={(e) => editDate("end", e.currentTarget.value)} /></label>
      {#if hasDates || draft}
        <button type="button" class="plain clear-date" aria-label="Reset dates to last 30 days"
          title="Reset dates to last 30 days" onclick={() => patch({ start: null, end: null })}>×</button>
      {/if}
    </div>
    <label>Git-relative path<select title={rootLabel} class="field" value={value.rootRelpath ?? allRoots}
      onchange={(e) => patch({ rootRelpath: e.currentTarget.value === allRoots ? null : e.currentTarget.value })}>
      <option value={allRoots}>All paths</option>
      {#each roots as root}<option value={root}>{root || "Unknown"}</option>{/each}
    </select></label>
    {#if history}
      <label>Status
        <select class="field" value={value.outcome ? "result-" + value.outcome : value.status}
          onchange={(e) => {
            const status = e.currentTarget.value;
            if (status === "running") patch({ status, outcome: null, minDurationMs: undefined });
            else if (status === "failed") patch({ status, outcome: null });
            else patch({ status: "all", outcome: OUTCOMES.find(kind => "result-" + kind === status) ?? null });
          }}>
          <option value="all">All</option>
          <option value="running">Running</option>
          <option value="failed">Failed</option>
          <optgroup label="Recorded result">
            <option value="result-ok">Succeeded</option>
            <option value="result-failed">Build failed</option>
            <option value="result-interrupted">Interrupted</option>
            <option value="result-unknown">Unknown</option>
          </optgroup>
        </select>
      </label>
      <label>Duration (completed runs)
        <select class="field" disabled={value.status === "running"} value={value.minDurationMs ?? 0}
          onchange={(e) => patch({ minDurationMs: Number(e.currentTarget.value) || undefined })}>
          <option value={0}>Any duration</option>
          <option value={10000}>10s or longer</option>
          <option value={30000}>30s or longer</option>
          <option value={60000}>1m or longer</option>
        </select>
      </label>
    {/if}
    <label>Workspace <select title={value.workspace?.path} class="field" aria-label="Workspace path" value={value.workspace?.id ?? ""}
      onchange={(e) => patch({workspace:options.find(w => w.id === e.currentTarget.value) ?? null})}>
      <option value="">All workspaces</option>
      {#if value.workspace && !options.some(w => w.id === value.workspace?.id)}
        <option value={value.workspace.id}>{value.workspace.path}</option>
      {/if}
      {#each options as option (option.id)}
        <option value={option.id}>{option.path}</option>
      {/each}
    </select></label>
    <label>Command
      {#if editingCommand}
        <input class="field" placeholder="e.g. coverage" value={custom ? value.cmd : ""}
          maxlength="64" use:focusCommand
          onblur={(e) => finishCommand(e.currentTarget)}
          onkeydown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.preventDefault();
              e.currentTarget.value = "";
              e.currentTarget.blur();
            }
          }} />
      {:else}
        <select class="field" value={value.cmd ?? ""}
          onchange={(e) => {
            const cmd = e.currentTarget.value;
            if (cmd === "other:") editingCommand = true;
            else patch({ cmd: cmd || null });
          }}>
          <option value="">build / test / run</option>
          <option value="*">All commands</option>
          {#each commands as cmd}<option>{cmd}</option>{/each}
          {#if custom}<option>{value.cmd}</option>{/if}
          <option value="other:">Other…</option>
        </select>
      {/if}
    </label>
    {#if !history}
    <label>Result<select class="field" value={value.outcome ?? ""}
      onchange={(e) => patch({outcome:OUTCOMES.find(kind => kind === e.currentTarget.value) ?? null})}>
      <option value="">All</option>
      {#each OUTCOMES as kind}<option>{kind}</option>{/each}
    </select></label>
    {/if}
    <label class:wide={!history}>Command arguments<input class="field" placeholder="//app:server" value={value.commandArguments ?? ""}
      onchange={(e) => patch({commandArguments:e.currentTarget.value || null})} /></label>
  </div>
  {#if error}<p class="error caption" role="alert">{error}</p>{/if}
  {#if loadError}<p class="error caption" role="alert">Unable to load workspaces.</p>{/if}
{/snippet}

{#if history}
  <div class="filter-layout stack-spaced">
    <div class="split view-head">
      <h1 class="view-title">History</h1>
      <span class="caption">{hasDates ? period : "Last 30 days"}</span>
    </div>
    <div class="row wrap">
      <div class="grow search">
        <MagnifyingGlass size={15} />
        <input type="search" class="input" aria-label="Search invocations" placeholder="Search invocations…"
          bind:value={search}/>
      </div>
      <button type="button" class="button" aria-expanded={expanded} aria-controls="invocation-filters" onclick={toggle}>
        <SlidersHorizontal size={15}/> Filters{chips.length ? ` (${chips.length})` : ""}
      </button>
      <select class="field sort" aria-label="Sort invocations" value={invocationSort(value)}
        onchange={(e) => patch({ sort: e.currentTarget.value as InvocationFilter["sort"] })}>
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
        <option value="longest">Longest first</option>
        <option value="shortest">Shortest first</option>
      </select>
    </div>
    <div class="card panel" id="invocation-filters" hidden={!expanded}>{@render fields()}</div>
    {#if chips.length || value.search}
      <div class="row wrap">
        {#if !expanded}
          {#each chips as chip}
            <button type="button" class="button chip" onclick={() => patch(chip.clear)}>
              <span class="truncate">{chip.label}</span><X size={12}/>
            </button>
          {/each}
        {/if}
        <button type="button" class="plain table-link caption" onclick={resetFilters}>Clear all</button>
      </div>
    {/if}
  </div>
{:else}
  <div class="filter-layout">{@render fields()}</div>
{/if}

<style>
  .date-end {
    position: relative;
    min-width: 0;
  }
  .clear-date {
    position: absolute;
    top: -3px;
    right: 0;
    color: var(--muted-foreground);
    font-size: 14px;
    line-height: 18px;
    padding-inline: 4px;
  }
  .clear-date:hover {
    color: var(--foreground);
  }
  .filter-layout {
    container-type: inline-size;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 142px), 1fr));
    gap: 10px;
  }
  .wide {
    grid-column: 1/-1;
  }
  @container (min-width: 1054px) {
    .filter-layout .wide {
      grid-column: auto;
    }
  }
  @container (min-width: 446px) and (max-width: 1053px) {
    .fields {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  label {
    display: grid;
    gap: 5px;
    color: var(--muted-foreground);
    min-width: 0;
  }
  .field {
    width: 100%;
    min-width: 0;
  }
  .view-head { margin-bottom: 8px; }
  .sort { width: auto; height: 34px; }
  .search { position: relative; min-width: min(100%, 180px); }
  .search :global(svg) { position: absolute; inset: 10px auto auto 10px; color: var(--muted-foreground); }
  .search input { padding-left: 32px; }
  .panel { padding: 14px; }
  .chip, .button[aria-expanded=true] { background: var(--accent); color: var(--primary); }
  .chip { height: 26px; max-width: 100%; padding-inline: 8px; }
  @container (min-width: 680px) {
    .panel .fields { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
</style>
