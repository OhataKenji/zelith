<script lang="ts">
  import { sectionData, sectionMessage, sectionNoticeTone } from "../invocation";
  import Notice from "../Notice.svelte";
  import type { Artifacts, Section } from "../types";
  import ArtifactFiles from "./ArtifactFiles.svelte";
  import { artifactPath, groupPaths } from "./artifacts";

  let { section }: { section: Section<Artifacts> | undefined } = $props();
  const data = $derived(sectionData(section));
  const sets = $derived(new Map(data?.namedSetOfFiles.map((set) => [set.id, set])));
  let open = $state<boolean[]>([]);
</script>

{#if section && section.status !== "ok"}
  <Notice tone={sectionNoticeTone(section)}>{sectionMessage(section)}</Notice>
{/if}

{#if data?.targets.length}
  <div class="card">
    {#each data.targets as target, i}
      <details class="breakable" bind:open={open[i]}>
        <summary>
          <code>{target.label}</code>
          {#if !target.ok}<span class="failed">Failed</span>{/if}
          {#if target.aspect}
            <div class="label">Aspect: <code>{target.aspect}</code></div>
          {/if}
          {#if open[i] && target.configuration}
            <div class="label">Configuration: <code>{target.configuration}</code></div>
          {/if}
        </summary>
        {#if open[i]}
          {#each target.outputGroup as group}
            {const result = $derived(groupPaths(group, sets))}
            <div class="caption">
              Output group <code>{group.name}</code>
              {#if group.incomplete}<span class="incomplete">Incomplete</span>{/if}
            </div>
            {#if result.missing.length}
              <div class="incomplete">
                Missing file sets: <code>{result.missing.join(", ")}</code>
              </div>
            {/if}
            <ArtifactFiles paths={result.paths} />
          {/each}
          {#if target.directoryOutput.length}
            <div class="caption">Directory outputs</div>
            <ArtifactFiles paths={target.directoryOutput.map(artifactPath)} />
          {/if}
        {/if}
      </details>
    {/each}
  </div>
{:else if section?.status === "ok"}
  <p class="panel-empty">No artifacts recorded.</p>
{/if}

<style>
  details {
    padding: 0 16px 0 32px;
  }

  details + details {
    border-top: var(--divider);
  }

  details[open] {
    padding-bottom: 12px;
  }

  summary {
    margin-left: -16px;
    padding: 12px 0;
  }

  .label {
    margin: 4px 0 0 16px;
  }

  .incomplete {
    color: var(--warning);
  }
</style>
