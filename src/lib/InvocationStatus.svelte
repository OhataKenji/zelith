<script lang="ts">
  import { Check, X, Circle, ArrowClockwise, Stop } from "phosphor-svelte";
  import type { InvocationStatus } from "./invocation";

  let {
    kind,
    label,
    compact = false,
  }: InvocationStatus & { compact?: boolean } = $props();
  const size = $derived(compact ? 12 : 18);
</script>

<span
  class="invocation-status-icon"
  data-status={kind}
  class:compact
  aria-hidden="true"
  title={label}
>
  {#if kind === "succeeded"}<Check {size} />
  {:else if kind === "failed"}<X {size} />
  {:else if kind === "running"}<ArrowClockwise {size} />
  {:else if kind === "stopping" || kind === "interrupted"}<Stop {size} weight="fill" />
  {:else}<Circle {size} />{/if}
</span>

<style>

  [data-status="running"] :global(svg) {
    animation: spin 1.2s linear infinite;
  }

  @keyframes spin {

    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {

    [data-status="running"] :global(svg) {
      animation: none;
    }
  }

  .invocation-status-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border: 1.5px solid currentColor;
    border-radius: 50%;
    color: var(--muted-foreground);
  }

  [data-status="succeeded"] {
    color: var(--success);
  }

  [data-status="failed"] {
    color: var(--destructive);
  }

  [data-status="interrupted"], [data-status="stopping"] {
    color: var(--warning);
  }

  [data-status="running"] {
    color: var(--primary);
  }

  .compact {
    width: 19px;
    height: 19px;
  }
</style>
