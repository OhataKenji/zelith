<script lang="ts">
  import type { TargetActions } from "./types";
  import { shortOutputPath } from "./model";
  import { tick } from "svelte";
  import ActionDetails from "./ActionDetails.svelte";

  let {
    actions,
    error,
    oninputclick,
    showHeading = true,
    showOwner = false,
  }: {
    actions: TargetActions | null;
    error: string | null;
    oninputclick?: (path: string, owner: string) => void;
    showHeading?: boolean;
    showOwner?: boolean;
  } = $props();

  let open = $state<boolean[]>([]);
  let highlighted = $state<number | null>(null);
  const details: HTMLDetailsElement[] = [];

  $effect.pre(() => {
    void actions;
    open = [];
    highlighted = null;
  });

  async function trace(path: string, owner: string) {
    const producer = actions?.actions.findIndex((a) => a.outputs.includes(path)) ?? -1;
    if (producer < 0) {
      oninputclick?.(path, owner);
      return;
    }
    open[producer] = true;
    highlighted = producer;
    const row = details[producer];
    await tick();
    if (highlighted === producer && row?.isConnected) row.scrollIntoView({ block: "nearest" });
  }

</script>

<section class="target-actions">
  {#if showHeading}
    <h2 class="row">
      Actions{#if actions}
        <span class="dim"
          >{actions.actions.length}{actions.truncated ? "+" : ""}</span
        >{/if}
    </h2>
  {/if}
  {#if error}
    <p class="dim">Could not load actions: {error}</p>
  {:else if actions === null}
    <p class="dim">Loading actions…</p>
  {:else if actions.actions.length === 0}
    <p class="dim">None</p>
  {:else}
    {#key actions}
      <div class="stack">
        {#each actions.actions as action, index}
          {@const extraOutputs =
            action.outputs.length -
            (action.outputs.includes(action.output) ? 1 : 0)}
          <details
            bind:this={details[index]}
            bind:open={open[index]}
            class="action-item"
            class:highlighted={highlighted === index}
          >
            <summary class="row custom-summary action-summary">
              <span class="truncate action-mnemonic" title={action.mnemonic}
                >{action.mnemonic}</span
              >
              <span class="truncate action-output" title={action.output}
                >{shortOutputPath(action.output)}</span
              >
              {#if extraOutputs > 0}
                <span
                  class="no-shrink action-extra dim"
                  title="{extraOutputs} additional output{extraOutputs === 1
                    ? ''
                    : 's'}">+{extraOutputs}</span
                >
              {/if}
              {#if action.configuration?.isTool}
                <span class="badge action-exec" title="Tool configuration">exec</span>
              {/if}
            </summary>
            {#if open[index]}
              <ActionDetails {action} {showOwner} oninputclick={oninputclick ? trace : undefined} />
            {/if}
          </details>
        {/each}
      </div>
    {/key}
    {#if actions.truncated}
      <p class="dim">
        Showing first {actions.actions.length} actions; more actions not shown.
      </p>
    {/if}
  {/if}
</section>
