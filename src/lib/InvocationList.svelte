<script lang="ts">
  import { CaretRight, Folder, Timer } from "phosphor-svelte";
  import InvocationStatus from "./InvocationStatus.svelte";
  import { fmtMs } from "./analytics";
  import {
    historyEmptyMessage,
    invocationSort,
    invocationSummary,
    invocationWorkspaceNames,
    localDay,
    rowDuration,
    rowStatus,
    type InvocationFilter,
    type InvocationRow,
  } from "./invocation";

  let { rows, filter, onselect, loading, unavailable, selectedId, onkeydown, range = $bindable(null) }: {
    rows: InvocationRow[];
    filter: InvocationFilter;
    onselect: (id: string) => void;
    loading: boolean;
    unavailable: boolean;
    selectedId: string | null;
    range?: { start: number; end: number } | null;
    onkeydown: (event: KeyboardEvent & { currentTarget: HTMLButtonElement }) => void;
  } = $props();

  const summary = $derived(invocationSummary(rows));
  const sort = $derived(invocationSort(filter));
  const grouped = $derived(sort === "newest" || sort === "oldest");
  const batch = 50;
  const selected = $derived(selectedId ? rows.findIndex(row => row.record.id === selectedId) : -1);
  const { start, end } = $derived.by(() => {
    if (range && range.start < rows.length &&
        (selected < 0 || (range.start <= selected && selected < range.end))) return range;
    // A palette lookup can land thousands of rows outside the expanded list.
    const start = selected < batch ? 0 : Math.min(selected - batch / 2, rows.length - batch);
    return { start, end: start + batch };
  });
  const visible = $derived(rows.slice(start, end));
  const workspaceNames = $derived(invocationWorkspaceNames(rows));
  const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const today = localDay(Date.now());
  const yesterday = new Date(Date.now());
  yesterday.setDate(yesterday.getDate() - 1);
  const previousDay = localDay(yesterday.getTime());
  let now = $state(Date.now());
  $effect(() => {
    if (!visible.some(row => row.zelithOwnedInvocation)) return;
    now = Date.now();
    const timer = setInterval(() => now = Date.now(), 1000);
    return () => clearInterval(timer);
  });
</script>

