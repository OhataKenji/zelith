<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { COMMANDS } from "../commands";
  import type { Bep, Section, TargetIndex } from "../types";
  import { sectionData, sectionMessage, sectionNoticeTone } from "../invocation";
  import LogPanel from "./LogPanel.svelte";
  import Notice from "../Notice.svelte";

  let {
    section,
    index = null,
    workspace = "",
    invocationId = "",
    rerunFlags = null,
    canRerunTest,
    onselecttarget,
    onreruntest,
  }: {
    section: Section<Bep> | undefined;
    index?: TargetIndex | null;
    workspace?: string;
    invocationId?: string;
    rerunFlags?: string | null;
    canRerunTest?: (pattern: string) => boolean;
    onselecttarget?: (label: string) => void;
    onreruntest?: (pattern: string) => void;
  } = $props();
  const bep = $derived(sectionData(section));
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
      {#each bep.targets as target}
        <li>
          <span class:success={target.ok} class:failed={!target.ok}>{target.ok ? "✓" : "✗"}</span>
          <div class="result-identity">
            {@render targetLabel(target.label)}
            {#if target.aspect}<div class="result-context">Aspect: <code>{target.aspect}</code></div>{/if}
            {#if target.configuration}<div class="result-context">Configuration: <code>{target.configuration}</code></div>{/if}
          </div>
          <span>{target.ok ? "Completed" : "Failed"}</span>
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
    {@const hasFailedRerun = Boolean(
      onreruntest && bep.tests.some((test) => test.status !== "PASSED"),
    )}
    <ul class="result-list test-result-list">
      {#each bep.tests as test}
        {@const pattern = stripMainRepo(test.label)}
        {@const disabled = canRerunTest ? !canRerunTest(pattern) : false}
        {@const isOpen = openLabel === test.label}
        <li>
          <div class="test-row">
            <span class:success={test.status === "PASSED"} class:failed={test.status !== "PASSED"}
              >{test.status === "PASSED" ? "✓" : "✗"}</span
            >
            <div class="result-identity">{@render targetLabel(test.label)}</div>
            {#if test.status !== "PASSED" && canReadLog}
              <button
                type="button"
                class="button button-ghost result-action"
                aria-expanded={isOpen}
                onclick={() => (openLabel = isOpen ? null : test.label)}
              >{isOpen ? "Hide log" : "View log"}</button>
            {/if}
            {#if test.totalNumCached}
              <span class="result-cache-badge"
                >{test.totalNumCached === 1 ? "cached" : `${test.totalNumCached} cached`}</span
              >
            {/if}
            <span class="result-status">{test.status}</span>
            {#if hasFailedRerun}
              <span class="result-action-slot">
                {#if onreruntest && test.status !== "PASSED"}
                  <button
                    type="button"
                    class="button result-action"
                    {disabled}
                    aria-label={`Re-run ${test.label}`}
                    title={disabled
                      ? undefined
                      : rerunFlags === null
                        ? `Re-run: bazel test ${pattern} (recorded flags unavailable)`
                        : `Re-run: bazel test ${pattern}${rerunFlags ? ` ${rerunFlags}` : ""}`}
                    onclick={() => onreruntest(pattern)}
                  >
                    Re-run…
                  </button>
                {/if}
              </span>
            {/if}
          </div>
          {#if isOpen && logPromise}
            <div class="test-log-drawer" role="region" aria-label="Test log for {test.label}">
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
