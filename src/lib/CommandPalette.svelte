<script lang="ts">
  import { MagnifyingGlass } from "phosphor-svelte";
  import { isTauri } from "@tauri-apps/api/core";
  import { moveIndex, optionId } from "./search";
  import {
    invocationIdQuery,
    paletteRows,
    paletteItems,
    type PaletteAction,
    type PaletteGroup,
    type PaletteInput,
    type PaletteItem,
  } from "./palette";
  import type { Session } from "./session";
  import type { InvocationRecord } from "./types";

  let {
    open,
    query = $bindable(""),
    targetIndex,
    invocations,
    workspace,
    paletteInvocations,
    canRun,
    canRefresh,
    isMac,
    onselect,
    onclose,
  }: {
    open: boolean;
    query?: string;
    targetIndex: PaletteInput["targetIndex"];
    workspace: string;
    paletteInvocations: Session["paletteInvocations"];
    invocations: PaletteInput["invocations"];
    canRun: boolean;
    canRefresh: boolean;
    isMac: boolean;
    onselect: (action: PaletteAction) => void;
    onclose: () => void;
  } = $props();

  const listId = $props.id();
  const GROUP_LABELS: Record<PaletteGroup, string> = {
    commands: "Commands",
    targets: "Targets",
    invocations: "Invocations",
  };

  let dialog = $state<HTMLDialogElement>();
  let input = $state<HTMLInputElement>();
  const commands = $derived(query.trimStart().startsWith(">"));
  let activeIndex = $state(0);
  // A stationary cursor must not fight keyboard scrolling: pointermove only
  // claims the highlight when the pointer actually moved.
  let pointerX = -1;
  let pointerY = -1;

  // Recent rows and ID hits load independently. Each effect discards its
  // own stale replies when the workspace, query or dialog changes.
  type Result = { records: InvocationRecord[]; status: string };
  const recent = $state<Result>({ records: [], status: "" });
  const ids = $state<Result>({ records: [], status: "" });

  function loadInvocations(result: Result, fragment: string | null) {
    let stale = false;
    result.status = "Searching…";
    void paletteInvocations(workspace, fragment).then(
      (records) => {
        if (stale) return;
        result.records = records;
        result.status = "";
      },
      () => {
        if (!stale) result.status = "Could not search saved invocations";
      },
    );
    return () => {
      stale = true;
      result.records = [];
      result.status = "";
    };
  }

  $effect(() => {
    if (open && !commands) return loadInvocations(recent, null);
  });
  $effect(() => {
    const fragment = open && invocationIdQuery(query);
    if (fragment) return loadInvocations(ids, fragment);
  });

  const rows = $derived(paletteRows(invocations, recent.records));
  const items = $derived(
    open
      ? paletteItems({
          query,
          targetIndex,
          invocations: rows,
          idMatches: ids.records,
          canRun,
          canRefresh,
          isMac,
        })
      : [],
  );
  $effect(() => {
    void query;
    activeIndex = 0;
  });
  const activeIdx = $derived(moveIndex(activeIndex, 0, items.length));
  // Groups are contiguous in `items`; each option keeps its flat index so
  // aria-activedescendant and the highlight name the same row.
  const groups = $derived.by(() => {
    const result: Array<{
      group: PaletteGroup;
      items: Array<{ item: PaletteItem; index: number }>;
    }> = [];
    items.forEach((item, index) => {
      const last = result.at(-1);
      if (last !== undefined && last.group === item.group) {
        last.items.push({ item, index });
      } else {
        result.push({ group: item.group, items: [{ item, index }] });
      }
    });
    return result;
  });

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      activeIndex = 0;
      dialog.showModal();
      input?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  $effect(() => {
    if (!open || items.length === 0) return;
    document.getElementById(optionId(listId, activeIdx))?.scrollIntoView({ block: "nearest" });
  });

  function choose(item: PaletteItem) {
    onclose();
    onselect(item.action);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = moveIndex(activeIdx, event.key === "ArrowDown" ? 1 : -1, items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat && items[activeIdx]) choose(items[activeIdx]);
    }
  }

  function onOptionPointerMove(event: PointerEvent, index: number) {
    if (event.clientX === pointerX && event.clientY === pointerY) return;
    pointerX = event.clientX;
    pointerY = event.clientY;
    activeIndex = index;
  }
</script>

<dialog
  class="modal palette-modal"
  bind:this={dialog}
  aria-label="Command Palette"
  onclose={() => {
    // A queued close event can land after a rapid reopen; only a dialog that
    // is actually closed may ask the owner to clear the palette surface.
    if (!dialog?.open) onclose();
  }}
  onkeydown={(event) => {
    if (event.key === "Escape" && !event.isComposing) onclose();
  }}
  onclick={(event) => {
    if (event.target === dialog) onclose();
  }}
>
  <label class="palette-search">
    <MagnifyingGlass size={16} aria-hidden="true" />
    <input
      class="input"
      bind:this={input}
      type="text"
      aria-label={commands ? "Search commands" : "Search targets and invocations"}
      maxlength={512}
      placeholder="Search targets and invocations…"
      autocomplete="off"
      spellcheck="false"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={items.length > 0 ? optionId(listId, activeIdx) : undefined}
      bind:value={query}
      onkeydown={onKeydown}
    />
  </label>
  <div class="caption palette-hint">
    {commands ? "Remove > to search targets and invocations" : "Type > for commands"}
    {#if isTauri()}
      <kbd>{commands ? (isMac ? "⌘P" : "Ctrl+P") : isMac ? "⌘⇧P" : "Ctrl+Shift+P"}</kbd>
    {/if}
  </div>
  <div class="palette-results" id={listId} role="listbox" aria-label="Palette results">
    {#each groups as group (group.group)}
      <div class="palette-group" role="group" aria-labelledby="{listId}-label-{group.group}">
        <div class="menu-label" id="{listId}-label-{group.group}">
          {GROUP_LABELS[group.group]}
        </div>
        {#each group.items as entry (entry.item.id)}
          <button
            type="button"
            class="row menu-item"
            id={optionId(listId, entry.index)}
            role="option"
            aria-selected={entry.index === activeIdx}
            tabindex={-1}
            onpointermove={(event) => onOptionPointerMove(event, entry.index)}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => choose(entry.item)}
          >
            <span class="truncate mono">{entry.item.label}</span>
            {#if entry.item.detail !== undefined}
              <span class="menu-meta truncate">{entry.item.detail}</span>
            {/if}
            {#if
              entry.item.shortcut !== undefined && (isTauri() || entry.item.action.kind !== "page")
            }
              <kbd class="push no-shrink">{entry.item.shortcut}</kbd>
            {/if}
          </button>
        {/each}
      </div>
    {:else}
      <div class="caption palette-empty">{ids.status || recent.status || "No matches"}</div>
    {/each}
  </div>
</dialog>
