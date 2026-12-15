<script lang="ts">
  import { Play } from "phosphor-svelte";
  import Button from "./ui/Button.svelte";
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
  <Button
    type="button"
    {disabled}
    onclick={() => onrun(primaryCmd, target)}
  >
    <Play size={13} weight="fill" />{primaryLabel}
  </Button>
  <details class="dd" bind:this={menu}>
    <summary class="custom-summary button button-ghost" aria-label="More actions">⋯</summary>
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
        <span>Run with flags…</span>
        <span class="menu-meta">{isMac ? "⌘⇧R" : "Ctrl+Shift+R"}</span>
      </button>
    </div>
  </details>
</div>
