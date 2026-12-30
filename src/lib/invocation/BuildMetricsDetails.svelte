<script lang="ts">
  import { summarizeRunners } from "../invocation";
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

  type MetricRow = { label: string; value: string; title?: string; indent?: boolean };
  type MetricGroup = {
    title: string;
    rate?: { label: string; hits: number; total: number };
    rows: MetricRow[];
  };

  const groups = $derived.by((): MetricGroup[] => {
    if (!bep) return [];
    const out: MetricGroup[] = [];
    const cm = bep.cacheMetrics;

    if (cm?.localActionCache) {
      const local = cm.localActionCache;
      out.push({
        title: "Local action cache",
        rate: { label: "Hit rate", hits: local.hits, total: local.hits + local.misses },
        rows: [
          { label: "Hits", value: fmt.format(local.hits) },
          { label: "Misses", value: fmt.format(local.misses) },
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
      const spawns = summarizeRunners(bep.runnerCounts);
      const rows = bep.runnerCounts.filter((r) => r.name !== "total");
      const totals = bep.runnerCounts.filter((r) => r.name === "total");
      out.push({
        title: "Runner count",
        rate: spawns
          ? { label: "Spawn cache hit rate", hits: spawns.cached, total: spawns.total }
          : undefined,
        rows: [
          ...rows.map((r) => ({ label: r.name, value: fmt.format(r.count) })),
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
    {#each groups as { title, rate, rows }}
      <section class="invocation-command-block build-metrics-group">
        <h4>{title}</h4>
        <dl class="properties invocation-details build-metrics-list">
          {#if rate && rate.total > 0}
            {const percent = $derived((rate.hits / rate.total) * 100)}
            <dt>{rate.label}</dt>
            <dd>
              <div class="row wrap">
                <span class="build-metrics-rate">
                  {Math.round(percent)}% ({fmt.format(rate.hits)}/{fmt.format(rate.total)})
                </span>
                <span class="build-metrics-bar" aria-hidden="true">
                  <span style:width="{percent}%"></span>
                </span>
              </div>
            </dd>
          {/if}
          {#each rows as row}
            <dt title={row.title} class={{ "build-metrics-subkey": row.indent }}>{row.label}</dt>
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
