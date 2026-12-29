<script lang="ts">
  import { CaretRight, Folder, Timer } from "phosphor-svelte";
  import ElapsedTime from "./ElapsedTime.svelte";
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

  let {
    rows,
    workspaceNames,
    filter,
    onselect,
    loading,
    unavailable,
    selected,
    onkeydown,
  }: {
    rows: InvocationRow[];
    workspaceNames: ReadonlyMap<string, string>;
    filter: InvocationFilter;
    onselect: (id: string) => void;
    loading: boolean;
    unavailable: boolean;
    selected: number;
    onkeydown: (event: KeyboardEvent & { currentTarget: HTMLButtonElement }) => void;
  } = $props();

  const grouped = $derived(!filter.start || filter.start !== filter.end);
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
</script>

{#if loading}<p role="status">Loading invocations…</p>{/if}
<ul class="timeline" aria-label="Invocation timeline" aria-busy={loading}>
  {#each rows as row, i (row.record.id)}
    {const { record, zelithOwnedInvocation } = $derived(row)}
    {const day = $derived(localDay(record.startedAt))}
    {const first = $derived(grouped && (!i || day !== localDay(rows[i - 1].record.startedAt)))}
    {const status = $derived(rowStatus(row))}
    {const duration = $derived(rowDuration(row))}
    {const workspace = $derived(record.workspace)}
    <li class={{ first }}>
      {#if first}
        <h2>{day ?? "Date not recorded"}</h2>
      {/if}
      <button
        type="button"
        class="selectable entry"
        aria-label={`${record.cmd ?? "Command not recorded"} ${record.commandArguments ?? record.id}: ${status.label}${workspace ? ` — ${workspace}` : ""}`}
        aria-current={row === rows[selected] ? "true" : undefined}
        data-list-row
        data-invocation-id={record.id}
        data-status={status.kind}
        {onkeydown}
        onclick={() => onselect(record.id)}
      >
        <span class="marker"><InvocationStatus {...status} compact /></span>
        <span class="mono breakable command-line">
          <strong>{record.cmd ?? "?"}</strong> {record.commandArguments ?? record.id}
        </span>
        <span class="row caption">
          {#if day && record.startedAt !== undefined}
            <time datetime={new Date(record.startedAt).toISOString()}>
              {#if !grouped}{date.format(record.startedAt)} ·{/if}{time.format(record.startedAt)}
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
            <ElapsedTime startedAt={zelithOwnedInvocation.startedAt} />
          {:else if duration >= 0}
            <span class="row dense"><Timer size={14} />{fmtMs(duration)}</span>
          {/if}
        </span>
      </button>
    </li>
  {:else}
    {#if !loading && !unavailable}<li class="panel-empty">{historyEmptyMessage(filter)}</li>{/if}
  {/each}
</ul>

<style>
  .timeline {
    font-variant-numeric: tabular-nums;
  }
  h2 {
    margin: 20px 0 3px;
    font-size: var(--text-base);
  }
  .entry {
    position: relative;
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 12px;
    padding: 13px 4px;
  }
  .entry[aria-current="true"] {
    color: var(--foreground);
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
    height: 19px;
  }
  .command-line {
    font-size: var(--text-base);
    letter-spacing: -0.03em;
  }
  .metadata {
    grid-column: 2 / -1;
    gap: 4px 12px;
  }
  @media (max-width: 640px) {
    .entry {
      gap: 4px 6px;
    }
    .command-line {
      font-size: var(--text-sm);
    }
  }
</style>
