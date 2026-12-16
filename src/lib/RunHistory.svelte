<script lang="ts">
  import { fmtMs } from "./analytics";
  import { elapsedMs, invocationStatus } from "./invocation";
  import type { InvocationRecord } from "./types";
  import InvocationStatus from "./InvocationStatus.svelte";

  let { runs, onopen }: {
    runs: InvocationRecord[];
    onopen: (id: string) => void;
  } = $props();

  const latest = $derived(runs[0]);
  const duration = $derived(elapsedMs(latest));
  const peak = $derived(Math.max(1, ...runs.map((run) => elapsedMs(run) ?? 0)));

  function describe(run: InvocationRecord) {
    const when = run.startedAt === undefined ? "" : new Date(run.startedAt).toLocaleString();
    const ms = elapsedMs(run);
    return [when, invocationStatus(run).label, ms === null ? "" : fmtMs(ms)].filter(Boolean).join(" · ");
  }
</script>

<div class="row tight caption">
  {#if runs.length > 1}
    <div class="bars" role="group" aria-label="Recent durations, oldest first">
      {#each runs.toReversed() as run (run.id)}
        {@const ms = elapsedMs(run)}
        <button
          class="plain bar"
          title={describe(run)}
          aria-label={describe(run)}
          onclick={() => onopen(run.id)}
        >
          <span
            class:failed={run.exitCode !== 0}
            class:unknown={ms === null}
            style:height="{Math.max(3, (ms ?? 0) / peak * 22)}px"
          ></span>
        </button>
      {/each}
    </div>
  {/if}
  <button class="plain table-link row tight" title={describe(latest)} onclick={() => onopen(latest.id)}>
    <InvocationStatus {...invocationStatus(latest)} compact />
    {duration === null ? "Latest" : fmtMs(duration)}
  </button>
</div>

<style>
  .bars {
    display: flex;
    align-items: end;
    height: 26px;
  }
  .bar {
    display: flex;
    align-items: end;
    height: 100%;
    padding: 2px;
    border-radius: 3px;
  }
  .bar:hover {
    background: var(--input);
  }
  .bar span {
    width: 7px;
    border-radius: 2px;
    background: var(--primary);
  }
  .bar .failed { background: var(--destructive); }
  .bar .unknown { background: var(--muted-foreground); }
</style>
