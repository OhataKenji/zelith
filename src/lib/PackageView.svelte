<script lang="ts">
  import { CaretDown, CaretRight } from "phosphor-svelte";
  import ActionPair from "./ActionPair.svelte";
  import Notice from "./Notice.svelte";
  import ProtoFields from "./ProtoFields.svelte";
  import { displayLabel, shellQuote, type PackageContents } from "./model";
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

  const kinds = {
    RULE: "Rule",
    SOURCE_FILE: "Source file",
    GENERATED_FILE: "Generated file",
    PACKAGE_GROUP: "Package group",
    ENVIRONMENT_GROUP: "Environment group",
  };
  const pageSize = 500;
  const { path, pattern, primaryCmd } = $derived(pkg);
  const types = Object.keys(kinds) as PackageTarget["type"][];
  const groups = $derived(
    types.map((type) => ({
      type,
      items: targets?.filter((target) => target.type === type) ?? [],
    })),
  );
  let filter = $state<PackageTarget["type"] | null>(null);
  let expanded = $state<string | null>(null);
  let limit = $state(pageSize);
  const rows = $derived(
    (filter ? groups.find((group) => group.type === filter)?.items : targets) ?? [],
  );

  function show(type: PackageTarget["type"] | null) {
    filter = type;
    expanded = null;
    limit = pageSize;
  }

  function open(target: PackageTarget) {
    if (target.type === "RULE") onselect(target.name);
    else expanded = expanded === target.name ? null : target.name;
  }
</script>

<div class="row view-head">
  <div class="grow">
    <h1 class="view-title mono">//{path}</h1>
    <div class="view-meta mono">bazel query {shellQuote("//" + path + ":*")} --output=proto</div>
  </div>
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
    <button type="button" aria-pressed={filter === null} onclick={() => show(null)}>All ({targets.length})</button>
    {#each groups as { type, items }}
      {#if items.length}
        <button type="button" aria-pressed={filter === type} onclick={() => show(type)}>
          {kinds[type]}s ({items.length})
        </button>
      {/if}
    {/each}
  </div>
  <table class="lens-table">
    <thead>
      <tr><th>Target</th><th>Type</th><th>Rule class</th></tr>
    </thead>
    <tbody>
      {#each rows.slice(0, limit) as target (target.name)}
        {const rule = $derived(target.type === "RULE")}
        {const active = $derived(expanded === target.name)}
        <tr
          class="selectable"
          onclick={(e) => {
            if (!(e.target as Element).closest("button")) open(target);
          }}
        >
          <td>
            <button
              type="button"
              class="row table-link mono"
              aria-expanded={rule ? undefined : active}
              onclick={() => open(target)}
            >
              {#if !rule}
                {#if active}<CaretDown size={12} />{:else}<CaretRight size={12} />{/if}
              {/if}
              {displayLabel(target.name, path)}
            </button>
          </td>
          <td>{kinds[target.type]}</td>
          <td class="mono dim">{target.type === "RULE" ? target.rule_class : ""}</td>
        </tr>
        {#if active && target.type !== "RULE"}
          <tr><td colspan="3" class="rule-info mono breakable"><ProtoFields fields={target} /></td></tr>
        {/if}
      {:else}
        <tr><td colspan="3" class="dim">No targets in this package.</td></tr>
      {/each}
    </tbody>
  </table>
  {#if rows.length > limit}
    <button type="button" class="button" onclick={() => limit += pageSize}>Show more ({limit} of {rows.length})</button>
  {/if}
{/if}

<style>
  .lens-table {
    margin-block: 12px;
  }
  .table-link {
    max-width: 100%;
    text-align: left;
    gap: 6px;
  }
  .table-link:not([aria-expanded]) {
    padding-left: 18px;
  }
  .rule-info {
    background: var(--surface-code);
  }
</style>
