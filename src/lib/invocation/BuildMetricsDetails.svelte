<script lang="ts">
  import type { Bep } from "../types";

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

  function formatMissReason(name: string): string {
    if (!/^[A-Z0-9_]+$/.test(name)) return name;
    const words = name.toLowerCase().replaceAll("_", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  type MetricRow = { label: string; value: string; title?: string; indent?: boolean; bar?: number };
  type MetricGroup = { title: string; rows: MetricRow[] };

  const groups = $derived.by((): MetricGroup[] => {
    if (!bep) return [];
    const out: MetricGroup[] = [];
    const cm = bep.cacheMetrics;

    if (cm?.localActionCache) {
      const local = cm.localActionCache;
      out.push({
        title: "Local action cache",
        rows: [
          { label: "Hits", value: fmt.format(local.hits), bar: local.hits },
          { label: "Misses", value: fmt.format(local.misses), bar: local.misses },
          ...(local.missReasons ?? []).map((r) => {
            const label = formatMissReason(r.name);
            return {
              label,
              value: fmt.format(r.count),
              title: label === r.name ? undefined : r.name,
              indent: true,
            };
          }),
        ],
      });
    }

    if (cm?.reusedArtifacts) {
      out.push({
        title: "Output artifacts from local action cache",
        rows: [
          { label: "Files", value: fmt.format(cm.reusedArtifacts.files) },
          { label: "Size", value: formatBytes(cm.reusedArtifacts.bytes) },
        ],
      });
    }

    if (bep.runnerCounts?.length) {
      const rows = bep.runnerCounts.filter((r) => r.name !== "total");
      const totals = bep.runnerCounts.filter((r) => r.name === "total");
      out.push({
        title: "Runner count",
        rows: [
          ...rows.map((r) => ({
            label: r.name,
            value: fmt.format(r.count),
            bar: r.name === "internal" ? undefined : r.count,
          })),
          ...totals.map((r) => ({ label: "Total", value: fmt.format(r.count) })),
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
  {#if groups.length}
    {#each groups as group}
      {const maxBar = $derived(group.rows.reduce((max, row) => Math.max(max, row.bar ?? 0), 0))}
      <section class="invocation-command-block build-metrics-group">
        <h4>{group.title}</h4>
        <dl class="properties invocation-details build-metrics-list">
          {#each group.rows as row}
            <dt title={row.title} class={{ "build-metrics-subkey": row.indent }}>{row.label}</dt>
            <dd>
              {row.value}
              {#if row.bar !== undefined && row.bar > 0}
                <span
                  class="build-metrics-bar"
                  aria-hidden="true"
                  style:width="{(row.bar / maxBar) * 100}%"
                ></span>
              {/if}
            </dd>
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
