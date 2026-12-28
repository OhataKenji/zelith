<script lang="ts">
  import { CaretRight } from "phosphor-svelte";
  import type { ModulesState } from "./modules";
  import type { ModuleRepo } from "./types";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";

  let { view, disabled, onrepos }: {
    view: ModulesState;
    disabled: boolean;
    onrepos: () => void;
  } = $props();

  const usages = $derived(view.selected?.extensionUsages ?? []);
  const names = $derived(usages.flatMap((usage) => usage.used_repos ?? []));

  // show_repo has no extension ID. Only match original names unique on both sides.
  const byName = $derived.by(() => {
    const matches = new Map<string, ModuleRepo | null>();
    if (!Array.isArray(view.repos)) return matches;
    for (const repo of view.repos) {
      const name = repo.originalName;
      matches.set(name, matches.has(name) ? null : repo);
    }
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) matches.set(name, null);
      seen.add(name);
    }
    return matches;
  });
  let selected = $state<string | null>(null);
  const current = $derived(byName.get(selected ?? names[0]));
</script>

<div class="split wrap section-head">
  <h3>Module extensions</h3>
  {#if names.length && view.repos === null && view.busy !== "repos"}
    <button type="button" class="button mono" {disabled} onclick={onrepos}>bazel mod show_repo</button>
  {/if}
</div>
{#if view.repos && "error" in view.repos}
  <Notice tone="warning" onaction={disabled ? undefined : onrepos}>
    <code>bazel mod show_repo</code> failed.
    <NoticeDetails text={view.repos.error} />
  </Notice>
{:else if view.busy === "repos"}
  <p class="dim" role="status">Running <code>bazel mod show_repo</code>…</p>
{/if}
{#each usages as usage}
  <details open>
    <summary class="custom-summary row card">
      <CaretRight class="chevron" size={14} aria-hidden="true" />
      <strong class="mono">{usage.key}</strong>
    </summary>
    {#if usage.unexpanded !== undefined}
      <p class="mono dim">unexpanded: {usage.unexpanded}</p>
    {/if}
    {#if usage.used_repos?.length}
      <h4 class="mono">used_repos</h4>
      {#if Array.isArray(view.repos)}
        <table class="lens-table" aria-label="used_repos {usage.key}">
          <thead><tr><th>Original name</th><th>Apparent name</th><th>Repository rule</th></tr></thead>
          <tbody class="mono breakable">
            {#each usage.used_repos as name}
              {const repo = $derived(byName.get(name))}
              <tr
                class={{ selected: !!repo && current === repo, selectable: !!repo }}
                onclick={() => {
                  if (repo) selected = name;
                }}
              >
                <td>
                  {#if repo}
                    <button
                      type="button"
                      class="table-link mono"
                      aria-pressed={current === repo}
                      onclick={() => (selected = name)}>{name}</button
                    >
                  {:else}
                    {name}
                  {/if}
                </td>
                {#if repo === null}
                  <td colspan="2" class="dim">Multiple matches</td>
                {:else}
                  <td>{repo?.apparentName ?? "—"}</td>
                  <td>{repo?.repoRuleName ?? "—"}</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
        {#if current && usage.used_repos.includes(current.originalName)}
          <dl class="properties">
            <dt>Canonical name</dt><dd class="mono">{current.canonicalName}</dd>
            {#if current.repoRuleBzlLabel}
              <dt>.bzl file</dt><dd class="mono">{current.repoRuleBzlLabel}</dd>
            {/if}
          </dl>
        {/if}
      {:else}
        <ul class="list mono breakable">
          {#each usage.used_repos as name}<li>{name}</li>{/each}
        </ul>
      {/if}
    {/if}
    {#if usage.unused_repos?.length}
      <h4 class="mono">unused_repos</h4>
      <ul class="list mono breakable">
        {#each usage.unused_repos as name}<li>{name}</li>{/each}
      </ul>
    {/if}
  </details>
{:else}
  <p class="dim">No module extensions.</p>
{/each}

<style>
  details + details {
    margin-top: 16px;
  }
  summary {
    gap: 12px;
    padding: 10px 12px;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  details[open] > summary :global(.chevron) {
    transform: rotate(90deg);
  }
  h4 {
    margin: 16px 0 8px;
  }
  details p {
    margin-top: 8px;
  }
  .properties {
    grid-template-columns: 11em 1fr;
    margin-top: 12px;
    font-size: 13px;
  }
  .properties > * {
    padding: 8px 12px;
  }
  @media (max-width: 960px) {
    .lens-table :is(th, td) {
      padding-inline: 5px;
    }
    .properties {
      display: block;
    }
    .properties dt {
      padding: 4px 0 0;
      border: 0;
    }
    .properties dd {
      padding: 2px 0 8px;
    }
  }
</style>
