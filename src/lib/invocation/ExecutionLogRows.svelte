<script lang="ts">
  import { lostCacheHit, spawnArguments } from "../invocation-diff";
  import type { ExecutionLogComparison, SpawnChange } from "../types";
  import ComparisonRow from "./ComparisonRow.svelte";

  let { result }: { result: ExecutionLogComparison } = $props();

  let lostOnly = $state(false);
  let expanded = $state.raw<SpawnChange | null>(null);
  const changes = $derived(lostOnly ? result.changes.filter(lostCacheHit) : result.changes);
</script>

{#snippet outcome(hit: boolean | null)}
  {#if hit === null}
    <span class="dim">Not in log</span>
  {:else if hit}
    <span class="positive">Cache hit</span>
  {:else}
    No cache hit
  {/if}
{/snippet}

<tr>
  <th scope="row">Changed spawns ({changes.length})</th>
  <td colspan="2">
    <label class="row">
      <input type="checkbox" bind:checked={lostOnly} />
      Only show cache hits lost in the current invocation
    </label>
    {#if result.skipped}
      <p class="caption flush">Skipped {result.skipped} {result.skipped === 1 ? "spawn" : "spawns"} without a unique output.</p>
    {/if}
  </td>
</tr>
{#each changes as change (change)}
  {const { mnemonic, target, output, inputs, leftArgs, rightArgs } = $derived(change)}
  {const open = $derived(expanded === change)}
  <tr>
    <th colspan="3">
      <div class="row wrap">
        <strong>{mnemonic}</strong>
        <code>{target}</code>
        <code class="caption">{output}</code>
      </div>
    </th>
  </tr>
  <tr>
    <th scope="row">
      {#if inputs.length || leftArgs.length || rightArgs.length}
        <button type="button" class="table-link" aria-expanded={open}
          aria-label="Changes for {output}" onclick={() => expanded = open ? null : change}>
          {open ? "▾" : "▸"} Changes
        </button>
      {:else}
        Result
      {/if}
    </th>
    <td>{@render outcome(change.leftHit)}</td>
    <td>{@render outcome(change.rightHit)}</td>
  </tr>
  {#if open}
    {#if leftArgs.length || rightArgs.length}
      <ComparisonRow row={spawnArguments(change)} />
    {/if}
    {#each inputs as input}
      <tr>
        <th scope="row">Input file<br /><code>{input.path}</code></th>
        <td><code>{input.left ?? "—"}</code></td>
        <td><code>{input.right ?? "—"}</code></td>
      </tr>
    {/each}
  {/if}
{:else}
  <tr><td colspan="3" class="dim">{lostOnly ? "No spawns match this filter." : "No changes in compared spawns."}</td></tr>
{/each}
<tr>
  <td colspan="3" class="caption">
    Zelith compares cache hits, arguments and regular input files. It skips directories, symlinks and runfiles.
  </td>
</tr>
