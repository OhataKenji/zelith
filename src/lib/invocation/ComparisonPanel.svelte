<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { COMMANDS } from "../commands";
  import {
    comparisonRows,
    isComparisonCandidate,
    invocationIsRunning,
    type ComparisonInvocation,
  } from "../invocation-diff";
  import { sectionMessage, sectionNoticeTone } from "../invocation";
  import { createIndex, labelTarget } from "../search";
  import type { InvocationDetail, InvocationRecord, OwnedInvocation } from "../types";
  import Notice from "../Notice.svelte";
  import SearchInput from "../SearchInput.svelte";

  type Baseline = Pick<InvocationRecord, "id" | "workspace">;

  let {
    left,
    leftLoading,
    leftError,
    ownerWorkspace,
    readWorkspace,
    runningInvocations,
    history = [],
    rememberedId = null,
    onremember,
    load,
    lookupPrevious,
  }: {
    left: InvocationDetail | null;
    leftLoading: boolean;
    leftError: string | null;
    ownerWorkspace: string | null;
    readWorkspace: string;
    runningInvocations: readonly OwnedInvocation[];
    history?: readonly InvocationRecord[];
    rememberedId?: string | null;
    onremember?: (workspace: string, invocationId: string, targetId: string) => void;
    load?: (id: string) => Promise<InvocationDetail>;
    lookupPrevious?: (id: string) => Promise<Baseline | null>;
  } = $props();
  const fetchDetail = $derived(
    load ??
      ((id: string) =>
        invoke<InvocationDetail>(COMMANDS.getInvocation, { workspace: readWorkspace, id })),
  );
  const fetchPrevious = $derived(
    lookupPrevious ??
      ((id: string) =>
        invoke<Baseline | null>(COMMANDS.previousSuccessfulInvocation, { workspace: readWorkspace, id })),
  );

  function isRunning(record: InvocationRecord): boolean {
    return invocationIsRunning(record, runningInvocations, readWorkspace);
  }

  function isRunningId(id: string, workspace?: string): boolean {
    if (workspace !== undefined) return invocationIsRunning({ id, workspace }, runningInvocations);
    const record = history.find((candidate) => candidate.id === id);
    return record ? isRunning(record) : runningInvocations.some((execution) => execution.id === id);
  }

  let input = $state("");
  type Comparison =
    | { kind: "idle" }
    | { kind: "looking" }
    | { kind: "none" }
    | { kind: "loading" }
    | { kind: "failed"; error: string }
    | { kind: "ready"; right: ComparisonInvocation }
    | { kind: "disposed" };
  let comparison = $state.raw<Comparison>({ kind: "idle" });
  onDestroy(() => {
    comparison = { kind: "disposed" };
  });

  const leftReady = $derived(
    !!left && !leftLoading && !leftError && !isRunning(left.record),
  );
  const leftActive = $derived(!!left && isRunning(left.record));
  const right = $derived(comparison.kind === "ready" ? comparison.right : null);
  const rightReady = $derived(right !== null && !isRunning(right.record));
  const rightActive = $derived(right !== null && isRunning(right.record));
  const historyCandidates = $derived.by(() => {
    const byLabel = new Map<string, { id: string; workspace: string }>();
    const targets = history
      .filter((rec) =>
        left
          ? isComparisonCandidate(rec, left.record, runningInvocations, readWorkspace)
          : !isRunning(rec),
      )
      .map((rec) => {
        const label = `${rec.cmd ?? "?"} ${rec.pattern ?? rec.id} (${rec.id.slice(0, 8)})`;
        byLabel.set(label, { id: rec.id, workspace: rec.workspace ?? readWorkspace });
        const workspace = rec.workspace ?? readWorkspace;
        const status =
          rec.exitCode === 0 ? "ok" : rec.exitCode !== undefined ? `exit ${rec.exitCode}` : "";
        const secs =
          rec.startedAt !== undefined && rec.finishedAt !== undefined && rec.finishedAt >= rec.startedAt
            ? `${((rec.finishedAt - rec.startedAt) / 1000).toFixed(1)}s`
            : "";
        return labelTarget(label, [workspace, status, secs].filter(Boolean).join(" · "));
      });
    return { index: createIndex(targets), byLabel };
  });
  const rows = $derived(comparisonRows(leftReady ? left : null, rightReady ? right : null));

  async function loadComparison(rawId: string, remember: boolean, candidateWorkspace?: string) {
    const id = rawId.trim();
    if (
      !id ||
      !leftReady ||
      !left ||
      comparison.kind === "loading" ||
      comparison.kind === "looking" ||
      comparison.kind === "disposed"
    ) {
      return;
    }
    if (isRunningId(id, candidateWorkspace)) {
      comparison = {
        kind: "failed",
        error: "Comparison is available after the invocation finishes.",
      };
      return;
    }
    const baselineOwner = ownerWorkspace ?? left.record.workspace ?? readWorkspace;
    const ownerId = left.record.id;
    const request = { kind: "loading" } as const;
    comparison = request;
    try {
      const detail = await fetchDetail(id);
      if (comparison === request) {
        comparison = { kind: "ready", right: { record: detail.record, bep: detail.bep } };
        if (remember) onremember?.(baselineOwner, ownerId, detail.record.id);
      }
    } catch (cause) {
      if (comparison === request) comparison = { kind: "failed", error: String(cause) };
    }
  }

  function handleInput(value: string) {
    const pickedId = historyCandidates.byLabel.get(value);
    input = pickedId?.id ?? value;
    if (pickedId) void loadComparison(pickedId.id, true, pickedId.workspace);
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void loadComparison(input, true);
  }

  async function loadPreviousSuccess(id: string) {
    const request = { kind: "looking" } as const;
    comparison = request;
    try {
      const baseline = await fetchPrevious(id);
      if (comparison !== request) return;
      if (baseline === null) {
        comparison = { kind: "none" };
        return;
      }
      input = baseline.id;
      comparison = { kind: "idle" };
      void loadComparison(baseline.id, false, baseline.workspace);
    } catch (cause) {
      if (comparison === request) comparison = { kind: "failed", error: String(cause) };
    }
  }

  $effect(() => {
    if (!leftReady || !left || comparison.kind !== "idle") return;
    if (rememberedId !== null) {
      input = rememberedId;
      void loadComparison(rememberedId, true);
    } else {
      void loadPreviousSuccess(left.record.id);
    }
  });
