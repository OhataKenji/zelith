<script module lang="ts">
  import type { ExtensionUsage, ModuleRepo } from "./types";

  /** The record open in the third pane: an extension usage or a repository,
   * plus the row that owns it for focus restore. */
  export type ModuleRecordSelection = {
    item: ExtensionUsage | ModuleRepo;
    trigger: HTMLButtonElement;
  };
</script>

<script lang="ts">
  import { CaretRight } from "phosphor-svelte";
  import type { ModulesState } from "./modules";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";

  let { view, disabled, onrepos, selection = $bindable() }: {
    view: ModulesState;
    disabled: boolean;
    onrepos: () => void;
    selection: ModuleRecordSelection | null;
  } = $props();

  const usages = $derived(view.selected?.extensionUsages ?? []);
  const hasUsedRepos = $derived(usages.some((usage) => usage.used_repos?.length));

  $effect(() => {
    if (hasUsedRepos && !disabled && view.repos === null) onrepos();
  });
</script>

{#snippet recordRow(item: ExtensionUsage | ModuleRepo, label: string)}
  {const active = $derived(selection?.item === item)}
  <li>
    <button
      type="button"
      class={["selectable row mono", { selected: active }]}
      aria-pressed={active}
      onclick={({ currentTarget }) =>
        selection = active ? null : { item, trigger: currentTarget }}
    >
      <span class="grow">{label}</span>
      <CaretRight size={12} aria-hidden="true" />
    </button>
  </li>
{/snippet}

<section class="section">
  <h3 class="section-head">Module extensions</h3>
  <ul class="list breakable">
    {#each usages as usage}
      {@render recordRow(usage, usage.key)}
    {:else}
      <li class="dim">No module extensions.</li>
    {/each}
  </ul>
</section>
<section class="section">
  <h3 class="section-head">Repositories</h3>
  {#if view.repos && "error" in view.repos}
    <Notice tone="warning" onaction={disabled ? undefined : onrepos}>
      <code>bazel mod show_repo</code> failed.
      <NoticeDetails text={view.repos.error} />
    </Notice>
  {:else if view.busy === "repos"}
    <p class="dim" role="status">Running <code>bazel mod show_repo</code>…</p>
  {:else if view.repos === null}
    {#if !hasUsedRepos}
      <button type="button" class="button" {disabled} onclick={onrepos}>
        bazel mod show_repo
      </button>
    {/if}
  {:else}
    <ul class="list breakable">
      {#each view.repos as repo}
        {@render recordRow(repo, repo.apparentName ?? repo.canonicalName)}
      {:else}
        <li class="dim">No repositories.</li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .selectable {
    padding: 6px 8px;
  }
</style>
