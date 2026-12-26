<script lang="ts">
  import type { Snippet } from "svelte";
  import type { BazelCommand, InvocationRecord, ZelithOwnedInvocation } from "./types";
  import { rerunArgs, type InvocationStatus as Status } from "./invocation";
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
</script>

<div class="stack no-shrink invocation-header">
  <div class="row invocation-head-row">
    <InvocationStatus {...status} />
    <h1 class="truncate invocation-title" title={titleText}>{titleText}</h1>
    {#if zelithOwnedInvocation}<p class="flush no-shrink invocation-owner">Workspace {zelithOwnedInvocation.workspace}</p>{/if}
    <div class="row no-shrink" class:push={!zelithOwnedInvocation && onrerun}>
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
  {@render children?.()}
</div>