</script>

<table class="compare-table" aria-label="Invocation comparison">
  <thead>
    <tr>
      <td class="compare-item-head"></td>
      <th scope="col" class="compare-side-head">
        Current invocation
        {#if leftLoading}
          <p class="compare-status" role="status">Loading…</p>
        {:else if leftError}
          <p class="field-error">{leftError}</p>
        {:else if leftActive}
          <p class="compare-status">
            Comparison is available after the invocation finishes.
          </p>
        {/if}
        {#if left && left.bep.status !== "ok"}
          <Notice tone={sectionNoticeTone(left.bep)}>{sectionMessage(left.bep)}</Notice>
        {/if}
      </th>
      <th scope="col" class="compare-side-head">
        <form class="compare-form" onsubmit={submit}>
          <label for="compare-invocation-id">Comparison invocation</label>
          <SearchInput
            id="compare-invocation-id"
            class="input compare-id-input"
            index={historyCandidates.index}
            value={input}
            oninput={handleInput}
            onfocus={(e: FocusEvent & { currentTarget: HTMLInputElement }) =>
              e.currentTarget.select()}
            disabled={comparison.kind === "loading" || comparison.kind === "looking" || !leftReady}
            placeholder="Search recent builds or paste invocation ID…"
          />
        </form>
        {#if comparison.kind === "loading" || comparison.kind === "looking"}
          <p class="compare-status" role="status">Loading…</p>
        {:else if comparison.kind === "failed" && comparison.error}
          <Notice tone="error">{comparison.error}</Notice>
        {/if}
        {#if rightActive}
          <p class="compare-status">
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
    {#each rows as compareRow (compareRow.label)}
      <tr class:compare-changed={compareRow.status === "changed"}>
        <th scope="row" class="compare-item">{compareRow.label}</th>
        <td class="compare-value"
          ><code
            >{#each compareRow.leftParts as part}{#if part.changed}<del class="compare-removed"
                >{part.text}</del
              >{:else}{part.text}{/if}{/each}</code
          ></td>
        <td class="compare-value"
          ><code
            >{#each compareRow.rightParts as part}{#if part.changed}<ins class="compare-added"
                >{part.text}</ins
              >{:else}{part.text}{/if}{/each}</code
          ></td>
      </tr>
    {/each}
  </tbody>
</table>
