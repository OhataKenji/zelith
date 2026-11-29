<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { COMMANDS } from "../commands";
  import {
    comparisonRows,
    previousSuccessfulInvocation,
    type ComparisonInvocation,
  } from "../invocation-diff";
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
    history = [],
    rememberedId = null,
    onremember,
    load,
  }: {
    left: InvocationDetail | null;
    leftLoading: boolean;
    leftError: string | null;
    workspace: string;
    runningIds: readonly string[];
    history?: readonly InvocationRecord[];
    rememberedId?: string | null;
    onremember?: (id: string) => void;
    load?: (id: string) => Promise<InvocationDetail>;
  } = $props();
  const fetchDetail = $derived(
    load ?? ((id: string) => invoke<InvocationDetail>(COMMANDS.getInvocation, { workspace, id })),
  );

  let input = $state("");
  type Comparison =
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "failed"; error: string }
    | { kind: "ready"; right: ComparisonInvocation }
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
  const previousSuccess = $derived(
    left ? previousSuccessfulInvocation(left.record, history, runningIds) : null,
  );
  const initialTarget = $derived(rememberedId ?? previousSuccess?.id ?? null);
  const historyCandidates = $derived.by(() => {
    const running = new Set(runningIds);
    const byLabel = new Map<string, string>();
    const targets = history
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

  type CompareSource = "auto" | "remembered" | "manual";

  async function loadComparison(rawId: string, source: CompareSource) {
    const id = rawId.trim();
    if (!id || !leftReady || comparison.kind === "loading" || comparison.kind === "disposed") {
      return;
    }
    if (runningIds.includes(id)) {
      comparison = {
        kind: "failed",
        error: "Comparison is available after the invocation finishes.",
      };
      return;
    }
    const request = { kind: "loading" } as const;
    comparison = request;
    try {
      const detail = await fetchDetail(id);
      if (comparison === request) {
        comparison = { kind: "ready", right: { record: detail.record, bep: detail.bep } };
        if (source !== "auto") onremember?.(detail.record.id);
      }
    } catch (cause) {
      if (comparison === request) comparison = { kind: "failed", error: String(cause) };
    }
  }

  function handleInput(value: string) {
    const pickedId = historyCandidates.byLabel.get(value);
    input = pickedId ?? value;
    if (pickedId) void loadComparison(pickedId, "manual");
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void loadComparison(input, "manual");
  }

  $effect(() => {
    if (!leftReady || !initialTarget || comparison.kind !== "idle") return;
    const source: CompareSource =
      rememberedId !== null && initialTarget === rememberedId ? "remembered" : "auto";
    input = initialTarget;
    void loadComparison(initialTarget, source);
  });
</script>

<div class="compare-scroll">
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
</div>
