<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { fmtMs } from "./analytics";
  import { COMMANDS } from "./commands";
  import Notice from "./Notice.svelte";
  import type { CriticalPathStep, InvocationTiming, Target } from "./types";

  let {
    workspace,
    id,
    targets = [],
    onselecttarget,
  }: {
    workspace: string;
    id: string;
    targets?: readonly Target[];
    onselecttarget?: (label: string) => void;
  } = $props();

  const LABEL_RE = /(?:@@?[A-Za-z0-9_.+~-]*)?\/\/[^\s'")]+/;

  function stepTarget(step: CriticalPathStep): string | null {
    const raw = step.target ?? LABEL_RE.exec(step.name)?.[0];
    if (!raw) return null;
    const normalized = raw.replace(/^@@?\/\//, "//");
    return targets.some((t) => t.label === normalized) ? normalized : null;
  }

  // The parent keys this component by workspace+id; `attempt` only bumps on
  // manual retry, so prepare runs once per mount or retry.
  let attempt = $state(0);
  const viewer = $derived.by(() => {
    void attempt;
    return invoke<InvocationTiming>(COMMANDS.prepareInvocationTiming, { workspace, id });
  });
</script>

<div class="perfetto-view">
  {#await viewer}
    <p class="panel-empty" role="status">Loading timing viewer…</p>
  {:then timing}
    {#if timing.criticalPath.steps.length}
      <section class="critical-path" aria-label="Critical path">
        <header>
          <h3>Critical path</h3>
          <span>{fmtMs(timing.criticalPath.totalUs / 1000)}</span>
        </header>
        <ol>
          {#each timing.criticalPath.steps as step, index (`${index}:${step.name}`)}
            {@const targetLabel = onselecttarget ? stepTarget(step) : null}
            <li>
              {#if targetLabel && onselecttarget}
                <button
                  type="button"
                  title={`${step.name} — Open ${targetLabel}`}
                  onclick={() => onselecttarget(targetLabel)}
                >
                  <span class="cp-name">{step.name}</span>
                  <span class="cp-target">{targetLabel}</span>
                  <span class="cp-dur">{fmtMs(step.durationUs / 1000)}</span>
                </button>
              {:else}
                <div class="cp-row" title={step.name}>
                  <span class="cp-name">{step.name}</span>
                  <span class="cp-dur">{fmtMs(step.durationUs / 1000)}</span>
                </div>
              {/if}
            </li>
          {/each}
        </ol>
      </section>
    {/if}
    <iframe
      src={timing.url}
      sandbox="allow-scripts allow-same-origin"
      title="Invocation timing"
    ></iframe>
  {:catch error}
    <Notice tone="error" onaction={() => attempt++}>{String(error)}</Notice>
  {/await}
</div>

<style>
  .perfetto-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 480px;
    gap: 10px;
  }
  .critical-path {
    flex: 0 0 auto;
    margin-top: 10px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface-panel);
  }
  .critical-path header,
  .critical-path button,
  .cp-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 4px 6px;
  }
  .critical-path header {
    padding-top: 0;
  }
  .critical-path h3 {
    margin: 0;
    font: 600 11px var(--font-sans);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted-foreground);
  }
  .critical-path header span,
  .cp-dur {
    flex-shrink: 0;
    white-space: nowrap;
    font: 11px var(--mono);
    font-variant-numeric: tabular-nums;
    color: var(--muted-foreground);
  }
  .critical-path ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .critical-path button,
  .cp-row {
    width: 100%;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--foreground);
    font: 12px var(--font-sans);
    text-align: left;
  }
  .critical-path button {
    cursor: pointer;
  }
  .critical-path button:hover {
    background: var(--muted);
  }
  .critical-path button:focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: -2px;
  }
  .cp-name,
  .cp-target {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cp-name {
    min-width: 0;
    flex: 1;
  }
  .cp-target {
    flex-shrink: 0;
    max-width: 40%;
    font: 11px var(--mono);
    color: var(--primary);
  }
  iframe {
    flex: 1;
    width: 100%;
    border: 0;
    min-height: 360px;
  }
</style>
