<script lang="ts">
  import { onMount } from "svelte";
  import Notice from "./Notice.svelte";
  import { plainKey } from "./focus";
  import type { ExtensionUsage, ModuleRepo } from "./types";

  let {
    item,
    onclose,
    disabled,
    onextension,
  }: {
    item: ExtensionUsage | ModuleRepo;
    onclose: () => void;
    disabled: boolean;
    onextension: (key: string) => Promise<string> | undefined;
  } = $props();
  let pane: HTMLElement;

  const title = $derived("key" in item ? item.key : (item.apparentName ?? item.canonicalName));
  const isExtension = $derived("key" in item);
  // The keyed pane owns the promise. Closing or replacing it drops the reply.
  let output = $state.raw<Promise<string>>();
  $effect(() => {
    if ("key" in item && !disabled && !output) output = onextension(item.key);
  });

  onMount(() => pane.focus());

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && plainKey(event)) {
      event.preventDefault();
      onclose();
    }
  }
</script>

<aside
  class="stack inspector"
  aria-label={isExtension ? "Extension details" : "Repository details"}
  data-focus-region="content"
  tabindex="-1"
  bind:this={pane}
  onkeydowncapture={onKeydown}
>
  <header class="split view-head">
    <div>
      <h2 class={["view-title mono", { "extension-title": isExtension }]}>{title}</h2>
      <span class="dim">{isExtension ? "Module extension" : "Repository"}</span>
    </div>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label={isExtension ? "Close extension details" : "Close repository details"}
      onclick={onclose}
    >
      ✕
    </button>
  </header>
  {#if "key" in item}
    {#if !output}
      <p class="dim" role="status">Waiting for Bazel…</p>
    {:else}
      {#await output}
        <p class="dim" role="status">Running <code>bazel mod show_extension</code>…</p>
      {:then text}
        <pre class="code-block">{text}</pre>
      {:catch error}
        <Notice tone="warning" onaction={disabled ? undefined : () => (output = undefined)}>
          <code>bazel mod show_extension</code> failed. {String(error)}
        </Notice>
      {/await}
    {/if}
  {:else}
    <dl class="properties">
      {#if item.originalName}
        <dt>Original name</dt>
        <dd class="mono">{item.originalName}</dd>
      {/if}
      <dt>Apparent name</dt>
      <dd class="mono">{item.apparentName ?? "—"}</dd>
      <dt>Repository rule</dt>
      <dd class="mono">{item.repoRuleName}</dd>
      <dt>Canonical name</dt>
      <dd class="mono">{item.canonicalName}</dd>
      {#if item.repoRuleBzlLabel}
        <dt>.bzl file</dt>
        <dd class="mono">{item.repoRuleBzlLabel}</dd>
      {/if}
    </dl>
  {/if}
</aside>

<style>
  .extension-title {
    font-size: 15px;
  }
  .properties dt {
    padding-block: 12px 4px;
    border-bottom: none;
  }
  .properties dd {
    padding-bottom: 12px;
  }
</style>
