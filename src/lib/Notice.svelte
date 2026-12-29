<script lang="ts">
  import { Info, Warning, WarningCircle } from "phosphor-svelte";
  import type { Snippet } from "svelte";

  let {
    tone,
    id,
    announce = true,
    onaction,
    actionLabel = "Retry",
    children,
  }: {
    tone: "error" | "warning" | "info" | "neutral";
    id?: string;
    announce?: boolean;
    onaction?: () => void;
    actionLabel?: string;
    children: Snippet;
  } = $props();
</script>

<div
  {id}
  class="notice notice--{tone}"
  role={
    announce
      ? tone === "error"
        ? "alert"
        : tone === "warning" || tone === "info"
          ? "status"
          : undefined
      : undefined
  }
>
  {#if tone === "warning"}
    <Warning size={16} color="var(--warning)" aria-hidden="true" />
  {:else if tone === "error"}
    <WarningCircle size={16} color="var(--destructive)" aria-hidden="true" />
  {:else if tone === "info"}
    <Info size={16} color="var(--info)" aria-hidden="true" />
  {/if}
  <div class="notice-body">{@render children()}</div>
  {#if onaction}
    <button type="button" class="button button-sm" onclick={onaction}>{actionLabel}</button>
  {/if}
</div>
