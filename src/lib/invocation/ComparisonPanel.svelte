<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { COMMANDS } from "../commands";
  import {
    comparisonLabels,
    comparisonRows,
    executionLogRow,
    type ComparisonInvocation,
  } from "../invocation-diff";
  import { sectionMessage, sectionNoticeTone } from "../invocation";
  import { createIndex, labelTarget } from "../search";
  import type { ExecutionLogComparison, InvocationDetail, InvocationRecord } from "../types";
  import ComparisonRow from "./ComparisonRow.svelte";
  import ComparisonSection from "./ComparisonSection.svelte";
  import Notice from "../Notice.svelte";
  import SearchInput from "../SearchInput.svelte";

  let {
    left,
    leftLoading,
    leftError,
    workspace,
    runningIds,
    history = [],
    targetId = null,
    oncompare,
  }: {
    left: InvocationDetail | null;
    leftLoading: boolean;
    leftError: string | null;
    workspace: string;
    runningIds: readonly string[];
    history?: readonly InvocationRecord[];
    targetId?: string | null;
    oncompare?: (targetId: string) => void;
  } = $props();

  let input = $state("");
  type Comparison =
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "failed"; error: string }
    | { kind: "ready"; right: ComparisonInvocation | null }
    | { kind: "disposed" };
  let comparison = $state.raw<Comparison>({ kind: "idle" });
  onDestroy(() => {
    comparison = { kind: "disposed" };
  });

  const leftReady = $derived(
    !!left && !leftLoading && !leftError && !runningIds.includes(left.record.id),
  );
  const leftActive = $derived(!!left && runningIds.includes(left.record.id));
  const right = $derived(comparison.kind === "ready" ? comparison.right : null);
  const rightReady = $derived(right !== null && !runningIds.includes(right.record.id));
  const rightActive = $derived(right !== null && runningIds.includes(right.record.id));
  const historyCandidates = $derived.by(() => {
    const running = new Set(runningIds);
    const byLabel = new Map<string, string>();
    const candidates = history.filter((rec) => rec.id !== left?.record.id && !running.has(rec.id));
    const labels = comparisonLabels(candidates);
    const targets = candidates.map((rec, index) => {
      const label = labels[index];
      byLabel.set(label, rec.id);
      const status =
        rec.exitCode === 0 ? "ok" : rec.exitCode !== undefined ? `exit ${rec.exitCode}` : "";
      const secs =
        rec.startedAt !== undefined && rec.finishedAt !== undefined && rec.finishedAt >= rec.startedAt
          ? `${((rec.finishedAt - rec.startedAt) / 1000).toFixed(1)}s`
          : "";
      return labelTarget(label, [status, secs].filter(Boolean).join(" · "));
    });
    return { index: createIndex(targets), byLabel };
  });
  const rows = $derived(comparisonRows(leftReady ? left : null, rightReady ? right : null));

  async function loadComparison(rightId: string | null) {
    if (!leftReady || !left || comparison.kind === "loading" || comparison.kind === "disposed") {
      return;
    }
    if (rightId && runningIds.includes(rightId)) {
      comparison = {
        kind: "failed",
        error: "Comparison is available after the invocation finishes.",
      };
      return;
    }
    const commit = oncompare;
    const request = { kind: "loading" } as const;
    comparison = request;
    try {
      const detail = await invoke<ComparisonInvocation | null>(COMMANDS.getComparison, {
        workspace,
        leftId: left.record.id,
        rightId,
      });
      if (comparison !== request) return;
      if (!detail) {
        comparison = { kind: "ready", right: null };
        return;
      }
      input = detail.record.id;
      comparison = { kind: "ready", right: detail };
      commit?.(detail.record.id);
    } catch (cause) {
      if (comparison === request) comparison = { kind: "failed", error: String(cause) };
    }
  }

  function handleInput(value: string) {
    const pickedId = historyCandidates.byLabel.get(value);
    input = pickedId ?? value;
    if (pickedId) void loadComparison(pickedId);
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const id = input.trim();
    if (id) void loadComparison(id);
  }

  $effect(() => {
    if (!leftReady || comparison.kind !== "idle") return;
    input = targetId ?? "";
    void loadComparison(targetId);
  });
</script>

<table class="compare-table" aria-label="Invocation comparison">
  <thead>
    <tr>
      <td></td>
      <th scope="col">
        Current invocation
        {#if leftLoading}
          <p class="label flush" role="status">Loading…</p>
        {:else if leftError}
          <p class="field-error">{leftError}</p>
        {:else if leftActive}
          <p class="label flush">
            Comparison is available after the invocation finishes.
          </p>
        {:else if left}
          <p class="caption mono flush">{left.record.id}</p>
        {/if}
        {#if left && left.bep.status !== "ok"}
          <Notice tone={sectionNoticeTone(left.bep)}>{sectionMessage(left.bep)}</Notice>
        {/if}
      </th>
      <th scope="col">
        <form class="stack tight" onsubmit={submit}>
          <label for="compare-invocation-id">Comparison invocation</label>
          <SearchInput
            id="compare-invocation-id"
            class="input mono text-sm"
            index={historyCandidates.index}
            value={input}
            oninput={handleInput}
            onfocus={(e: FocusEvent & { currentTarget: HTMLInputElement }) =>
              e.currentTarget.select()}
            disabled={comparison.kind === "loading" || !leftReady}
            placeholder="Search recent invocations or paste an invocation ID…"
          />
        </form>
        {#if right && input !== right.record.id}
          <p class="caption mono flush">{right.record.id}</p>
        {/if}
        {#if comparison.kind === "loading"}
          <p class="label flush" role="status">Loading…</p>
        {:else if comparison.kind === "failed" && comparison.error}
          <Notice tone="error">{comparison.error}</Notice>
        {/if}
        {#if rightActive}
          <p class="label flush">
            Comparison is available after the invocation finishes.
          </p>
        {/if}
        {#if right && right.bep.status !== "ok"}
          <Notice tone={sectionNoticeTone(right.bep)}>{sectionMessage(right.bep)}</Notice>
        {/if}
      </th>
    </tr>
  </thead>
  <tbody>
    {#each rows.summary as row (row.label)}
      <ComparisonRow {row} />
    {/each}
  </tbody>
  <ComparisonSection label="Command options" rows={rows.commandOptions} />
  <ComparisonSection label="Startup options" rows={rows.startupOptions} />
  <ComparisonSection label="Execution log" hint="Environment variables may contain secrets.">
    {#if leftReady && left && rightReady && right}
      {#await invoke<ExecutionLogComparison>(COMMANDS.compareExecutionLogs, {
        workspace,
        leftId: left.record.id,
        rightId: right.record.id,
        requestId: crypto.randomUUID(),
      })}
        <tr><td colspan="3"><span role="status">Comparing execution logs…</span></td></tr>
      {:then result}
        {const row = $derived(executionLogRow(result))}
        {#if row}
          <ComparisonRow {row} />
        {:else}
          <tr><td colspan="3" class="dim">No differences in normalized execution logs.</td></tr>
        {/if}
      {:catch error}
        <tr><td colspan="3"><Notice tone="error">{String(error)}</Notice></td></tr>
      {/await}
    {:else if comparison.kind === "ready" && !right}
      <tr><td colspan="3" class="dim">Choose an invocation to compare execution logs.</td></tr>
    {/if}
  </ComparisonSection>
</table>
