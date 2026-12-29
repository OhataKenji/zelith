<script lang="ts">
  import { COMMANDS } from "../commands";
  import { invoke } from "../tracing";
  import type { Bep, Section, TargetIndex, TestKey } from "../types";
  import { sectionData, sectionMessage, sectionNoticeTone, testName } from "../invocation";
  import LogPanel from "./LogPanel.svelte";
  import Notice from "../Notice.svelte";

  let {
    section,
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
  const logKey = ({ label, configuration }: TestKey) => JSON.stringify([label, configuration]);
  const logRows = $derived.by(() => {
    const rows = new Map<string, Bep["tests"][number]>();
    for (const test of bep?.tests ?? []) {
      if (test.status === "PASSED") continue;
      const key = logKey(test);
      if (!rows.has(key)) rows.set(key, test);
    }
    return rows;
  });
  const openTest = $derived(testLog && canReadLog ? logRows.get(logKey(testLog)) : null);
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
  {const key = $derived(stripMainRepo(label))}
  {#if onselecttarget && labels.has(key)}
    <button type="button" class="table-link mono" onclick={() => onselecttarget?.(key)}>
      {label}
    </button>
  {:else}
    <code>{label}</code>
  {/if}
{/snippet}

{#if section && section.status !== "ok"}
  <Notice tone={sectionNoticeTone(section)}>{sectionMessage(section)}</Notice>
{/if}

<h3 class="panel-subheading">
  Build results {#if bep}<span>{bep.targets.length}</span>{/if}
</h3>
{#if bep}
  {#if bep.targets.length}
    <ul class="result-list">
      {#each bep.targets as target}
        <li>
          <span class={{ success: target.ok, failed: !target.ok }}>{target.ok ? "✓" : "✗"}</span>
          <div class="grow wrap result-identity">
            {@render targetLabel(target.label)}
            {#if target.aspect}
              <div class="label result-context">Aspect: <code>{target.aspect}</code></div>
            {/if}
            {#if target.configuration}
              <div class="label result-context">
                Configuration: <code>{target.configuration}</code>
              </div>
            {/if}
          </div>
          <span class="no-shrink label">{target.ok ? "Completed" : "Failed"}</span>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="panel-empty">No results recorded.</p>
  {/if}
{/if}

<h3 class="panel-subheading">
  Tests {#if bep}<span>{bep.tests.length}</span>{/if}
</h3>
{#if bep}
  {#if bep.tests.length}
    <ul class="result-list test-result-list">
      {#each bep.tests as test}
        {const pattern = $derived(stripMainRepo(test.label))}
        {const disabled = $derived(canRerunTest ? !canRerunTest(pattern) : false)}
        {const isOpen = $derived(openTest === test)}
        <li>
          <div class="wrap test-row">
            <span class={{ success: test.status === "PASSED", failed: test.status !== "PASSED" }}>
              {test.status === "PASSED" ? "✓" : "✗"}
            </span>
            <div class="wrap result-identity">
              {@render targetLabel(test.label)}
              {#if test.configuration}
                <div class="label result-context">
                  Configuration: <code>{test.configuration}</code>
                </div>
              {/if}
            </div>
            {#if canReadLog && logRows.get(logKey(test)) === test}
              <button
                type="button"
                class="button button-ghost button-sm"
                aria-expanded={isOpen}
                aria-label={`${isOpen ? "Hide" : "View"} log for ${testName(test)}`}
                onclick={() =>
                  ontestlog?.(
                    isOpen ? null : { label: test.label, configuration: test.configuration },
                  )
                }
              >
                {isOpen ? "Hide log" : "View log"}
              </button>
            {/if}
            {#if onreruntest && test.status !== "PASSED"}
              <button
                type="button"
                class="button button-sm"
                {disabled}
                aria-label={`Re-run ${testName(test)}`}
                onclick={() => onreruntest(pattern)}
              >
                Re-run…
              </button>
            {/if}
            {#if test.totalNumCached}
              <span class="badge dim">
                {test.totalNumCached === 1 ? "cached" : `${test.totalNumCached} cached`}
              </span>
            {/if}
            <span class="no-shrink label">{test.status}</span>
          </div>
          {#if isOpen && logPromise}
            <div
              class="stack-spaced test-log-drawer"
              role="region"
              aria-label={`Test log for ${testName(test)}`}
            >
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
