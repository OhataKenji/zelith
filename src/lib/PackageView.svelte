<script lang="ts">
  import { CaretDown, CaretRight } from "phosphor-svelte";
  import ActionPair from "./ActionPair.svelte";
  import Notice from "./Notice.svelte";
  import ProtoFields from "./ProtoFields.svelte";
  import type { PackageContents } from "./model";
  import type { BazelCommand, PackageTarget } from "./types";

  let {
    pkg,
    targets,
    error,
    canRun = true,
    onretry,
    onselect,
    onrun,
    onopenflags,
  }: {
    pkg: PackageContents;
    targets: PackageTarget[] | null;
    error: string | null;
    canRun?: boolean;
    onretry: () => void;
    onselect: (label: string) => void;
    onrun: (cmd: BazelCommand, pattern: string) => void;
    onopenflags: (cmd: BazelCommand, pattern: string) => void;
  } = $props();

  const types = [
    ["rule", "Rules"],
    ["sourceFile", "Source files"],
    ["generatedFile", "Generated files"],
    ["packageGroup", "Package groups"],
    ["environmentGroup", "Environment groups"],
  ] as const;
  const { path, pattern, primaryCmd } = $derived(pkg);
  const groups = $derived(
    types.map(([field, label]) => ({
      field,
      label,
      items: targets?.filter((target) => target[field]) ?? [],
    })),
  );
  let selected = $state(0);
  const group = $derived(groups[selected]);
  let expanded = $state<string | null>(null);

  function show(index: number) {
    selected = index;
    expanded = null;
  }

  function toggle(name: string) {
    expanded = expanded === name ? null : name;
  }
</script>

<div class="row view-head">
  <h1 class="view-title mono grow">//{path}</h1>
  <ActionPair
    {primaryCmd}
    primaryLabel={primaryCmd === "test" ? "Test" : "Build"}
    target={pattern}
    disabled={!canRun}
    {onrun}
    {onopenflags}
  />
</div>

{#if error}
  <Notice tone="error" onaction={onretry}>Could not load package targets: {error}</Notice>
{:else if targets === null}
  <p class="dim" role="status">Loading package targets…</p>
{:else}
  <div class="sub-switch" role="group" aria-label="Target type">
    {#each groups as { label, items }, index}
      <button type="button" aria-pressed={selected === index} onclick={() => show(index)}>
        {label} ({items.length})
      </button>
    {/each}
  </div>
  {const rules = $derived(group.field === "rule")}
  <table class="lens-table" aria-label={group.label}>
    <thead>
      <tr>
        <th>Target</th>
        {#if rules}<th>Rule class</th>{/if}
      </tr>
    </thead>
    <tbody>
      {#each group.items as item}
        {const target = $derived(item[group.field]!)}
        {const active = $derived(expanded === target.name)}
        <tr
          class="selectable"
          onclick={(e) => {
            if (!(e.target as Element).closest("button")) toggle(target.name);
          }}
        >
          <td>
            <div class="row">
              <button
                type="button"
                class="row table-link mono"
                aria-expanded={active}
                aria-label={rules ? `Fields for ${target.name}` : undefined}
                onclick={() => toggle(target.name)}
              >
                {#if active}<CaretDown size={12} />{:else}<CaretRight size={12} />{/if}
                {#if !rules}{target.name}{/if}
              </button>
              {#if rules}
                <button type="button" class="table-link mono" onclick={() => onselect(target.name)}>
                  {target.name}
                </button>
              {/if}
            </div>
          </td>
          {#if rules}<td class="mono dim">{item.rule?.ruleClass}</td>{/if}
        </tr>
        {#if active}
          <tr>
            <td colspan={rules ? 2 : 1} class="rule-info mono breakable">
              <ProtoFields fields={item} />
            </td>
          </tr>
        {/if}
      {:else}
        <tr>
          <td colspan={rules ? 2 : 1} class="dim">No {group.label.toLowerCase()} in //{path}.</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  .sub-switch {
    flex-wrap: wrap;
  }
  .lens-table {
    margin-block: 12px;
  }
  .table-link {
    max-width: 100%;
    text-align: left;
    gap: 6px;
  }
  .rule-info {
    background: var(--surface-code);
  }
</style>
