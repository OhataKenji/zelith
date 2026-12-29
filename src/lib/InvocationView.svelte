<script lang="ts">
  import InvocationHeader from "./InvocationHeader.svelte";
  import { canSend, type SessionView } from "./session";
  import {
    INVOCATION_SECTIONS,
    INVOCATION_TABS,
    invocationStatus,
    rerunArgs,
    sectionData,
    sectionMessage,
    sectionNoticeTone,
    type InvocationTab,
  } from "./invocation";
  import ArtifactsPanel from "./invocation/ArtifactsPanel.svelte";
  import BuildMetricsDetails from "./invocation/BuildMetricsDetails.svelte";
  import ComparisonPanel from "./invocation/ComparisonPanel.svelte";
  import LogPanel from "./invocation/LogPanel.svelte";
  import Notice from "./Notice.svelte";
  import PerfettoView from "./PerfettoView.svelte";
  import TargetsPanel from "./invocation/TargetsPanel.svelte";
  import { tabKeydown } from "./tabs";
  import { formatOptions, rerunPrompt } from "./invocation/options";
  import type { BazelCommand, TestKey } from "./types";

  let {
    view,
    reload,
    onstop,
    onrerun,
    onselecttarget,
    ontab,
    ontestlog,
    oncompare,
  }: {
    view: SessionView;
    reload: () => void;
    onstop: (id: string) => void;
    onrerun?: (cmd: BazelCommand, pattern: string, flags: string, notice?: string) => void;
    onselecttarget?: (label: string) => void;
    ontestlog?: (test: TestKey | null) => void;
    ontab?: (tab: InvocationTab) => void;
    oncompare?: (owner: symbol | undefined, targetId: string) => void;
  } = $props();
  const selected = $derived(view.invocation);
  const shown = $derived(selected ? (view.detail?.record ?? selected.record) : undefined);
  const zelithOwnedInvocation = $derived(selected?.zelithOwnedInvocation);
  const diagnostic = $derived(selected?.diagnostic ?? null);
  const detail = $derived(view.detail?.record.id === shown?.id ? view.detail : undefined);
  const bep = $derived(sectionData(detail?.bep));
  function triggerRerun(cmd: BazelCommand, pattern: string) {
    const { flags, notice } = rerunPrompt(bep?.options);
    onrerun?.(cmd, pattern, flags, notice);
  }
  // Target links navigate only when the shown record belongs to the
  // workspace whose snapshot is loaded.
  const sameWorkspace = $derived(
    Boolean(shown?.workspace && shown.workspace === view.state?.workspace),
  );
  const useRecent = $derived(
    !view.invocationFilter.workspace ||
      sameWorkspace ||
      (view.state?.repositoryGroup !== undefined &&
        view.core?.workspaces.some(
          (w) =>
            w.workspace === shown?.workspace && w.repositoryGroup === view.state?.repositoryGroup,
        )),
  );
  const targetIndex = $derived(sameWorkspace && view.core?.bazel ? view.snapshot : null);
  const rerunCandidate = $derived(rerunArgs(shown));
  const canRerun = $derived(
    rerunCandidate !== null &&
      sameWorkspace &&
      (diagnostic !== null || !view.detailLoading) &&
      canSend(view, rerunCandidate.pattern),
  );
  const canRerunTest = $derived(
    (pattern: string) =>
      !zelithOwnedInvocation && sameWorkspace && !view.detailLoading && canSend(view, pattern),
  );
  const status = $derived(
    invocationStatus(shown, zelithOwnedInvocation, diagnostic?.processExitCode),
  );
  const sections = INVOCATION_SECTIONS;
  const tabs = INVOCATION_TABS;
  const active = $derived(view.invocationTab);
  let panel = $state<HTMLDivElement>();

  $effect(() => {
    void active;
    if (panel) panel.scrollTop = 0;
  });
</script>

