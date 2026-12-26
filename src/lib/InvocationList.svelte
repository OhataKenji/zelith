<script lang="ts">
  import { CaretRight, Folder, Timer } from "phosphor-svelte";
  import InvocationStatus from "./InvocationStatus.svelte";
  import { fmtMs } from "./analytics";
  import {
    historyEmptyMessage,
    localDay,
    rowDuration,
    rowStatus,
    type InvocationFilter,
    type InvocationRow,
  } from "./invocation";

  let { rows, workspaceNames, filter, onselect, loading, unavailable, selectedId, onkeydown }: {
    rows: InvocationRow[];
    workspaceNames: ReadonlyMap<string, string>;
    filter: InvocationFilter;
    onselect: (id: string) => void;
    loading: boolean;
    unavailable: boolean;
    selectedId: string | null;
    onkeydown: (event: KeyboardEvent & { currentTarget: HTMLButtonElement }) => void;
  } = $props();

  const grouped = $derived(!filter.start || filter.start !== filter.end);
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const today = localDay(Date.now());
  const yesterday = new Date(Date.now());
  yesterday.setDate(yesterday.getDate() - 1);
  const previousDay = localDay(yesterday.getTime());
  let now = $state(Date.now());
  $effect(() => {
    if (!rows.some(row => row.zelithOwnedInvocation)) return;
    now = Date.now();
    const timer = setInterval(() => now = Date.now(), 1000);
    return () => clearInterval(timer);
  });
</script>

{#if loading}<p role="status">Loading invocations…</p>{/if}
<ul class="timeline" aria-label="Invocation timeline" aria-busy={loading}>
  {#each rows as row, i (row.record.id)}
    {@const { record, zelithOwnedInvocation } = row}
    {@const day = localDay(record.startedAt)}
    {@const first = grouped && (!i || day !== localDay(rows[i - 1].record.startedAt))}
    {@const status = rowStatus(row)}
    {@const result = status.label.slice(2)}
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
        aria-label={`${record.cmd ?? "Command not recorded"} ${record.commandArguments ?? record.id}: ${status.label}${workspace ? ` — ${workspace}` : ""}`}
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

<style>
  .timeline { font-variant-numeric: tabular-nums; }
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
    .entry { gap: 4px 6px; }
    .command-line { font-size: 13px; }
  }
</style>
