<script lang="ts">
  import type { BepActionSummary } from "../types";

  let { summary }: { summary: BepActionSummary } = $props();
  const stats = $derived(summary.actionCacheStatistics);
  const fmt = new Intl.NumberFormat("en-US");
</script>

{#snippet field(name: string, value: string | number | undefined)}
  <dt>{name}</dt>
  <dd>{value === undefined ? "—" : fmt.format(BigInt(value))}</dd>
{/snippet}

<section class="invocation-command-block build-metrics-group bep-action-summary">
  <h4>action_summary</h4>
  <dl class="properties invocation-details build-metrics-list">
    {@render field("actions_created", summary.actionsCreated)}
    {@render field(
      "actions_created_not_including_aspects",
      summary.actionsCreatedNotIncludingAspects,
    )}
    {@render field("actions_executed", summary.actionsExecuted)}
    {#if summary.remoteCacheHits && summary.remoteCacheHits !== "0"}
      {@render field("remote_cache_hits", summary.remoteCacheHits)}
    {/if}
  </dl>

  {#if summary.runnerCount.length}
    <div class="scroll-x">
      <table class="lens-table">
        <caption>
          runner_count
        </caption>
        <thead>
          <tr>
            <th scope="col">name</th>
            <th scope="col">count</th>
            <th scope="col">exec_kind</th>
          </tr>
        </thead>
        <tbody>
          {#each summary.runnerCount as runner}
            <tr>
              <td>{runner.name}</td>
              <td>{runner.count}</td>
              <td class={{ dim: !runner.execKind }}>{runner.execKind || "—"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if summary.actionData.length}
    <details class="invocation-collapsible">
      <summary>action_data</summary>
      <div class="scroll-x">
        <table class="lens-table" aria-label="action_data">
          <thead>
            <tr>
              <th scope="col">mnemonic</th>
              <th scope="col">actions_executed</th>
              <th scope="col">first_started_ms</th>
              <th scope="col">last_ended_ms</th>
              <th scope="col">system_time</th>
              <th scope="col">user_time</th>
              <th scope="col">actions_created</th>
            </tr>
          </thead>
          <tbody>
            {#each summary.actionData as action}
              <tr>
                <td>{action.mnemonic}</td>
                <td>{action.actionsExecuted}</td>
                <td>{action.firstStartedMs}</td>
                <td>{action.lastEndedMs}</td>
                <td>{action.systemTime ?? "—"}</td>
                <td>{action.userTime ?? "—"}</td>
                <td>{action.actionsCreated}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </details>
  {/if}

  {#if stats}
    <section>
      <h5>action_cache_statistics</h5>
      <dl class="properties invocation-details build-metrics-list">
        {@render field("size_in_bytes", stats.sizeInBytes)}
        {@render field("save_time_in_ms", stats.saveTimeInMs)}
        {@render field("hits", stats.hits)}
        {@render field("misses", stats.misses)}
        {@render field("load_time_in_ms", stats.loadTimeInMs)}
        {@render field(
          "cache_check_semaphore_wait_time_in_ms",
          stats.cacheCheckSemaphoreWaitTimeInMs,
        )}
      </dl>
      {#if stats.missDetails.length}
        <div class="scroll-x">
          <table class="lens-table">
            <caption>
              miss_details
            </caption>
            <thead>
              <tr>
                <th scope="col">reason</th>
                <th scope="col">count</th>
              </tr>
            </thead>
            <tbody>
              {#each stats.missDetails as detail}
                <tr>
                  <td>{detail.reason}</td>
                  <td>{detail.count}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}
</section>