{#if loading}
  <p class="card summary pending caption" role="status">Loading invocations…</p>
{:else if !unavailable}
<dl class="card summary caption" aria-label="Filtered summary" aria-live="polite">
  <div><dt>Invocations</dt><dd>{rows.length.toLocaleString()}</dd></div>
  <div title="Succeeded builds divided by succeeded and failed builds">
    <dt>Success rate</dt>
    <dd class:high={summary.successRate !== null && summary.successRate >= 0.9}>
      {summary.successRate === null ? "—" : percent.format(summary.successRate)}
    </dd>
  </div>
  <div><dt>Median duration</dt><dd>{summary.medianMs === null ? "—" : fmtMs(summary.medianMs)}</dd></div>
  <div><dt>P95 duration</dt><dd>{summary.p95Ms === null ? "—" : fmtMs(summary.p95Ms)}</dd></div>
</dl>
{:else if rows.length}
  <p class="caption">Showing available rows only. Summary unavailable.</p>
{/if}

{#if start > 0}
  <button type="button" class="button button-ghost full" onclick={() => range = { start: Math.max(0, start - batch), end }}>
    Show previous
  </button>
{/if}
<ul class="timeline" aria-label="Invocation timeline" aria-busy={loading}>
  {#each visible as row, i (row.record.id)}
    {@const { record, zelithOwnedInvocation } = row}
    {@const day = localDay(record.startedAt)}
    {@const first = grouped && (!i || day !== localDay(visible[i - 1].record.startedAt))}
    {@const status = rowStatus(row)}
    {@const failed = status.kind === "failed" && record.failedTestCount}
    {@const result = failed ? `${failed} ${failed === 1 ? "test" : "tests"} failed` : status.label.slice(2)}
    {@const duration = rowDuration(row)}
    {@const workspace = record.workspace}
    <li class:first>
      {#if first}
        <h2 class="row">
          {#if day === today || day === previousDay}
            {day === today ? "Today" : "Yesterday"} <small class="caption">{date.format(record.startedAt)}</small>
          {:else}
            {day ?? "Date not recorded"}
          {/if}
        </h2>
      {/if}
      <button
        type="button"
        class="plain entry full"
        class:current={record.id === selectedId}
        aria-label={`${record.cmd ?? "Command not recorded"} ${record.commandArguments ?? record.id}: ${status.label}${failed ? `, ${result}` : ""}${workspace ? ` — ${workspace}` : ""}`}
        aria-current={record.id === selectedId ? "true" : undefined}
        data-list-row
        data-invocation-id={record.id}
        data-status={status.kind}
        {onkeydown}
        onclick={() => onselect(record.id)}
      >
        <span class="marker"><InvocationStatus {...status} compact /></span>
        <span class="mono breakable command-line"><strong>{record.cmd ?? "?"}</strong> {record.commandArguments ?? record.id}</span>
        <span class="row caption">
          {#if day && record.startedAt !== undefined}
            <time datetime={new Date(record.startedAt).toISOString()}>
              {#if !grouped}{date.format(record.startedAt)} · {/if}{time.format(record.startedAt)}
            </time>
          {:else}
            Time not recorded
          {/if}
          <CaretRight size={14} />
        </span>
        <span class="row wrap caption metadata">
          {#if workspace}
            <span class="row dense breakable" title={workspace}>
              <Folder size={14} />{workspaceNames.get(workspace)}
            </span>
          {/if}
          {#if zelithOwnedInvocation}
            <span class="row dense"><Timer size={14} />{fmtMs(Math.max(0, now - zelithOwnedInvocation.startedAt))} elapsed</span>
          {:else if duration >= 0}
            <span class="row dense"><Timer size={14} />{fmtMs(duration)}</span>
          {/if}
          <span class="result" aria-hidden="true">{result}</span>
        </span>
      </button>
    </li>
  {:else}
    {#if !loading && !unavailable}<li class="panel-empty">{historyEmptyMessage(filter)}</li>{/if}
  {/each}
</ul>
{#if end < rows.length}
  <button type="button" class="button button-ghost full" onclick={() => range = { start, end: end + batch }}>
    Show more
  </button>
{/if}

<style>
  .summary {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 18px 0;
    padding-block: 14px;
  }
  .summary > div {
    padding-inline: clamp(10px, 2vw, 28px);
  }
  .pending {
    display: flex;
    align-items: center;
    padding-inline: 24px;
    min-height: 78px;
  }
  .summary > div + div {
    border-left: var(--control-border);
  }
  .summary dd {
    margin: 2px 0 0;
    font-size: 22px;
    line-height: 1.3;
    letter-spacing: -0.03em;
    color: var(--foreground);
    font-weight: 600;
  }
  .summary .high {
    color: var(--primary);
  }
  .summary, .timeline {
    font-variant-numeric: tabular-nums;
  }
  h2 {
    margin: 20px 0 3px;
    font-size: 14px;
  }
  small {
    font-weight: normal;
  }
  .entry {
    position: relative;
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 12px;
    padding: 13px 4px;
    border-radius: var(--radius-md);
    --status: var(--muted-foreground);
  }
  .entry:hover {
    background: var(--hover);
  }
  .current {
    background: var(--accent);
  }
  li:has(+ li:not(.first)) .entry::before {
    content: "";
    position: absolute;
    top: 38px;
    bottom: -8px;
    left: 15px;
    border-left: var(--control-border);
  }
  li + li:not(.first) .entry::after {
    content: "";
    position: absolute;
    inset: 0 0 auto 40px;
    border-top: var(--divider);
  }
  .marker {
    display: grid;
    place-content: center;
    justify-self: center;
    align-self: start;
    width: 19px;
    height: 19px;
    border: 1.5px solid var(--status);
    border-radius: 50%;
  }
  [data-status="succeeded"] { --status: var(--success); }
  [data-status="failed"] { --status: var(--destructive); }
  [data-status="running"] { --status: var(--primary); }
  [data-status="interrupted"], [data-status="stopping"] { --status: var(--warning); }
  .command-line {
    font-size: 14px;
    letter-spacing: -0.03em;
  }
  .metadata {
    grid-column: 2 / -1;
    gap: 4px 12px;
  }
  .result {
    text-transform: capitalize;
  }
  .entry:not([data-status="succeeded"]) .result {
    color: var(--status);
  }
  @media (max-width: 640px) {
    .summary {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      row-gap: 10px;
    }
    .summary > div:nth-child(3) { border-left: 0; }
    .summary dd { font-size: 18px; }
    .entry { gap: 4px 6px; }
    .command-line { font-size: 13px; }
  }
</style>
