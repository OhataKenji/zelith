<script lang="ts">
  import { fmtMs, type InvocationSummary, type PeriodComparison } from "./analytics";

  let { summary }: { summary: PeriodComparison | null } = $props();
  const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

  function metrics(s: InvocationSummary) {
    const results = s.ok + s.failed;
    return {
      count: s.count,
      total: s.timed ? s.totalMs : null,
      rate: results ? (100 * s.ok) / results : null,
      p50: s.timed ? s.p50Ms : null,
      p95: s.timed ? s.p95Ms : null,
    };
  }

  const current = $derived(summary && metrics(summary.current));
  const previous = $derived(summary && metrics(summary.previous));
  type Metric = keyof ReturnType<typeof metrics>;

  function format(key: Metric, value: number | null): string {
    if (value === null) return "—";
    if (key === "count") return decimal.format(value);
    if (key === "rate") return decimal.format(value) + "%";
    return fmtMs(value);
  }

  function change(key: Metric, now: number | null, before: number | null): string {
    if (now === null || before === null || (key !== "rate" && before === 0)) return "";
    const delta = key === "rate" ? now - before : (100 * (now - before)) / before;
    const amount = decimal.format(Math.abs(delta));
    const arrow = amount === "0" ? "" : delta > 0 ? "↑ " : "↓ ";
    return arrow + amount + (key === "rate" ? " pp" : "%");
  }
</script>

{#snippet card(label: string, key: Metric)}
  <div class="card">
    <dt class="dim text-sm">{label}</dt>
    <dd class="row wrap">
      {#if current && previous}
        {const difference = $derived(change(key, current[key], previous[key]))}
        {format(key, current[key])}
        {#if difference}
          <span class="caption" title="Previous period: {format(key, previous[key])}">
            {difference}
          </span>
        {/if}
      {:else}
        …
      {/if}
    </dd>
  </div>
{/snippet}

<p class="caption">
  {#if summary}
    {const { previousStart, previousEnd } = $derived(summary)}
    {summary.previous.count ? "Compared with" : "No invocations during"}
    {previousStart === previousEnd ? previousStart : `${previousStart} – ${previousEnd}`}
    {summary.inProgress ? " · Today’s data is partial" : ""}
  {:else}
    Loading metrics…
  {/if}
</p>
<dl aria-label="Invocation metrics" aria-busy={!summary}>
  {@render card("Invocations", "count")}
  {@render card("Total duration", "total")}
  {@render card("Success rate", "rate")}
  {@render card("P50 duration", "p50")}
  {@render card("P95 duration", "p95")}
</dl>

<style>
  p {
    margin: 16px 0 6px;
  }
  dl {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin: 0 0 16px;
  }
  .card {
    flex: 1 1 140px;
    min-width: 0;
    padding: 12px 14px;
    overflow-wrap: anywhere;
  }
  dd {
    margin: 6px 0 0;
    font-size: 24px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
    align-items: baseline;
  }
</style>
