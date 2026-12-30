<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import { ArrowClockwise } from "phosphor-svelte";
  import Notice from "./Notice.svelte";
  import { invoke } from "./tracing";
  import { analyticsQuery, commandArgumentChoice, type InvocationFilter } from "./invocation";
  import InvocationFilters from "./InvocationFilters.svelte";
  import InvocationMetrics from "./InvocationMetrics.svelte";
  import { OUTCOMES, createAnalytics, emptyAnalytics, fmtMs, PLOT, segments } from "./analytics";
  import type { Breakdown } from "./navigation";
  import type { InvocationRecord } from "./types";

  let {
    workspace,
    active,
    invocations,
    value,
    onchange,
    breakdown,
    onbreakdownchange,
    onselectday,
  }: {
    workspace: string;
    active: boolean;
    invocations: InvocationRecord[];
    value: InvocationFilter;
    breakdown: Breakdown;
    onbreakdownchange: (value: Breakdown) => void;
    onchange: (filter: InvocationFilter) => void;
    onselectday?: (day: string) => void;
  } = $props();
  let view = $state.raw(emptyAnalytics());
  // AppView keys this component by workspace, including while its tab is hidden.
  const controller = createAnalytics(
    untrack(() => workspace),
    { invoke },
    (value) => (view = value),
  );
  onDestroy(controller.dispose);
  let filters: ReturnType<typeof InvocationFilters>;
  let chartWidth = $state(0);
  // A new session view can change just the breakdown. Both series are already loaded.
  const activeFilter = $derived(active ? value : null);
  const recent = $derived(invocations);
  $effect(() => {
    if (!activeFilter) return;
    void recent;
    void controller.load(analyticsQuery(activeFilter));
  });
  const data = $derived(view.data);
  const allWorkspaces = $derived(data?.filter.workspaceId === "*");
  const max = $derived(Math.max(1, ...(data?.days.map((d) => d.count) ?? [])));
  const maxTotal = $derived(Math.max(1, ...(data?.days.map((d) => d.totalMs) ?? [])));
  const maxP95 = $derived(Math.max(1, ...(data?.days.map((d) => d.p95Ms) ?? [])));
  const maxPhase = $derived(
    Math.max(1, ...(data?.days.map((d) => Math.max(d.analysisMs, d.executionMs)) ?? [])),
  );
  const maxSpawns = $derived(Math.max(1, ...(data?.days.map((d) => d.spawnTotal) ?? [])));
  const hasPhaseData = $derived(
    data?.days.some((d) => d.analysisMs > 0 || d.executionMs > 0) ?? false,
  );
  const hasSpawnData = $derived(data?.days.some((d) => d.spawnTotal > 0) ?? false);
  const width = $derived(Math.max(640, (data?.days.length ?? 0) * 24 + 60, chartWidth));
  const step = $derived((width - 70) / Math.max(1, data?.days.length ?? 1));
  const series = $derived.by((): Array<{ key: string; label: string; color: string }> => {
    if (breakdown === "result") {
      const colors = {
        ok: "success",
        failed: "destructive",
        interrupted: "warning",
        unknown: "muted-foreground",
      } as const;
      return OUTCOMES.map((kind) => ({
        key: kind,
        label: kind,
        color: `var(--${colors[kind]})`,
      }));
    }
    if (!data) return [];
    const counted = new Set(data.days.flatMap((day) => Object.keys(day.workspaceCounts)));
    return data.workspaces
      .filter((w) => counted.has(w.id))
      .map((w, index) => ({
        key: w.id,
        label: w.path,
        color: `hsl(${(index * 137.508) % 360} 60% 50%)`,
      }));
  });
  const dayBars = $derived(
    (data?.days ?? []).map((day, index) => {
      let top = PLOT.baseline;
      const rects = series.flatMap((item) => {
        const count =
          breakdown === "result"
            ? day[item.key as (typeof OUTCOMES)[number]]
            : (day.workspaceCounts[item.key] ?? 0);
        const height = (count / max) * PLOT.height;
        if (height <= 0) return [];
        top -= height;
        return [{ ...item, count, x: PLOT.left + index * step, y: top, height }];
      });
      return { day, rects };
    }),
  );
  const edgeDays = $derived.by(() => {
    const days = data?.days ?? [];
    return [...new Set([0, days.length - 1])].flatMap((index) =>
      days[index] ? [{ index, day: days[index].day }] : [],
    );
  });
  function selectDay(day: string) {
    if (data && !view.loading) onselectday?.(day);
  }
  function onDayKey(event: KeyboardEvent, day: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectDay(day);
    }
  }
  const compactCount = new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  type ChartKind = "count" | "total" | "duration" | "phase" | "cache";
  type AnalyticsDay = NonNullable<typeof data>["days"][number];
  function dayTip(kind: ChartKind, day: AnalyticsDay, index: number): string {
    const progress = day.day === data?.today ? " (in progress)" : "";
    const detail: Record<ChartKind, () => string> = {
      count: () => {
        const rects = dayBars[index]?.rects ?? [];
        const parts =
          rects.length > 0 ? ` (${rects.map((r) => `${r.label} ${r.count}`).join(", ")})` : "";
        return `${day.count} ${day.count === 1 ? "invocation" : "invocations"}${parts}${progress}`;
      },
      total: () => `${fmtMs(day.totalMs)}${progress}`,
      duration: () =>
        day.timed ? `p50 ${fmtMs(day.p50Ms)}, p95 ${fmtMs(day.p95Ms)}` : "no timed invocations",
      phase: () => {
        const parts = [
          day.analysisMs > 0 ? `avg analysis ${fmtMs(day.analysisMs)}` : null,
          day.executionMs > 0 ? `avg execution ${fmtMs(day.executionMs)}` : null,
        ].filter(Boolean);
        return parts.length > 0 ? parts.join(", ") : "no phase metrics";
      },
      cache: () => {
        if (day.spawnTotal <= 0) return "no spawn metrics";
        const rate = Math.round((day.spawnCacheHits / day.spawnTotal) * 100);
        const nonCached = Math.max(0, day.spawnTotal - day.spawnCacheHits);
        return `${day.spawnCacheHits} cached, ${nonCached} non-cached (${rate}% hit rate)${progress}`;
      },
    };
    return `${day.day}: ${detail[kind]()} — open in Invocations`;
  }
