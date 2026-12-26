<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { COMMANDS } from "../commands";
  import type { Bep, Section, TargetIndex, TestKey } from "../types";
  import {
    countFailedTests,
    isTestFailure,
    sectionData,
    sectionMessage,
    sectionNoticeTone,
    testKey,
    testName,
  } from "../invocation";
  import LogPanel from "./LogPanel.svelte";
  import Notice from "../Notice.svelte";

  let {
    section,
    failuresFirst = false,
    index = null,
    workspace = "",
    invocationId = "",
    testLog = null,
    ontestlog,
    canRerunTest,
    onselecttarget,
    onreruntest,
  }: {
    section: Section<Bep> | undefined;
    failuresFirst?: boolean;
    index?: TargetIndex | null;
    workspace?: string;
    invocationId?: string;
    testLog?: TestKey | null;
    ontestlog?: (test: TestKey | null) => void;
    canRerunTest?: (pattern: string) => boolean;
    onselecttarget?: (label: string) => void;
    onreruntest?: (pattern: string) => void;
  } = $props();
  const bep = $derived(sectionData(section));
  const labels = $derived(new Set((index?.targets ?? []).map((t) => t.label)));
  const stripMainRepo = (label: string) => (label.startsWith("@@//") ? label.slice(2) : label);
  const canReadLog = $derived(Boolean(workspace && invocationId));

  // Repeated summaries keep their rows, but share the first failure's log.
  const logRows = $derived.by(() => {
    const rows = new Map<string, Bep["tests"][number]>();
    for (const test of bep?.tests ?? []) {
      if (test.status === "PASSED") continue;
      const key = testKey(test);
      if (!rows.has(key)) rows.set(key, test);
    }
    return rows;
  });
  const openTest = $derived(testLog && canReadLog ? logRows.get(testKey(testLog)) : null);
  function priority(test: Bep["tests"][number]) {
    if (isTestFailure(test.status)) return 0;
    return test.status === "PASSED" ? 2 : 1;
  }
  const testsFirst = $derived(failuresFirst && logRows.size > 0);
  const tests = $derived(
    testsFirst
      ? bep?.tests.toSorted((a, b) => priority(a) - priority(b))
      : bep?.tests,
  );
  const failed = $derived(testsFirst && tests ? countFailedTests(tests) : 0);
  const logPromise = $derived(
    openTest
      ? invoke<Section<string>>(COMMANDS.getTestLog, {
          workspace,
          id: invocationId,
          label: openTest.label,
          configuration: openTest.configuration,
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

{#snippet builds()}
  <h3 class="panel-subheading">Build results {#if bep}<span>{bep.targets.length}</span>{/if}</h3>
  {#if bep}
    {#if bep.targets.length}
      <ul class="result-list">
        {#each bep.targets as target}
          <li>
            <span class:success={target.ok} class:failed={!target.ok}>{target.ok ? "✓" : "✗"}</span>
            <div class="grow wrap result-identity">
              {@render targetLabel(target.label)}
              {#if target.aspect}<div class="label result-context">Aspect: <code>{target.aspect}</code></div>{/if}
              {#if target.configuration}<div class="label result-context">Configuration: <code>{target.configuration}</code></div>{/if}
            </div>
            <span class="no-shrink label">{target.ok ? "Completed" : "Failed"}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="panel-empty">No results recorded.</p>
    {/if}
  {/if}
{/snippet}

{#if !testsFirst}{@render builds()}{/if}
<h3 class="panel-subheading">Tests {#if tests}<span>{tests.length}{failed ? ` · ${failed} failed` : ""}</span>{/if}</h3>
{#if tests}
  {#if tests.length}
    <ul class="result-list test-result-list">
      {#each tests as test}
        {@const pattern = stripMainRepo(test.label)}
        {@const disabled = canRerunTest ? !canRerunTest(pattern) : false}
        {@const isOpen = openTest === test}
        <li>
          <div class="wrap test-row">
            <span class:success={test.status === "PASSED"} class:failed={test.status !== "PASSED"}
              >{test.status === "PASSED" ? "✓" : "✗"}</span
            >
            <div class="wrap result-identity">
              {@render targetLabel(test.label)}
              {#if test.configuration}<div class="label result-context">Configuration: <code>{test.configuration}</code></div>{/if}
            </div>
            {#if canReadLog && logRows.get(testKey(test)) === test}
              <button
                type="button"
                class="button button-ghost result-action"
                aria-expanded={isOpen}
                aria-label={`${isOpen ? "Hide" : "View"} log for ${testName(test)}`}
                onclick={() => ontestlog?.(isOpen ? null : { label: test.label, configuration: test.configuration })}
              >{isOpen ? "Hide log" : "View log"}</button>
            {/if}
            {#if onreruntest && test.status !== "PASSED"}
              <button
                type="button"
                class="button result-action"
                {disabled}
                aria-label={`Re-run ${testName(test)}`}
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
            <div class="stack-spaced test-log-drawer" role="region" aria-label={`Test log for ${testName(test)}`}>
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
{#if testsFirst}{@render builds()}{/if}
