<script lang="ts">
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

  $effect(() => {
    if (names.length && !disabled && view.repos === null) onrepos();
  });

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
</script>

<h3 class="section-head">Module extensions</h3>
{#if view.repos && "error" in view.repos}
  <Notice tone="warning" onaction={disabled ? undefined : onrepos}>
    <code>bazel mod show_repo</code> failed.
    <NoticeDetails text={view.repos.error} />
  </Notice>
{:else if names.length && view.busy === "repos"}
  <p class="dim" role="status">Running <code>bazel mod show_repo</code>…</p>
{/if}
{#each usages as usage}
  <details open>
    <summary class="card mono">{usage.key}</summary>
    {#if usage.unexpanded !== undefined}
      <p class="mono dim">unexpanded: {usage.unexpanded}</p>
    {/if}
    {#if usage.used_repos?.length}
      <h4 class="mono">used_repos</h4>
      <ul class="list breakable">
        {#each usage.used_repos as name}
          {const repo = $derived(byName.get(name))}
          <li>
            {#if repo}
              <details>
                <summary class="mono">{name}</summary>
                <dl class="properties">
                  <dt>Apparent name</dt><dd class="mono">{repo.apparentName ?? "—"}</dd>
                  <dt>Repository rule</dt><dd class="mono">{repo.repoRuleName}</dd>
                  <dt>Canonical name</dt><dd class="mono">{repo.canonicalName}</dd>
                  {#if repo.repoRuleBzlLabel}
                    <dt>.bzl file</dt><dd class="mono">{repo.repoRuleBzlLabel}</dd>
                  {/if}
                </dl>
              </details>
            {:else}
              <span class="mono">{name}</span>
              {#if repo === null}<span class="dim">Multiple matches</span>{/if}
            {/if}
          </li>
        {/each}
      </ul>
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
  summary.card {
    padding: 10px 12px;
    overflow-wrap: anywhere;
  }
  li details {
    width: 100%;
    min-width: 0;
  }
  h4 {
    margin: 16px 0 8px;
  }
  details p {
    margin-top: 8px;
  }
  .properties {
    grid-template-columns: min(11em, 36%) 1fr;
    margin-top: 8px;
  }
  .properties > * {
    padding: 8px 12px;
  }
</style>
