<script lang="ts">
  import type { Snippet } from "svelte";
  import { CalendarBlank, Folder, Timer } from "phosphor-svelte";
  import type { BazelCommand, InvocationRecord, ZelithOwnedInvocation } from "./types";
  import { fmtMs } from "./analytics";
  import { rerunArgs, rowDuration, type InvocationStatus as Status } from "./invocation";
  import InvocationStatus from "./InvocationStatus.svelte";

  let {
    record,
    status,
    zelithOwnedInvocation,
    canRerun = false,
    onstop,
    onrerun,
    children,
  }: {
    record: InvocationRecord;
    status: Status;
    zelithOwnedInvocation?: ZelithOwnedInvocation;
    canRerun?: boolean;
    onstop: (id: string) => void;
    onrerun?: (cmd: BazelCommand, pattern: string) => void;
    children?: Snippet;
  } = $props();

  const rerun = $derived(rerunArgs(record));
  const rerunDisabled = $derived(!rerun || !canRerun);
  const titleText = $derived(`${record.cmd ? `${record.cmd} ` : ""}${record.commandArguments ?? record.id}`);
  const started = $derived(new Date(zelithOwnedInvocation?.startedAt ?? record.startedAt ?? NaN));
  const duration = $derived(rowDuration({ record }));
  let now = $state(Date.now());
  $effect(() => {
    if (!zelithOwnedInvocation) return;
    const timer = setInterval(() => now = Date.now(), 1000);
    return () => clearInterval(timer);
  });
</script>

<div class="stack no-shrink invocation-header">
  <div class="row invocation-head-row">
    <InvocationStatus {...status} />
    <h1 class="truncate invocation-title" title={titleText}>{titleText}</h1>
    <div class="row no-shrink push">
      {#if zelithOwnedInvocation?.stoppable}
        <button
          type="button"
          class="button button-danger icon-button"
          disabled={zelithOwnedInvocation.stopping}
          title={zelithOwnedInvocation.stopping ? "Stopping…" : "Stop"}
          aria-label={`${zelithOwnedInvocation.stopping ? "Stopping" : "Stop"} in ${zelithOwnedInvocation.workspace}`}
          onclick={() => onstop(zelithOwnedInvocation.id)}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1" y="1" width="8" height="8" rx="1.2" fill="currentColor" />
          </svg>
        </button>
      {:else if !zelithOwnedInvocation && onrerun}
        <button
          type="button"
          class="button button-primary"
          disabled={rerunDisabled}
          onclick={() => rerun && onrerun(rerun.cmd, rerun.pattern)}
        >
          Re-run…
        </button>
      {/if}
    </div>
  </div>
  <div class="row wrap caption metadata">
    <span class="result" class:success={status.kind === "succeeded"} class:failed={status.kind === "failed"}>{status.label.slice(2)}</span>
    {#if zelithOwnedInvocation}
      <span class="row dense"><Timer size={14} />{fmtMs(Math.max(0, now - zelithOwnedInvocation.startedAt))} elapsed</span>
      <p class="flush invocation-owner">Workspace {zelithOwnedInvocation.workspace}</p>
    {:else}
      {#if duration >= 0}
        <span class="row dense"><Timer size={14} />{fmtMs(duration)}</span>
      {/if}
      {#if record.workspace}
        <span class="row dense" title={record.workspace}><Folder size={14} />{record.workspace.split("/").at(-1) || record.workspace}</span>
      {/if}
    {/if}
    {#if Number.isFinite(started.getTime())}
      <time class="row dense" datetime={started.toISOString()}>
        <CalendarBlank size={14} />{started.toLocaleString()}
      </time>
    {/if}
  </div>
  {@render children?.()}
</div>

<style>
  .metadata {
    gap: 4px 14px;
    margin-bottom: 8px;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .result {
    text-transform: capitalize;
    font-weight: 500;
  }
</style>
