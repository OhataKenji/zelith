<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { SlidersHorizontal } from "phosphor-svelte";
  import { OUTCOMES, analyticsDateError, type DailyAnalytics } from "./analytics";
  import { COMMANDS } from "./commands";
  import { DEFAULT_FILTER, dateRange, type InvocationFilter } from "./invocation";

  let {
    value,
    onchange,
    compact = false,
    active = true,
    workspace,
    workspaces = [],
    hasRepository,
  }: {
    value: InvocationFilter;
    onchange: (next: InvocationFilter) => void;
    compact?: boolean;
    active?: boolean;
    workspace: string;
    workspaces?: DailyAnalytics["workspaces"];
    hasRepository: boolean;
  } = $props();
  const statuses = { all: "All", failed: "Failed", running: "Running" } as const;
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

  let panel = $state<HTMLDivElement>();
  let candidates = $state.raw<DailyAnalytics["workspaces"]>([]);
  let loading = $state(false);
  let loadError = $state(false);
  const options = $derived(compact ? candidates : workspaces);
  const selected = $derived(typeof value.workspace === "object" ? value.workspace : null);
  // Without an origin, the default scope is exactly the open workspace.
  const workspaceValue = $derived(!hasRepository && selected?.path === workspace
    ? "repository"
    : selected?.id ?? value.workspace);
  const defaultLabel = $derived(hasRepository ? "Current repository" : workspace);
  const workspaceLabel = $derived(selected?.path ?? (value.workspace === "all" ? "All workspaces" : defaultLabel));

  function selectWorkspace(id: string) {
    const choice = id === "all" || id === "repository" ? id : options.find(w => w.id === id);
    if (choice) patch({ workspace: choice });
  }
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
  const changes = $derived([
    hasDates,
    value.rootRelpath !== null,
    workspaceValue !== "repository",
    value.cmd !== null,
    value.outcome !== null,
    value.commandArguments !== null,
    value.status !== "all",
  ].filter(Boolean).length);
  const summary = $derived([
    period,
    value.cmd === "*" ? "All commands" : (value.cmd ?? "build / test / run"),
    rootLabel && `Git-relative path: ${rootLabel}`,
    workspaceLabel,
    value.outcome && `Result: ${value.outcome}`,
    value.status !== "all" && `Status: ${value.status}`,
    value.commandArguments,
  ].filter(Boolean).join(" · "));

  function patch(fields: Partial<InvocationFilter>) {
    if ("start" in fields || "end" in fields) draft = null;
    if ("cmd" in fields) editingCommand = false;
    // A recorded result and a live process status describe different stages.
    const next = { ...value, ...fields };
    if (fields.outcome) next.status = "all";
    if (fields.status && fields.status !== "all") next.outcome = null;
    onchange(next);
  }

  export function resetFilters(): void {
    patch(DEFAULT_FILTER);
  }

  async function open(button: HTMLButtonElement) {
    if (!panel) return;
    const rect = button.getBoundingClientRect();
    panel.showPopover();
    const left = Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8);
    const top = Math.min(rect.bottom + 6, window.innerHeight - panel.offsetHeight - 8);
    panel.style.left = Math.max(8, left) + "px";
    panel.style.top = Math.max(8, top) + "px";
    // A single-day query supplies the full workspace list even
    // when the list has only a few recent rows from one checkout.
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
    {#if compact}
      <label>Status
        <select class="field" value={value.status}
          onchange={(e) => patch({ status: e.currentTarget.value as InvocationFilter["status"] })}>
          {#each Object.entries(statuses) as [status, label]}
            <option value={status}>{label}</option>
          {/each}
        </select>
      </label>
    {/if}
    <label class:wide={compact}>Workspace <select title={workspaceLabel} class="field" aria-label="Workspace path" value={workspaceValue}
      onchange={(e) => selectWorkspace(e.currentTarget.value)}>
      <option value="all">All workspaces</option>
      <option value="repository">{defaultLabel}</option>
      {#if selected && workspaceValue !== "repository" && !options.some(w => w.id === selected?.id)}
        <option value={selected.id}>{selected.path}</option>
      {/if}
      {#each options as option (option.id)}
        {#if hasRepository || option.path !== workspace}
          <option value={option.id}>{option.path}</option>
        {/if}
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
    <label>Result<select class="field" value={value.outcome ?? ""}
      onchange={(e) => patch({outcome:OUTCOMES.find(kind => kind === e.currentTarget.value) ?? null})}>
      <option value="">All</option>
      {#each OUTCOMES as kind}<option>{kind}</option>{/each}
    </select></label>
    <label class="wide">Command arguments<input class="field" placeholder="//app:server" value={value.commandArguments ?? ""}
      onchange={(e) => patch({commandArguments:e.currentTarget.value || null})} /></label>
  </div>
  {#if error}<p class="error caption" role="alert">{error}</p>{/if}
  {#if loadError}<p class="error caption" role="alert">Unable to load workspaces.</p>{/if}
{/snippet}

{#if compact}
  <div class="split sidebar-head">
    <h1 class="view-title">Invocations</h1>
    <button
      type="button"
      class="button button-ghost trigger"
      class:changed={changes > 0}
      title={summary}
      onclick={(e) => open(e.currentTarget)}
    >
      <SlidersHorizontal size={14}/> Filters{changes ? ` (${changes})` : ""}
    </button>
  </div>
  <div popover="auto" bind:this={panel} class="panel" ontoggle={(e) => { if (e.newState === "closed") discardDrafts(); }}>
    {@render fields()}
    <div class="row actions">
      <button type="button" class="button button-ghost" onclick={resetFilters}>Reset filters</button>
      <button type="button" class="button button-primary" disabled={!!error} onclick={() => panel?.hidePopover()}>Done</button>
    </div>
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
  .panel {
    position: fixed;
    inset: auto;
    margin: 0;
    width: min(344px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    padding: 16px;
    border: var(--control-border);
    border-radius: var(--radius-md);
    color: var(--foreground);
    background: var(--surface-panel);
    box-shadow: 0 8px 30px #0003;
  }
  .actions {
    margin-top: 16px;
    justify-content: space-between;
  }
  .sidebar-head {
    padding: 6px 6px 6px 12px;
  }
  .trigger {
    height: 28px;
    padding-inline: 6px;
    gap: 4px;
    color: var(--muted-foreground);
  }
  .trigger.changed {
    color: var(--primary);
  }
  .trigger:hover {
    color: var(--foreground);
  }
</style>