</script>

{#snippet lineSeries(values: Array<number | null>, maxVal: number, color: string, dashed = false)}
  {#each segments(values, maxVal, step) as points}
    <polyline
      {points}
      fill="none"
      stroke={color}
      stroke-width={dashed ? 1.5 : 2}
      stroke-dasharray={dashed ? "4 3" : undefined}
    />
  {/each}
  {#each values as value, index}
    {#if value !== null}
      <circle
        fill={color}
        cx={PLOT.left + index * step + step / 2}
        cy={PLOT.baseline - (value / maxVal) * PLOT.height}
        r="2.5"
      />
    {/if}
  {/each}
{/snippet}

{#snippet chartSvg(
  label: string,
  yMax: string | number,
  yZero: string,
  tipKind: ChartKind,
  body: Snippet,
  describedBy?: string,
)}
  <div class="scroll-x" bind:clientWidth={chartWidth}>
    <svg
      height="240"
      viewBox="0 0 {width} 240"
      style:width="{width}px"
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
    >
      <title>{label}</title>
      <line stroke="var(--border)" x1="50" y1="20" x2="50" y2={PLOT.baseline} />
      <line stroke="var(--border)" x1="50" y1={PLOT.baseline} x2={width - 10} y2={PLOT.baseline} />
      <text x="44" y={PLOT.baseline - PLOT.height + 4} text-anchor="end">{yMax}</text>
      <text x="44" y={PLOT.baseline} text-anchor="end">{yZero}</text>
      <text x={width - 45} y="236">Date</text>
      {@render body()}
      {#each data?.days ?? [] as day, index}
        {#if day.count > 0}
          {const tip = $derived(dayTip(tipKind, day, index))}
          <rect
            class="day-hit"
            x={PLOT.left + index * step - 1.5}
            y="20"
            width={Math.max(4, step)}
            height={PLOT.baseline - 20}
            role="button"
            tabindex="0"
            aria-label={tip}
            onclick={() => selectDay(day.day)}
            onkeydown={(e) => onDayKey(e, day.day)}
          >
            <title>{tip}</title>
          </rect>
        {/if}
      {/each}
      {#each edgeDays as { index, day }}
        <text x={PLOT.left + index * step} y="218" text-anchor={index === 0 ? "start" : "end"}>
          {day}
        </text>
      {/each}
    </svg>
  </div>
{/snippet}

<section>
  <header class="row view-head">
    <h1 class="view-title">Analytics</h1>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label="Refresh analytics"
      title="Refresh analytics"
      aria-busy={view.loading}
      onclick={() => controller.load(analyticsQuery(value))}
    >
      <ArrowClockwise size={14} aria-hidden="true" />
    </button>
    <button type="button" class="button button-ghost push" onclick={() => filters.resetFilters()}>
      Reset filters
    </button>
  </header>
  <InvocationFilters
    bind:this={filters}
    {active}
    {value}
    {workspace}
    {onchange}
    workspaces={data?.workspaces ?? []}
  />
  {#if view.loading}<p role="status">Loading…</p>{/if}
  {#if view.error}<Notice tone="error">Unable to load analytics: {view.error}</Notice>{/if}
  {#if data}
    {#if !view.loading}
      <InvocationMetrics summary={data.summary} />
    {/if}
    <section class="card">
      <h2>Invocations</h2>
      <p class="dim">
        {data.filter.start} to {data.filter.end} · Invocations without a recorded start time are
        excluded.
      </p>
      <label class="row tight caption breakdown">
        Breakdown
        <select
          class="input"
          value={breakdown}
          onchange={(event) => onbreakdownchange(event.currentTarget.value as Breakdown)}
          aria-label="Breakdown"
        >
          <option value="result">Result</option>
          <option value="workspace">Workspace</option>
        </select>
      </label>
      {#snippet countChart()}
        <desc id="analytics-daily-counts">
          {data.days
            .map(
              ({ day, count }) => `${day}: ${count}${day === data.today ? " (in progress)" : ""}`,
            )
            .join("; ")}
        </desc>
        <text x="44" y="16" text-anchor="end">Count</text>
        {#each dayBars as { rects }}
          <g>
            {#each rects as rect}
              <rect
                style:fill={rect.color}
                x={rect.x}
                y={rect.y}
                width={Math.max(1, step - 3)}
                height={rect.height}
              />
            {/each}
          </g>
        {/each}
      {/snippet}
      {@render chartSvg(
        "Invocations per day",
        max,
        "0",
        "count",
        countChart,
        "analytics-daily-counts",
      )}
      <p class="label wrap legend">
        {#each series as item}
          <span><i class="sw" style:background={item.color}></i>{item.label}</span>
        {/each}
      </p>
    </section>
    <section class="card">
      <h2>Total duration</h2>
      <p class="dim">Total duration per day</p>
      {#snippet totalChart()}
        {#each data.days as day, index}
          <rect
            fill="var(--primary)"
            x={PLOT.left + index * step}
            y={PLOT.baseline - (day.totalMs / maxTotal) * PLOT.height}
            width={Math.max(1, step - 3)}
            height={(day.totalMs / maxTotal) * PLOT.height}
          />
        {/each}
      {/snippet}
      {@render chartSvg("Total duration per day", fmtMs(maxTotal), "0", "total", totalChart)}
    </section>
    <section class="card">
      <h2>Duration</h2>
      <p class="dim">Per-day invocation duration percentiles</p>
      {#snippet durationChart()}
        {@render lineSeries(
          data.days.map((d) => (d.timed ? d.p95Ms : null)),
          maxP95,
          "var(--warning)",
          true,
        )}
        {@render lineSeries(
          data.days.map((d) => (d.timed ? d.p50Ms : null)),
          maxP95,
          "var(--success)",
        )}
      {/snippet}
      {@render chartSvg(
        "Per-day invocation duration percentiles",
        fmtMs(maxP95),
        "0",
        "duration",
        durationChart,
      )}
      <p class="label wrap legend">
        <span><i class="sw" style:background="var(--success)"></i>p50</span>
        <span><i class="sw" style:background="var(--warning)"></i>p95</span>
      </p>
    </section>
    {#if hasPhaseData}
      <section class="card">
        <h2>Phase duration</h2>
        <p class="dim">Average analysis and execution phase time (independent averages)</p>
        {#snippet phaseChart()}
          {@render lineSeries(
            data.days.map((d) => (d.executionMs > 0 ? d.executionMs : null)),
            maxPhase,
            "var(--primary)",
          )}
          {@render lineSeries(
            data.days.map((d) => (d.analysisMs > 0 ? d.analysisMs : null)),
            maxPhase,
            "var(--warning)",
            true,
          )}
        {/snippet}
        {@render chartSvg("Phase duration per day", fmtMs(maxPhase), "0", "phase", phaseChart)}
        <p class="label wrap legend">
          <span><i class="sw" style:background="var(--warning)"></i>Analysis</span>
          <span><i class="sw" style:background="var(--primary)"></i>Execution</span>
        </p>
      </section>
    {/if}
    {#if hasSpawnData}
      <section class="card">
        <h2>Spawn cache</h2>
        <p class="dim">Daily cached vs non-cached spawns</p>
        {#snippet cacheChart()}
          {#each data.days as day, index}
            {const cachedH = $derived(
              (Math.min(day.spawnCacheHits, day.spawnTotal) / maxSpawns) * PLOT.height,
            )}
            {const execH = $derived(
              (Math.max(0, day.spawnTotal - day.spawnCacheHits) / maxSpawns) * PLOT.height,
            )}
            {#if cachedH > 0}
              <rect
                fill="var(--success)"
                x={PLOT.left + index * step}
                y={PLOT.baseline - cachedH}
                width={Math.max(1, step - 3)}
                height={cachedH}
              />
            {/if}
            {#if execH > 0}
              <rect
                fill="var(--chart-executed)"
                x={PLOT.left + index * step}
                y={PLOT.baseline - cachedH - execH}
                width={Math.max(1, step - 3)}
                height={execH}
              />
            {/if}
          {/each}
        {/snippet}
        {@render chartSvg(
          "Spawn cache per day",
          compactCount.format(maxSpawns),
          "0",
          "cache",
          cacheChart,
        )}
        <p class="label wrap legend">
          <span><i class="sw" style:background="var(--success)"></i>Cached</span>
          <span><i class="sw" style:background="var(--chart-executed)"></i>Non-cached</span>
        </p>
      </section>
    {/if}
    {#if data.commandArgumentRanking.length}
      <section class="card">
        <h2>Command arguments</h2>
        <p class="dim">Top 10 by total duration</p>
        <div class="scroll-x">
          <table class="lens-table command-arguments">
            <thead>
              <tr>
                <th>Command arguments</th>
                <th>Git-relative path</th>
                {#if allWorkspaces}<th>Repository</th>{/if}
                <th>Invocations</th>
                <th>Total</th>
                <th>p50</th>
                <th>p95</th>
              </tr>
            </thead>
            <tbody>
              {#each data.commandArgumentRanking as t}
                {const choice = $derived(allWorkspaces ? null : commandArgumentChoice(value, t))}
                <tr>
                  <td>
                    {#if choice}
                      <button
                        type="button"
                        class="table-link mono"
                        aria-label={`${t.commandArguments} (${t.rootRelpath ?? "Unknown"})`}
                        disabled={view.loading}
                        aria-pressed={choice.active}
                        onclick={() => onchange(choice.next)}
                      >
                        {t.commandArguments}
                      </button>
                    {:else}
                      <span class="mono">{t.commandArguments}</span>
                    {/if}
                  </td>
                  <td class="dim">{t.rootRelpath ?? "—"}</td>
                  {#if allWorkspaces}<td class="dim">{t.repository}</td>{/if}
                  <td>{t.invocations}</td>
                  <td>{fmtMs(t.totalMs)}</td>
                  <td>{fmtMs(t.p50Ms)}</td>
                  <td>{fmtMs(t.p95Ms)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  {/if}
</section>

<style>
  .card {
    padding: 20px;
    margin-top: 16px;
  }

  .card > p.dim {
    margin: 3px 0 10px;
    font-size: var(--text-xs);
  }

  .breakdown {
    margin-top: 8px;
  }

  svg {
    display: block;
  }

  svg text {
    fill: var(--foreground);
    font-size: 11px;
  }

  .legend {
    display: flex;
    gap: 6px 14px;
    margin: 6px 0 0;
  }

  .legend span {
    overflow-wrap: anywhere;
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .sw {
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }

  .command-arguments {
    min-width: 560px;
    margin-top: 8px;
  }

  .command-arguments :is(th, td) {
    text-align: right;
    white-space: nowrap;
  }

  .command-arguments tr > :nth-last-child(n + 5) {
    text-align: left;
  }

  .command-arguments td:nth-last-child(n + 5) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .command-arguments thead th {
    border-color: var(--border);
  }

  .day-hit {
    fill: transparent;
    cursor: pointer;
  }

  .day-hit:hover {
    fill: color-mix(in srgb, var(--foreground) 8%, transparent);
  }

  .day-hit:focus-visible {
    fill: color-mix(in srgb, var(--primary) 12%, transparent);
    stroke: var(--primary);
    stroke-width: 1.5;
    outline: none;
  }
</style>
