<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { COMMANDS } from "../commands";
  import { comparisonRows, type ComparisonInvocation } from "../invocation-diff";
  import { sectionMessage, sectionNoticeTone } from "../invocation";
  import { createIndex, labelTarget } from "../search";
  import type { InvocationDetail, InvocationRecord } from "../types";
  import Notice from "../Notice.svelte";
  import SearchInput from "../SearchInput.svelte";

  let {
    left,
    leftLoading,
    leftError,
    workspace,
    runningIds,
    recent = [],
    recentError,
    rememberedId = null,
    onremember,
  }: {
    left: InvocationDetail | null;
    leftLoading: boolean;
    leftError: string | null;
    workspace: string;
    runningIds: readonly string[];
    recent?: readonly InvocationRecord[];
    recentError?: string | null;
    rememberedId?: string | null;
    onremember?: (workspace: string, invocationId: string, targetId: string) => void;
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
  const recentCandidates = $derived.by(() => {
    const running = new Set(runningIds);
    const byLabel = new Map<string, string>();
    const targets = recent
      .filter((rec) => rec.id !== left?.record.id && !running.has(rec.id))
      .map((rec) => {
        const label = `${rec.cmd ?? "?"} ${rec.pattern ?? rec.id} (${rec.id.slice(0, 8)})`;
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

  function fetchComparison(ownerId: string, id: string | null) {
    if (id === null) {
      return invoke<InvocationDetail | null>(COMMANDS.getPreviousSuccess, { workspace, id: ownerId });
    }
    if (runningIds.includes(id)) {
      throw new Error("Comparison is available after the invocation finishes.");
    }
    return invoke<InvocationDetail>(COMMANDS.getInvocation, { workspace, id });
  }

  async function loadComparison(id: string | null) {
    if (id === "" || !leftReady || !left || comparison.kind === "loading" || comparison.kind === "disposed") {
      return;
    }
    const ownerWorkspace = workspace;
    const ownerId = left.record.id;
    const request = { kind: "loading" } as const;
    comparison = request;
    try {
      const detail = await fetchComparison(ownerId, id);
      if (comparison !== request) return;
      comparison = {
        kind: "ready",
        right: detail && { record: detail.record, bep: detail.bep },
      };
      if (!detail) return;
      input = detail.record.id;
      if (id) onremember?.(ownerWorkspace, ownerId, detail.record.id);
    } catch (cause) {
      if (comparison === request) comparison = { kind: "failed", error: String(cause) };
    }
  }

  function handleInput(value: string) {
    const pickedId = recentCandidates.byLabel.get(value);
    input = pickedId ?? value;
    if (pickedId) void loadComparison(pickedId);
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void loadComparison(input.trim());
  }

  $effect(() => {
    if (!leftReady || comparison.kind !== "idle") return;
    input = rememberedId ?? "";
    void loadComparison(rememberedId);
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
            index={recentCandidates.index}
            value={input}
            oninput={handleInput}
            onfocus={(e: FocusEvent & { currentTarget: HTMLInputElement }) =>
              e.currentTarget.select()}
            disabled={comparison.kind === "loading" || !leftReady}
            placeholder="Search recent builds or paste invocation ID…"
          />
        </form>
        {#if recentError}
          <Notice tone="error">Could not load recent invocations: {recentError}</Notice>
        {/if}
        {#if comparison.kind === "loading"}
          <p class="label flush" role="status">Loading…</p>
        {:else if comparison.kind === "ready" && !right}
          <p class="label flush">No earlier success for this command and target in this worktree.</p>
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
    {#each rows as compareRow (compareRow.label)}
      <tr class:compare-changed={compareRow.status === "changed"}>
        <th scope="row">{compareRow.label}</th>
        <td
          ><code
            >{#each compareRow.leftParts as part}{#if part.changed}<del class="negative">{part.text}</del
              >{:else}{part.text}{/if}{/each}</code
          ></td>
        <td
          ><code
            >{#each compareRow.rightParts as part}{#if part.changed}<ins class="positive">{part.text}</ins
              >{:else}{part.text}{/if}{/each}</code
          ></td>
      </tr>
    {/each}
  </tbody>
</table>
