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

  function onWindowPointerDown(event: PointerEvent) {
    if (details?.open && !details.contains(event.target as Node)) {
      details.open = false;
    }
  }

  function navigate(action: () => void) {
    if (details) details.open = false;
    action();
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onKeydown} />

{#snippet identity()}
  <FolderSimple size={16} class="ws-folder" aria-hidden="true" />
  <span class="ws-name">{displayName}</span>
{/snippet}

{#if onreturn}
  <button
    type="button"
    class="ws-switch ws-trigger"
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
      class="ws-trigger"
      aria-label="Switch workspace"
      title={workspace ?? "Switch workspace"}
    >
      {@render identity()}
      <CaretUpDown size={12} class="ws-caret" aria-hidden="true" />
    </summary>
    <div class="dd-menu ws-menu">
      {#if entries}
        {#await entries}
          <p class="dim ws-note">Loading workspaces…</p>
        {:then paths}
          {#each paths as path (path)}
            <button
              type="button"
              class="menu-item ws-entry"
              disabled={opening || path === workspace}
              aria-current={path === workspace ? "true" : undefined}
              title={path}
              onclick={() => navigate(() => onswitch(path))}
            >
              <span class="ws-entry-path">{path}</span>
              {#if path === workspace}<Check size={12} />{/if}
            </button>
          {/each}
          {#if paths.length === 0}
            <p class="dim ws-note">No recent workspaces.</p>
          {/if}
        {:catch error}
          <Notice tone="error" onaction={load}>{String(error)}</Notice>
        {/await}
      {/if}
      <div class="ws-footer">
        <button
          type="button"
          class="button button-ghost ws-open"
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
    min-width: 0;
    max-width: 240px;
    margin: 0 0 0 12px;
    flex: 0 1 auto;
  }

  .ws-trigger {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--hairline);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--foreground);
    font-size: 12.5px;
    font-weight: 500;
    text-align: left;
  }

  .ws-trigger:hover:not(:disabled) {
    background: var(--hover);
    border-color: var(--border);
  }

  summary.ws-trigger {
    width: 100%;
  }

  .ws-trigger :global(.ws-folder) {
    flex-shrink: 0;
    color: var(--muted-foreground);
  }

  .ws-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ws-trigger :global(.ws-caret) {
    flex-shrink: 0;
    color: var(--muted-foreground);
    font-size: 10px;
  }

  .ws-menu {
    width: min(420px, calc(100vw - 24px));
    max-height: min(70vh, 520px);
    overflow: auto;
  }

  .ws-menu .ws-entry {
    font: 12px var(--mono);
    white-space: normal;
  }

  .ws-entry[aria-current="true"] {
    opacity: 1;
  }

  .ws-entry-path {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .ws-entry[aria-current="true"] .ws-entry-path {
    color: var(--primary);
  }

  .ws-footer {
    margin-top: 4px;
    border-top: 1px solid var(--hairline);
    padding-top: 6px;
  }

  .ws-open {
    width: 100%;
  }

  .ws-note {
    margin: 0;
    padding: 4px 8px;
    font-size: 12px;
  }

  @media (max-width: 760px) {
    .ws-switch {
      margin: 0;
      max-width: 100%;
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
