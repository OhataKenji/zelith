<script lang="ts">
  import type { Bep } from "../types";
  import ActionSummaryDetails from "./ActionSummaryDetails.svelte";

  let {
    bep,
    loading,
  }: {
    bep: Bep | null | undefined;
    loading: boolean;
  } = $props();

  const fmt = new Intl.NumberFormat("en-US");

  function formatBytes(bytes: number): string {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let value = bytes;
    let i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value /= 1024;
      i++;
    }
    return i === 0
      ? `${fmt.format(bytes)} B`
      : `${value.toFixed(2)} ${units[i]} (${fmt.format(bytes)} B)`;
  }

  type MetricRow = { label: string; value: string };
  type MetricGroup = { title: string; rows: MetricRow[] };

  const groups = $derived.by((): MetricGroup[] => {
    if (!bep) return [];
    const out: MetricGroup[] = [];
    const cm = bep.cacheMetrics;

    if (cm?.reusedArtifacts) {
      out.push({
        title: "Output artifacts from local action cache",
        rows: [
          { label: "Files", value: fmt.format(cm.reusedArtifacts.files) },
          { label: "Size", value: formatBytes(cm.reusedArtifacts.bytes) },
        ],
      });
    }

    const recordedTests = bep.tests.filter(
      (t) => t.totalNumCached !== undefined || t.totalRunCount !== undefined,
    );
    if (recordedTests.length) {
      out.push({
        title: "Test cache",
        rows: [
          {
            label: "Cached test actions",
            value: fmt.format(recordedTests.reduce((sum, t) => sum + (t.totalNumCached ?? 0), 0)),
          },
          {
            label: "Test attempts",
            value: fmt.format(recordedTests.reduce((sum, t) => sum + (t.totalRunCount ?? 0), 0)),
          },
        ],
      });
    }

    if (cm?.remoteAnalysisCache) {
      out.push({
        title: "Remote analysis cache",
        rows: [
          { label: "Hits", value: fmt.format(cm.remoteAnalysisCache.hits) },
          { label: "Misses", value: fmt.format(cm.remoteAnalysisCache.misses) },
        ],
      });
    }

    return out;
  });
</script>

{#if bep || loading}
  <h3 class="panel-subheading">Build metrics</h3>
  {#if bep?.actionSummary || groups.length}
    {#if bep?.actionSummary}
      <ActionSummaryDetails summary={bep.actionSummary} />
    {/if}
    {#each groups as group}
      <section class="invocation-command-block build-metrics-group">
        <h4>{group.title}</h4>
        <dl class="properties invocation-details build-metrics-list">
          {#each group.rows as row}
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          {/each}
        </dl>
      </section>
    {/each}
  {:else if bep}
    <p class="panel-empty">No build metrics recorded.</p>
  {:else}
    <p class="panel-empty">Loading build metrics…</p>
  {/if}
{/if}
