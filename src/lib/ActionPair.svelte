<script lang="ts">
  import { Play } from "phosphor-svelte";
  import { isMacPlatform } from "./shortcuts";
  import type { BazelCommand } from "./types";

  let {
    primaryCmd,
    primaryLabel,
    target,
    disabled = false,
    onrun,
    onopenflags,
  }: {
    primaryCmd: BazelCommand;
    primaryLabel: string;
    target: string;
    disabled?: boolean;
    onrun: (cmd: BazelCommand, pattern: string) => void;
    onopenflags: (cmd: BazelCommand, pattern: string) => void;
  } = $props();

  let menu = $state<HTMLDetailsElement>();
  const isMac = isMacPlatform();

  function close() {
    if (menu) menu.open = false;
  }

  function onWindowPointerDown(event: PointerEvent) {
    if (menu?.open && !menu.contains(event.target as Node)) close();
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<div class="action-pair">
  <button
    type="button"
    class="button button-primary"
    {disabled}
    onclick={() => onrun(primaryCmd, target)}
  >
    <Play size={13} weight="fill" />{primaryLabel}
  </button>
  <details class="dd" bind:this={menu}>
    <summary class="custom-summary button button-ghost icon-button" aria-label="More actions">
      ⋯
    </summary>
    <div class="stack dd-menu">
      {#if primaryCmd !== "build"}
        <button
          type="button"
          class="row menu-item"
          {disabled}
          onclick={() => {
            close();
            onrun("build", target);
          }}
        >
          Build
        </button>
      {/if}
      <button
        type="button"
        class="row menu-item"
        {disabled}
        onclick={() => {
          close();
          onopenflags(primaryCmd, target);
        }}
      >
        <span>Run with options…</span>
        <kbd class="push">{isMac ? "⌘⇧R" : "Ctrl+Shift+R"}</kbd>
      </button>
    </div>
  </details>
</div>
