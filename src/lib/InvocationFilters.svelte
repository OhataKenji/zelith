<script lang="ts">
  import { analyticsDateError, OUTCOMES, type AnalyticsFilter, type DailyAnalytics } from "./analytics";

  let { filter, workspaces, onfilter }: {
    filter: AnalyticsFilter;
    workspaces: DailyAnalytics["workspaces"];
    onfilter: (patch: Partial<AnalyticsFilter>) => void;
  } = $props();
  const dateError = $derived(analyticsDateError(filter));
</script>

<div class="filters" role="group" aria-labelledby="invocation-filters-label">
  <strong id="invocation-filters-label">Filter saved invocations</strong>
  <div class="date-filters">
    <label
      >Start date <input
        type="date"
        aria-label="Start date"
        aria-invalid={!!dateError}
        aria-describedby={dateError ? "invocation-date-error" : undefined}
        value={filter.start ?? ""}
        onchange={(e) => onfilter({ start: e.currentTarget.value || null })}
      /></label
    >
    <label
      >End date <input
        type="date"
        aria-label="End date"
        aria-invalid={!!dateError}
        aria-describedby={dateError ? "invocation-date-error" : undefined}
        value={filter.end ?? ""}
        onchange={(e) => onfilter({ end: e.currentTarget.value || null })}
      /></label
    >
    {#if dateError}
      <p id="invocation-date-error" class="error date-error" role="alert">
        {dateError}
      </p>
    {/if}
  </div>
  <label
    >Workspace <select
      aria-label="Workspace path"
      value={filter.workspaceId ?? ""}
      onchange={(e) =>
        onfilter({ workspaceId: e.currentTarget.value || null })}
    >
      <option value="">All workspaces</option>{#each workspaces as option (option.id)}<option
          value={option.id}>{option.path}</option
        >{/each}
    </select></label
  >
  <label
    >Command <input
      type="text"
      list="invocation-commands"
      aria-label="Command"
      placeholder="build, test, run"
      title="Defaults to build, test, run. Enter * for all commands or a specific command."
      value={filter.cmd ?? ""}
      onchange={(e) => onfilter({ cmd: e.currentTarget.value.trim() || null })}
    /><datalist id="invocation-commands">
      <option value="*">All commands</option>
      <option value="build"></option>
      <option value="test"></option>
      <option value="run"></option>
      <option value="query"></option>
      <option value="cquery"></option>
      <option value="aquery"></option>
    </datalist></label
  >
  <label
    >Result <select
      aria-label="Result"
      value={filter.outcome ?? ""}
      onchange={(e) =>
        onfilter({
          outcome:
            (e.currentTarget.value as AnalyticsFilter["outcome"]) || null,
        })}
    >
      <option value="">All</option>{#each OUTCOMES as kind}<option>{kind}</option>{/each}
    </select></label
  >
  <label
    >Target patterns <input
      type="text"
      aria-label="Target patterns"
      title="Matches the recorded target-pattern text exactly"
      placeholder="//app:server"
      value={filter.pattern ?? ""}
      onchange={(e) =>
        onfilter({ pattern: e.currentTarget.value || null })}
    /></label
  >
</div>

<style>
  input, select {
    height: 32px;
    background: var(--muted);
    border: 1px solid var(--border);
    padding: 0 8px;
    border-radius: 8px;
    color: var(--foreground);
    font: inherit;
    max-width: 100%;
  }

  .filters {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    padding: 8px 12px;
    border-bottom: 1px solid var(--hairline);
  }

  .date-filters {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .date-error {
    flex-basis: 100%;
    margin: 0;
  }

  .filters label {
    display: flex;
    gap: 4px;
    align-items: center;
  }
</style>
