<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { COMMANDS } from "../commands";
  import {
    comparisonRows,
    comparisonTarget,
    isComparisonCandidate,
    invocationIsRunning,
    type ComparisonInvocation,
  } from "../invocation-diff";
  import { sectionMessage, sectionNoticeTone } from "../invocation";
  import { createIndex, labelTarget } from "../search";
  import type { InvocationDetail, InvocationRecord, OwnedInvocation } from "../types";
  import Notice from "../Notice.svelte";
  import SearchInput from "../SearchInput.svelte";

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
  } = $props();

  function isRunning(record: InvocationRecord): boolean {
    return invocationIsRunning(record, runningInvocations, readWorkspace);
  }

  let input = $state("");
  type Comparison =
    | { kind: "idle" }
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
    const byLabel = new Map<string, string>();
    const targets = history
      .filter((rec) =>
        left
          ? isComparisonCandidate(rec, left.record, runningInvocations, readWorkspace)
          : !isRunning(rec),
      )
      .map((rec) => {
        const label = `${rec.cmd ?? "?"} ${rec.pattern ?? rec.id} (${rec.id.slice(0, 8)})`;
        byLabel.set(label, rec.id);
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

  async function loadComparison(id: string | null) {
    if (
      !leftReady ||
      !left ||
      comparison.kind === "loading" ||
      comparison.kind === "disposed"
    ) {
      return;
    }
    const baselineOwner = ownerWorkspace ?? left.record.workspace ?? readWorkspace;
    const ownerId = left.record.id;
    const request = { kind: "loading" } as const;
    comparison = request;
    try {
      const detail = await invoke<InvocationDetail | null>(
        id ? COMMANDS.getInvocation : COMMANDS.previousSuccessfulInvocation,
        { workspace: readWorkspace, id: id ?? ownerId },
      );
      if (comparison !== request) return;
      if (!detail) {
        comparison = { kind: "none" };
        return;
      }
      const right = comparisonTarget(detail, runningInvocations, readWorkspace);
      if (!right) {
        comparison = {
          kind: "failed",
          error: "Comparison is available after the invocation finishes.",
        };
        return;
      }
      input = right.record.id;
      comparison = { kind: "ready", right };
      if (id) onremember?.(baselineOwner, ownerId, right.record.id);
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
    if (!leftReady || !left || comparison.kind !== "idle") return;
    if (rememberedId !== null) {
      input = rememberedId;
      void loadComparison(rememberedId);
    } else {
      void loadComparison(null);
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
            disabled={comparison.kind === "loading" || !leftReady}
            placeholder="Search recent builds or paste invocation ID…"
          />
        </form>
        {#if comparison.kind === "loading"}
          <p class="compare-status" role="status">Loading…</p>
        {:else if comparison.kind === "none"}
          <p class="compare-status" role="status">No previous successful invocation matches.</p>
        {:else if comparison.kind === "failed"}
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
