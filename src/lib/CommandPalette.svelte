<script lang="ts">
  import { isTauri } from "@tauri-apps/api/core";
  import { moveIndex, optionId } from "./search";
  import {
    invocationIdQuery,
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
    searchInvocationIds,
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
    searchInvocationIds: Session["searchInvocationIds"];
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

  let idMatches = $state.raw<InvocationRecord[]>([]);
  let searchStatus = $state("");
  $effect(() => {
    const fragment = open && invocationIdQuery(query);
    idMatches = [];
    searchStatus = "";
    if (!fragment) return;

    let stale = false;
    searchStatus = "Searching…";
    void searchInvocationIds(workspace, fragment).then(
      (records) => {
        if (stale) return;
        idMatches = records;
        searchStatus = "";
      },
      () => {
        if (!stale) searchStatus = "Could not search saved invocations";
      },
    );
    return () => {
      stale = true;
    };
  });

  const items = $derived(
    open ? paletteItems({ query, targetIndex, invocations, idMatches, canRun, canRefresh, isMac }) : [],
  );
  $effect(() => { void query; activeIndex = 0; });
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

  function chooseActive() {
    const item = items[activeIdx];
    if (item !== undefined) choose(item);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = moveIndex(activeIdx, event.key === "ArrowDown" ? 1 : -1, items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) chooseActive();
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
  aria-label={commands ? "Command Palette" : "Quick Open"}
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
  <input
    class="full palette-input"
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
  <div class="caption dim palette-hint">
    {commands ? "Remove > for Quick Open" : "Type > for commands"}
    {#if isTauri()}<kbd>{commands ? (isMac ? "⌘P" : "Ctrl+P") : (isMac ? "⌘⇧P" : "Ctrl+Shift+P")}</kbd>{/if}
  </div>
  <div class="palette-results" id={listId} role="listbox" aria-label="Palette results">
    {#each groups as group (group.group)}
      <div class="palette-group" role="group" aria-labelledby="{listId}-label-{group.group}">
        <div class="eyebrow palette-group-label" id="{listId}-label-{group.group}">
          {GROUP_LABELS[group.group]}
        </div>
        {#each group.items as entry (entry.item.id)}
          <button
            type="button"
            class="row menu-item palette-item"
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
              <span class="menu-meta">{entry.item.detail}</span>
            {/if}
            {#if entry.item.shortcut !== undefined && (isTauri() || entry.item.action.kind !== "page")}
              <kbd class="menu-meta">{entry.item.shortcut}</kbd>
            {/if}
          </button>
        {/each}
      </div>
    {:else}
      <div class="caption palette-empty">{searchStatus || "No matches"}</div>
    {/each}
  </div>
</dialog>
