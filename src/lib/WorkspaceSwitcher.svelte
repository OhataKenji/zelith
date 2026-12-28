<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { ArrowUUpLeft, CaretUpDown, Check, FolderSimple } from "phosphor-svelte";
  import { COMMANDS } from "./commands";
  import Notice from "./Notice.svelte";

  let {
    workspace,
    opening,
    onswitch,
    onopennew,
    onreturn,
  }: {
    workspace: string | null;
    opening: boolean;
    onswitch: (path: string) => void;
    onopennew: () => void;
    onreturn?: () => void;
  } = $props();

  let details = $state<HTMLDetailsElement | undefined>(undefined);
  let summary = $state<HTMLElement | undefined>(undefined);
  let entries = $state.raw<Promise<string[]> | null>(null);

  const displayName = $derived(
    workspace?.split(/[\\/]/).filter(Boolean).at(-1) ?? "Zelith",
  );

  function load() {
    entries = invoke<string[]>(COMMANDS.listWorkspaces);
  }

  function onToggle() {
    if (details?.open) load();
  }

  function onKeydown(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.isComposing ||
      !details?.open ||
      !details.contains(document.activeElement)
    )
      return;
    event.preventDefault();
    details.open = false;
    summary?.focus();
  }

  function closeIfOutside(event: PointerEvent | FocusEvent) {
    if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
      details.open = false;
    }
  }

  function navigate(action: () => void) {
    if (details) details.open = false;
    action();
  }
</script>

<svelte:window onpointerdown={closeIfOutside} onfocusin={closeIfOutside} onkeydown={onKeydown} />

{#snippet identity()}
  <FolderSimple size={16} class="ws-folder" aria-hidden="true" />
  <span class="grow truncate">{displayName}</span>
{/snippet}

{#if onreturn}
  <button
    type="button"
    class="ws-switch button button-ghost ws-trigger"
    aria-label="Return to workspace"
    title="Return to workspace"
    disabled={opening}
    onclick={onreturn}
  >
    {@render identity()}
    <ArrowUUpLeft size={12} class="ws-caret" aria-hidden="true" />
  </button>
{:else}
  <details bind:this={details} class="dd ws-switch" ontoggle={onToggle}>
    <summary
      bind:this={summary}
      class="custom-summary button button-ghost full ws-trigger"
      aria-label="Switch workspace"
      title={workspace ?? "Switch workspace"}
    >
      {@render identity()}
      <CaretUpDown size={12} class="ws-caret" aria-hidden="true" />
    </summary>
    <!-- WebKit focuses the nearest focusable ancestor on button press. Keep
         focus inside the switcher until the button receives its click. -->
    <div class="stack dd-menu ws-menu" tabindex="-1">
      {#if entries}
        {#await entries}
          <p class="caption flush ws-note">Loading workspaces…</p>
        {:then paths}
          {#each paths as path (path)}
            <button
              type="button"
              class="row menu-item ws-entry"
              disabled={opening || path === workspace}
              aria-current={path === workspace ? "true" : undefined}
              title={path}
              onclick={() => navigate(() => onswitch(path))}
            >
              <span class="grow breakable">{path}</span>
              {#if path === workspace}<Check size={12} />{/if}
            </button>
          {/each}
          {#if paths.length === 0}
            <p class="caption flush ws-note">No recent workspaces.</p>
          {/if}
        {:catch error}
          <Notice tone="error" onaction={load}>{String(error)}</Notice>
        {/await}
      {/if}
      <div class="ws-footer">
        <button
          type="button"
          class="button button-ghost full ws-open"
          onclick={() => navigate(onopennew)}
          disabled={opening}
        >
          Open workspace…
        </button>
      </div>
    </div>
  </details>
{/if}

<style>
  .ws-switch {
    flex-shrink: 1;
    min-width: 0;
    max-width: 240px;
    margin: 0;
  }

  .ws-trigger {
    min-width: 0;
    padding-inline: 10px;
    text-align: left;
  }

  .ws-trigger:hover:not(:disabled) {
    background: var(--hover);
    border-color: var(--border);
  }

  .ws-trigger :global(svg) {
    color: var(--muted-foreground);
  }

  .ws-menu {
    width: min(420px, calc(100vw - 24px));
    max-height: min(70vh, 520px);
    overflow: auto;
  }

  .ws-menu .ws-entry {
    font-family: var(--mono);
  }

  .ws-entry[aria-current="true"] {
    opacity: 1;
    color: var(--primary);
  }

  .ws-footer {
    margin-top: 4px;
    border-top: var(--divider);
    padding-top: 6px;
  }

  .ws-note {
    padding: 4px 8px;
  }

  @media (max-width: 760px) {
    .ws-switch {
      position: static;
      max-width: 100%;
    }

    .ws-menu {
      left: 10px;
      top: 100%;
    }

    .ws-trigger {
      gap: 4px;
      padding-inline: 4px;
    }

    .ws-trigger :global(.ws-folder) {
      display: none;
    }
  }
</style>
