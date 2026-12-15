<script lang="ts">
  import { FolderSimple, CaretRight } from "phosphor-svelte";
  import ActionPair from "./ActionPair.svelte";
  import type { packageContents } from "./model";
  import { isMacPlatform } from "./shortcuts";
  import { packageScopeNote } from "./target";
  import type { BazelCommand } from "./types";

  let {
    pkg,
    canRun = true,
    onfolder,
    onselect,
    onrun,
    onopenflags,
  }: {
    pkg: ReturnType<typeof packageContents>;
    canRun?: boolean;
    onfolder: (path: string) => void;
    onselect: (label: string) => void;
    onrun: (cmd: BazelCommand, pattern: string) => void;
    onopenflags: (cmd: BazelCommand, pattern: string) => void;
  } = $props();

  const ROW_CAP = 500;
  const isMac = isMacPlatform();
  const { targets, pattern, primaryCmd } = $derived(pkg);
</script>

<div class="split view-head">
  <div>
    <h1 class="view-title mono">{pattern}</h1>
    {#if targets.length > 0}
      <div class="view-meta">
        {targets.length} discovered {targets.length === 1 ? "target" : "targets"}
      </div>
      <p class="view-meta">{packageScopeNote(pattern)}</p>
    {:else}
      <p class="view-meta">No targets discovered directly at this path.</p>
    {/if}
  </div>
  {#if targets.length > 0}
    <ActionPair
      {primaryCmd}
      primaryLabel={primaryCmd === "test" ? "Test" : "Build"}
      target={pattern}
      disabled={!canRun}
      {onrun}
      {onopenflags}
    />
  {/if}
</div>

{#if targets.length === 0}
  <div class="package-folders">
    {#each pkg.dirs as dir (dir.path)}
      <button
        class="row card"
        type="button"
        title={`//${dir.path}`}
        onclick={() => onfolder(dir.path)}
      >
        <FolderSimple size={19} weight="duotone" />
        <span class="stack grow">
          <span class="truncate">{dir.name}</span>
          <span class="caption">{dir.count} {dir.count === 1 ? "target" : "targets"} in tree</span>
        </span>
        <CaretRight size={13} />
      </button>
    {/each}
  </div>
{:else}
  <table class="lens-table">
    <thead>
      <tr><th>Target</th><th>Rule</th></tr>
    </thead>
    <tbody>
      {#each targets.slice(0, ROW_CAP) as target (target.label)}
        <tr
          class="selectable"
          onclick={(e) => {
            if (!(e.target as HTMLElement).closest("button")) onselect(target.label);
          }}
        >
          <td class="mono">
            <button
              type="button"
              class="table-link mono"
              onclick={() => onselect(target.label)}
              >:{target.name}</button
            >
          </td>
          <td class="mono dim">{target.ruleClass}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
{#if targets.length > ROW_CAP}
  <p class="caption package-cap-note">
    Showing first {ROW_CAP} of {targets.length} targets — press {isMac ? "⌘K" : "Ctrl+K"} to find a target.
  </p>
{/if}
