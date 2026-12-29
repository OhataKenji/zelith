<script lang="ts">
  import { CaretDown, CaretRight, FolderSimple, FolderOpen, Package } from "phosphor-svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { plainKey, rowKeydown } from "./focus";
  import { ancestorsOf, splitLabel, type DirNode } from "./model";
  import type { ExplorerSelection } from "./types";

  let {
    root,
    selection,
    onselect,
  }: {
    root: DirNode;
    selection: ExplorerSelection | null;
    onselect: (selection: ExplorerSelection) => void;
  } = $props();

  const expanded = new SvelteSet<string>();

  const treeId = $props.id();
  const rowId = (key: string) => `${treeId}-${encodeURIComponent(key)}`;

  function treeKeydown(
    event: KeyboardEvent & { currentTarget: HTMLButtonElement },
    parent: DirNode,
    dir?: DirNode,
  ) {
    const { key } = event;
    // Let the native button toggle grouping directories without moving focus to details.
    if (key === "Enter" && dir?.targets.length === 0) return;
    if (!["ArrowLeft", "ArrowRight"].includes(key)) return rowKeydown(event);
    if (!plainKey(event)) return;
    event.preventDefault();
    const right = key === "ArrowRight";
    if (dir && expanded.has(dir.path) !== right) {
      toggle(dir.path);
      return;
    }
    // Open folders list subfolders before targets.
    const keyToFocus = right ? dir?.dirs[0]?.path ?? dir?.targets[0]?.label : parent.path;
    if (keyToFocus) document.getElementById(rowId(keyToFocus))?.focus();
  }

  function toggle(dirPath: string) {
    if (!expanded.delete(dirPath)) expanded.add(dirPath);
  }

  function selectDir(dir: DirNode, pointer: boolean) {
    const selected = selection?.kind === "package" && selection.path === dir.path;
    if (!dir.targets.length || (pointer && selected)) {
      toggle(dir.path);
      return;
    }
    expanded.add(dir.path);
    onselect({ kind: "package", path: dir.path });
  }

  // A selection made anywhere — palette, history, or returning to the page —
  // restores the expanded ancestors: a target expands through its own
  // package so its leaves show, while a package expands only its ancestors
  // so a folder the user collapsed stays collapsed.
  $effect(() => {
    const paths =
      selection?.kind === "target" && selection.label.startsWith("//")
        ? ancestorsOf(splitLabel(selection.label).pkg)
        : selection?.kind === "package"
          ? ancestorsOf(selection.path).slice(0, -1)
          : [];
    for (const path of paths) {
      expanded.add(path);
    }
  });
</script>

{#snippet children(node: DirNode, depth: number)}
  {#each node.dirs as dir (dir.path)}
    {const open = $derived(expanded.has(dir.path))}
    {const isPackage = $derived(dir.targets.length > 0)}
    {const selected = $derived(isPackage && selection?.kind === "package" && selection.path === dir.path)}
    <div
      class="selectable row tree-row dir"
      style:padding-left="{8 + depth * 12}px"
    >
      <button
        type="button"
        class="plain row tree-caret"
        aria-label={open ? `Collapse //${dir.path}` : `Expand //${dir.path}`}
        aria-expanded={open}
        onclick={() => toggle(dir.path)}
      >
        {#if open}<CaretDown size={10} />{:else}<CaretRight size={10} />{/if}
      </button>
      <button
        type="button"
        class="grow plain row tree-body"
        id={rowId(dir.path)}
        data-list-row
        onkeydown={(event) => treeKeydown(event, node, dir)}
        aria-expanded={isPackage ? undefined : open}
        aria-current={selected ? "true" : undefined}
        title={`//${dir.path}`}
        onclick={(event) => selectDir(dir, event.detail > 0)}
      >
        {#if isPackage}
          <Package size={15} />
        {:else if open}
          <FolderOpen size={15} />
        {:else}
          <FolderSimple size={15} />
        {/if}
        <span class="truncate grow">{dir.name}</span>
        <small>{dir.count}</small>
      </button>
    </div>
    {#if open}{@render children(dir, depth + 1)}{/if}
  {/each}
  {#if node === root && root.targets.length}
    <button
      type="button"
      class="selectable row tree-row tree-body"
      data-list-row
      title="//"
      aria-current={selection?.kind === "package" && selection.path === "" ? "true" : undefined}
      onkeydown={rowKeydown}
      onclick={() => onselect({ kind: "package", path: "" })}
    >
      <Package size={15} /> <span class="grow">//</span><small>{root.targets.length}</small>
    </button>
  {/if}
  {#each node.targets as target (target.label)}
    {const isTarget = $derived(selection?.kind === "target" && selection.label === target.label)}
    <button
      type="button"
      class="selectable row tree-row target"
      id={rowId(target.label)}
      data-list-row
      onkeydown={(event) => treeKeydown(event, node)}
      aria-current={isTarget ? "true" : undefined}
      title={`${target.label} (${target.ruleClass})`}
      style:padding-left="{8 + depth * 12}px"
      onclick={() => onselect({ kind: "target", label: target.label })}
    >
      <span class="truncate grow"><span class="dim">:</span>{target.name}</span>
    </button>
  {/each}
{/snippet}

<div class="tree">
  {@render children(root, 0)}
</div>
