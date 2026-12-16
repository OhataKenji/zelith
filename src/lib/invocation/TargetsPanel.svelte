<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { COMMANDS } from "../commands";
  import CopyButton from "../CopyButton.svelte";
  import { reportedFiles } from "../reported-files";
  import type { Bep, OutputGroup, Section, TargetIndex } from "../types";
  import { sectionData, sectionMessage, sectionNoticeTone } from "../invocation";
  import LogPanel from "./LogPanel.svelte";
  import Notice from "../Notice.svelte";

  let {
    section,
    index = null,
    workspace = "",
    invocationId = "",
    canRerunTest,
    onselecttarget,
    onexplore,
    onreruntest,
  }: {
    section: Section<Bep> | undefined;
    index?: TargetIndex | null;
    workspace?: string;
    invocationId?: string;
    canRerunTest?: (pattern: string) => boolean;
    onexplore?: (label: string, file: string) => void;
    onselecttarget?: (label: string) => void;
    onreruntest?: (pattern: string) => void;
  } = $props();
  const bep = $derived(sectionData(section));
  const sets = $derived(new Map(bep?.fileSets?.map(set => [set.id,set])));
  const groups = $derived.by(() => {
    const byTarget = new Map<number, OutputGroup[]>();
    for (const group of bep?.outputGroups ?? []) {
      const existing = byTarget.get(group.target);
      if (existing) existing.push(group);
      else byTarget.set(group.target,[group]);
    }
    return byTarget;
  });
  let selected = $state.raw<OutputGroup | null>(null);
  const reported = $derived(selected && reportedFiles(selected,sets));
  let limit = $state(50);
  const labels = $derived(new Set((index?.targets ?? []).map((t) => t.label)));
  const stripMainRepo = (label: string) => (label.startsWith("@@//") ? label.slice(2) : label);
  const canReadLog = $derived(Boolean(workspace && invocationId));

  let openLabel = $state<string | null>(null);
  const logPromise = $derived(
    openLabel && canReadLog
      ? invoke<Section<string>>(COMMANDS.getTestLog, {
          workspace,
          id: invocationId,
          label: openLabel,
        })
      : null,
  );
</script>

{#snippet targetLabel(label: string)}
  {@const key = stripMainRepo(label)}
  {#if onselecttarget && labels.has(key)}
    <button type="button" class="table-link mono" onclick={() => onselecttarget?.(key)}
      >{label}</button
    >
  {:else}
    <code>{label}</code>
  {/if}
{/snippet}

{#if section && section.status !== "ok"}<Notice tone={sectionNoticeTone(section)}
    >{sectionMessage(section)}</Notice
  >{/if}

<h3 class="panel-subheading">Build results {#if bep}<span>{bep.targets.length}</span>{/if}</h3>
{#if bep}
  {#if bep.targets.length}
    <ul class="result-list">
      {#each bep.targets as target, i}
        <li>
          <span class:success={target.ok} class:failed={!target.ok}>{target.ok ? "✓" : "✗"}</span>
          <div class="grow wrap result-identity">
            {@render targetLabel(target.label)}
            {#if target.aspect}<div class="label result-context">Aspect: <code>{target.aspect}</code></div>{/if}
            {#if target.configuration}<div class="label result-context">Configuration: <code>{target.configuration}</code></div>{/if}
            {#each groups.get(i) ?? [] as group}
              <div class="result-context">
                <button class="table-link" aria-expanded={selected === group} onclick={() => {
                  limit = 50;
                  selected = selected === group ? null : group;
                }}>{selected === group ? "Hide" : "Show"} reported files · {group.name}</button>
                {#if selected === group && reported}
                  {@const label = stripMainRepo(target.label)}
                  {#if reported.incomplete}<p class="dim">This file list is incomplete.</p>{/if}
                  {#each reported.files.slice(0,limit) as file}
                    <div class="row wrap">
                      <code class="breakable">{file.path}</code>
                      {#if file.bytes > 0}<span class="label">{file.bytes.toLocaleString()} B</span>{/if}
                      <CopyButton text={file.path} label="Copy reported path" />
                      {#if onexplore && labels.has(label) && !target.aspect}
                        <button class="table-link" onclick={() => onexplore?.(label,file.path)}>Trace in current plan</button>
                      {/if}
                    </div>
                  {:else}
                    <p class="dim">No paths recorded in this group.</p>
                  {/each}
                  {#if reported.files.length > limit}
                    <button class="table-link" onclick={() => limit += 50}>Show more</button>
                  {/if}
                {/if}
              </div>
            {/each}
          </div>
          <span class="no-shrink label">{target.ok ? "Completed" : "Failed"}</span>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="panel-empty">No results recorded.</p>
  {/if}
{/if}

<h3 class="panel-subheading">Tests {#if bep}<span>{bep.tests.length}</span>{/if}</h3>
{#if bep}
  {#if bep.tests.length}
    <ul class="result-list test-result-list">
      {#each bep.tests as test}
        {@const pattern = stripMainRepo(test.label)}
        {@const disabled = canRerunTest ? !canRerunTest(pattern) : false}
        {@const isOpen = openLabel === test.label}
        <li>
          <div class="wrap test-row">
            <span class:success={test.status === "PASSED"} class:failed={test.status !== "PASSED"}
              >{test.status === "PASSED" ? "✓" : "✗"}</span
            >
            <div class="wrap result-identity">{@render targetLabel(test.label)}</div>
            {#if test.status !== "PASSED" && canReadLog}
              <button
                type="button"
                class="button button-ghost result-action"
                aria-expanded={isOpen}
                onclick={() => (openLabel = isOpen ? null : test.label)}
              >{isOpen ? "Hide log" : "View log"}</button>
            {/if}
            {#if onreruntest && test.status !== "PASSED"}
              <button
                type="button"
                class="button result-action"
                {disabled}
                aria-label={`Re-run ${test.label}`}
                onclick={() => onreruntest(pattern)}
              >
                Re-run…
              </button>
            {/if}
            {#if test.totalNumCached}
              <span class="no-shrink label result-cache-badge"
                >{test.totalNumCached === 1 ? "cached" : `${test.totalNumCached} cached`}</span
              >
            {/if}
            <span class="no-shrink label">{test.status}</span>
          </div>
          {#if isOpen && logPromise}
            <div class="stack-spaced test-log-drawer" role="region" aria-label="Test log for {test.label}">
              {#await logPromise}
                <LogPanel section={undefined} loading={true} />
              {:then result}
                <LogPanel section={result} loading={false} />
              {:catch error}
                <LogPanel section={{ status: "read_error", note: String(error) }} loading={false} />
              {/await}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="panel-empty">No results recorded.</p>
  {/if}
{/if}