{#if diagnostic && shown}
  <div class="pane invocation-page">
    <InvocationHeader
      record={shown}
      {status}
      {canRerun}
      {onstop}
      onrerun={onrerun ? triggerRerun : undefined}
    />
    <Notice tone="neutral">
      No build event record. Bazel process exit code: {diagnostic.processExitCode ?? "unknown"}.
    </Notice>
    <LogPanel section={{ status: "ok", data: diagnostic.output }} loading={false} />
  </div>
{:else if shown}
  <div class="pane invocation-page">
    <InvocationHeader
      record={shown}
      {status}
      {zelithOwnedInvocation}
      {canRerun}
      {onstop}
      onrerun={onrerun ? triggerRerun : undefined}
    >
      <div class="tabs" role="tablist" aria-label="Invocation views">
        {#each tabs as tab}
          <button
            type="button"
            id="invocation-tab-{tab}"
            role="tab"
            aria-selected={active === tab}
            aria-controls={active === tab ? `invocation-panel-${tab}` : undefined}
            tabindex={active === tab ? 0 : -1}
            onclick={() => ontab?.(tab)}
            onkeydown={tabKeydown}
          >
            {tab}
          </button>
        {/each}
        {#if view.detailLoading}
          <span class="push label" role="status">Loading invocation…</span>
        {/if}
      </div>
    </InvocationHeader>

    {#if view.detailError}
      <Notice tone="error" onaction={reload}>
        Could not load invocation details: {view.detailError}
      </Notice>
    {/if}

    <div
      class={[
        "pane scroll invocation-panel",
        {
          "invocation-all": active === "All",
          "invocation-timing": active === "Timing",
        },
      ]}
      bind:this={panel}
      id="invocation-panel-{active}"
      role="tabpanel"
      aria-labelledby="invocation-tab-{active}"
    >
      {#if active === "Compare"}
        {#key view.compareOwner}
          <ComparisonPanel
            left={view.detail?.record.id === shown.id ? view.detail : null}
            leftLoading={view.detailLoading}
            leftError={view.detailError}
            workspace={view.state?.workspace ?? ""}
            runningIds={view.core?.invocations.map((entry) => entry.id) ?? []}
            history={useRecent ? view.invocations : []}
            targetId={view.compareTargetId}
            oncompare={oncompare?.bind(null, view.compareOwner)}
          />
        {/key}
      {:else if active === "All" && view.detail?.bep.status === "pending"}
        <p class="panel-empty">Build details aren't available yet.</p>
      {:else if active !== "All" || view.detail || !view.detailLoading}
        {#each sections as section}
          {#if active === "All" || active === section}
            <section
              class={["invocation-section", { pane: active !== "All" }]}
              aria-labelledby={
                active === "All" ? `invocation-heading-${section}` : `invocation-tab-${section}`
              }
            >
              {#if active === "All"}
                <h2 class="panel-heading" id="invocation-heading-{section}">{section}</h2>
              {/if}
              {#if section === "Targets"}
                {#key `${view.state?.workspace ?? ""}:${shown.id}`}
                  <TargetsPanel
                    section={view.detail?.bep}
                    index={targetIndex}
                    workspace={view.state?.workspace ?? ""}
                    invocationId={shown.id}
                    testLog={view.testLog}
                    {ontestlog}
                    {canRerunTest}
                    {onselecttarget}
                    onreruntest={
                      !zelithOwnedInvocation && sameWorkspace && shown?.cmd === "test" && onrerun
                        ? (pattern) => triggerRerun("test", pattern)
                        : undefined
                    }
                  />
                {/key}
              {:else if section === "Artifacts"}
                {#key detail?.artifacts}
                  <ArtifactsPanel section={detail?.artifacts} />
                {/key}
              {:else if section === "Logs"}
                <LogPanel section={view.detail?.log} loading={view.detailLoading} />
              {:else if section === "Details"}
                <dl class="properties invocation-details">
                  <dt>Command</dt>
                  <dd>
                    {#if shown.cmd}<code>{shown.cmd}</code>{:else}Not recorded{/if}
                  </dd>
                  <dt>Command arguments</dt>
                  <dd>
                    {#if shown.commandArguments}
                      <code>{shown.commandArguments}</code>
                    {:else}
                      Not recorded
                    {/if}
                  </dd>
                  <dt>Workspace</dt>
                  <dd><code>{shown.workspace ?? "Not recorded"}</code></dd>
                  <dt>Invocation ID</dt>
                  <dd><code>{shown.id}</code></dd>
                  <dt>Started</dt>
                  <dd>
                    {shown.startedAt === undefined
                      ? "Not recorded"
                      : new Date(shown.startedAt).toLocaleString()}
                  </dd>
                  <dt>Finished</dt>
                  <dd>
                    {shown.finishedAt === undefined
                      ? "Not recorded"
                      : new Date(shown.finishedAt).toLocaleString()}
                  </dd>
                  <dt>Exit code</dt>
                  <dd>{shown.exitCode ?? "Not recorded"}</dd>
                  {#if shown.startedAt !== undefined && shown.finishedAt !== undefined}
                    <dt>Duration</dt>
                    <dd>{((shown.finishedAt - shown.startedAt) / 1000).toFixed(3)}s</dd>
                  {/if}
                </dl>
                {#if detail && detail.bep.status !== "ok"}
                  <Notice tone={sectionNoticeTone(detail.bep)} announce={active !== "All"}>
                    {sectionMessage(detail.bep)}
                  </Notice>
                {/if}
                <BuildMetricsDetails {bep} loading={view.detailLoading} />
                <h3 class="panel-subheading">Options</h3>
                {#if bep?.options}
                  <section class="invocation-command-block">
                    <h4>Explicit command options</h4>
                    <code class="code-block invocation-command-code">
                      {formatOptions(bep.options.explicitCmdLine) || "No command options."}
                    </code>
                  </section>
                  <section class="invocation-command-block">
                    <h4>Effective command options</h4>
                    <code class="code-block invocation-command-code">
                      {formatOptions(bep.options.cmdLine) || "No command options."}
                    </code>
                  </section>
                {:else if view.detailLoading}
                  <p class="panel-empty">Loading options…</p>
                {:else if detail?.bep.status === "ok"}
                  <p class="panel-empty">Command options were not recorded in the build events.</p>
                {/if}
                <h3 class="panel-subheading">Command lines</h3>
                <details class="invocation-collapsible">
                  <summary>Canonical command line</summary>
                  {#if bep?.canonicalCommandLine !== undefined}
                    <code class="code-block invocation-command-code">
                      {bep.canonicalCommandLine || "No command-line arguments."}
                    </code>
                  {:else}
                    <p class="panel-empty">
                      Canonical command line was not recorded in the build events.
                    </p>
                  {/if}
                </details>
                <details class="invocation-collapsible">
                  <summary>Original command line</summary>
                  {#if bep?.originalCommandLine !== undefined}
                    <code class="code-block invocation-command-code">
                      {bep.originalCommandLine || "No command-line arguments."}
                    </code>
                  {:else}
                    <p class="panel-empty">
                      Original command line was not recorded in the build events.
                    </p>
                  {/if}
                </details>
                {#if
                  bep?.options &&
                  (bep.options.explicitStartupOptions.length || bep.options.startupOptions.length)
                }
                  <details class="invocation-collapsible">
                    <summary>Startup options</summary>
                    {#if bep.options.explicitStartupOptions.length}
                      <section class="invocation-command-block">
                        <h4>Explicit startup options</h4>
                        <code class="code-block invocation-command-code">
                          {formatOptions(bep.options.explicitStartupOptions)}
                        </code>
                      </section>
                    {/if}
                    {#if bep.options.startupOptions.length}
                      <section class="invocation-command-block">
                        <h4>Effective startup options</h4>
                        <code class="code-block invocation-command-code">
                          {formatOptions(bep.options.startupOptions)}
                        </code>
                      </section>
                    {/if}
                  </details>
                {/if}
              {:else if section === "Timing"}
                {#if zelithOwnedInvocation}
                  <p class="panel-empty">Timing is available after the invocation finishes.</p>
                {:else if active === "Timing" && view.state}
                  {#key `${view.state.workspace}:${shown.id}`}
                    <PerfettoView workspace={view.state.workspace} id={shown.id} />
                  {/key}
                {:else}
                  <p class="panel-empty">
                    Timing opens in its own tab.
                    <button type="button" onclick={() => ontab?.("Timing")}>Open Timing</button>
                  </p>
                {/if}
              {/if}
            </section>
          {/if}
        {/each}
      {/if}
    </div>
  </div>
{:else if view.historyLoading}
  <p class="panel-empty" role="status">Loading invocation…</p>
{:else}
  <Notice tone="neutral">
    No invocation record found for <code>{view.selectedInvocationId}</code>. It may be older than
    the retained history, or the command may have exited before sending build events.
  </Notice>
{/if}
