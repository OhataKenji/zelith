<script lang="ts">
  import VizWorker from "./viz-worker?worker";
  import { createGraphRenderer } from "./graph-renderer";
  import { invoke } from "./tracing";
  import Notice from "./Notice.svelte";
  import NoticeDetails from "./NoticeDetails.svelte";
  import { Bookmarks, CaretDown } from "phosphor-svelte";
  import { onDestroy, tick, untrack } from "svelte";
  import { createIndex, type SearchIndex } from "./search";
  import { isMacPlatform, isPrimaryModifier } from "./shortcuts";
  import CopyButton from "./CopyButton.svelte";
  import QueryExpr from "./QueryExpr.svelte";
  import TargetActions from "./TargetActions.svelte";
  import {
    attrCandidates,
    codeDiverged,
    commandLine,
    createQuery,
    DEFAULT_FLAGS,
    emptyQueryState,
    EXAMPLES,
    highlightQuery,
    kindCandidates,
    parse,
    parseQuery,
    outputFormatFor,
    parseCqueryOutput,
    producerQuery,
    queryInputs,
    serialize,
    validate,
    type CommandFlags,
    type Expr,
    type QueryState,
    type QueryKind,
    type ResultView,
  } from "./query";

  let {
    kind,
    onkindchange,
    targetIndex,
    workspace,
    bazelAvailable,
    onselecttarget,
    preview = false,
    active = true,
  }: {
    kind: QueryKind;
    onkindchange: (value: QueryKind) => void;
    targetIndex: SearchIndex | null;
    workspace: string;
    bazelAvailable: boolean;
    onselecttarget?: (label: string) => void;
    preview?: boolean;
    active?: boolean;
  } = $props();

  // Attribute names come from a static hint list: the label_kind snapshot
  // carries no attributes, and completion only assists.
  const attrIndex = createIndex(attrCandidates());
  // kind()'s pattern arg searches a wildcard-test hint, the non-rule kinds,
  // and every rule class in the snapshot.
  const kindIndex = $derived(targetIndex ? createIndex(kindCandidates(targetIndex.targets)) : null);
  const knownTargets = $derived(new Set((targetIndex?.targets ?? []).map((t) => t.label)));
  const initialExpr = untrack(() => (preview ? "//..." : EXAMPLES.query.Dependencies[0].expr));
  let root = $state<Expr>(parseQuery(initialExpr, "query"));
  let highlights = $state<HTMLPreElement>();
  // The Builder tree survives code edits until a successful conversion.
  let code = $state<{ draft: string; error: string | null } | null>({
    draft: initialExpr,
    error: null,
  });
  let noImplicit = $state(DEFAULT_FLAGS.noImplicit);
  let noTool = $state(DEFAULT_FLAGS.noTool);
  let buildFlags = $state("");
  let transitions = $state(false);
  let resultView = $state<ResultView>("raw");
  const outputFormat = $derived(outputFormatFor(kind, transitions));
  const kinds: QueryKind[] = ["query", "cquery", "aquery"];
  let feedback = $state("");
  let fbTimer: ReturnType<typeof setTimeout> | undefined;
  let qstate = $state<QueryState>(emptyQueryState());
  let graph = $state.raw<{ url: string; svg: string } | { error: string } | null>(null);
  let graphFit = $state(false);
  let graphZoom = $state(1);
  let graphPreview = $state<HTMLDivElement>();
  let graphDialog = $state<HTMLDialogElement>();
  let graphCanvas = $state<HTMLDivElement>();
  let viewEl = $state<HTMLElement>();
  let detailsEl = $state<HTMLDetailsElement>();

  // Each mounted view owns its lazy Graphviz worker and reuses it between layouts.
  const renderer = createGraphRenderer(() => new VizWorker());
  const controller = createQuery(
    untrack(() => workspace),
    { invoke },
    (s) => (qstate = s),
  );
  onDestroy(() => {
    controller.dispose();
    clearTimeout(fbTimer);
    renderer.dispose();
  });

  function resolveTargetLink(raw: string): string | null {
    if (!onselecttarget) return null;
    const trimmed = raw.trim();
    const key = trimmed.startsWith("@@//")
      ? trimmed.slice(2)
      : trimmed.startsWith("@//")
        ? trimmed.slice(1)
        : trimmed;
    return knownTargets.has(key) ? key : null;
  }

  let previousKind: QueryKind | undefined;
  $effect.pre(() => {
    if (kind === previousKind) return;
    previousKind = kind;
    resultView = kind === "query" ? "raw" : "table";
    untrack(() => {
      if (code) code.error = null;
    });
  });

  const flags = $derived<CommandFlags>({ noImplicit, noTool, flags: buildFlags });
  const serialized = $derived(serialize(root));
  const builderOk = $derived(serialized.ok);
  const builderText = $derived(serialized.ok ? serialized.text : "");
  const exprText = $derived(code?.draft ?? builderText);
  const errors = $derived(code === null ? validate(root, kind) : new Map<string, string>());
  const request = $derived(queryInputs(kind, exprText, outputFormat, flags));
  const command = $derived(
    code === null && !serialized.ok
      ? `(serialize error) ${serialized.error}`
      : commandLine(resultView === "graph" ? { ...request, output: "graph" } : request),
  );
  const valid = $derived(code === null ? builderOk && errors.size === 0 : codeValid(code.draft));
  const diverged = $derived(code !== null && codeDiverged(root, code.draft));
  const codeWarning = $derived(code !== null && (diverged || code.error !== null));

  $effect.pre(() => {
    const next = request;
    untrack(() => controller.select(next));
  });

  // Each editor owns one in-flight query for its workspace; other workspaces
  // run independently in the core.
  const busyReason = $derived(bazelAvailable ? null : "Bazel is not available");
  const canRun = $derived(valid && command !== "" && !busyReason && !qstate.running);
  const runBlockReason = $derived(
    qstate.running
      ? null
      : (busyReason ??
          (!valid
            ? code === null
              ? "fix the marked fields"
              : "enter a query expression"
            : command === ""
              ? "check option quoting and escapes"
              : null)),
  );

  // A failed first call applies to both views. Only Graph waits for the second.
  const current = $derived(
    resultView === "graph" && qstate.result?.exitCode === 0 ? qstate.graph : qstate,
  );
  const stored = $derived(current?.result);
  const waiting = $derived(qstate.running && !stored);
  const failedOutput = $derived.by(() => {
    if (!stored) return null;
    if (stored.exitCode !== 0)
      return {
        summary: `Query failed${stored.exitCode === null ? "" : ` (exit ${stored.exitCode})`}.`,
        tail: stored.stderrTail,
      };
    return null;
  });

  const RAW_LINE_CAP = 5000;
  const rows = $derived(
    kind === "cquery" && resultView === "table" && stored ? parseCqueryOutput(stored.stdout) : [],
  );
  const rawLines = $derived.by(() => {
    if (resultView !== "raw" || !stored) return [] as string[];
    const lines = stored.stdout.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
  });
  const rawShown = $derived(rawLines.slice(0, RAW_LINE_CAP));
  const rawMore = $derived(rawLines.length - rawShown.length);
  const resultCount = $derived.by(() => {
    if (!stored || failedOutput) return "";
    if (resultView === "table" && kind === "cquery")
      return `${rows.length} configured target${rows.length === 1 ? "" : "s"}`;
    if (resultView !== "raw") return "";
    return `${rawLines.length} ${kind === "query" ? "target" : "line"}${rawLines.length === 1 ? "" : "s"}`;
  });
  // Bazel can report graph warnings on stderr even when the query succeeds.
  const graphWarn = $derived.by(() => {
    if (resultView !== "graph" || !stored || failedOutput) return null;
    const lines = stored.stderrTail.split("\n").filter((l) => l.startsWith("WARNING"));
    return lines.length ? lines.join("\n") : null;
  });

  // The result owns the SVG blob URL. Never insert Graphviz markup into the DOM.
  $effect(() => {
    const result = qstate.graph?.result;
    graph = null;
    graphFit = false;
    if (!result || result.exitCode !== 0 || result.truncated || !result.stdout.trim()) return;

    // Leaving Graph cancels unfinished work. A completed layout survives tab changes.
    let url: string | undefined;
    $effect(() => {
      if (url) return;
      graph = null;
      if (resultView !== "graph") return;
      const showError = (error: string) => {
        graph = { error };
      };
      try {
        return renderer.render(
          result.stdout,
          (svg) => {
            url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
            graph = { url, svg };
          },
          showError,
        );
      } catch (error) {
        showError(String(error));
      }
    });
    return () => {
      if (graphDialog?.open) graphDialog.close();
      if (url) URL.revokeObjectURL(url);
    };
  });

  function toCode() {
    if (code) return;
    if (!serialized.ok) {
      setFeedback(`Cannot serialize the Builder expression: ${serialized.error}`);
      return;
    }
    code = { draft: serialized.text, error: null };
  }

  function toBuilder() {
    if (!code) return;
    if (!codeDiverged(root, code.draft)) {
      code = null;
      return;
    }
    const parsed = parse(code.draft, kind);
    if (!parsed.ok) {
      code.error = parsed.error;
      return;
    }
    const errs = validate(parsed.expr, kind);
    if (errs.size) {
      code.error = errs.values().next().value ?? "Invalid expression";
      return;
    }
    root = parsed.expr;
    code = null;
  }

  function run() {
    if (!canRun) return;
    void controller.run(request);
  }

  // Start the demo once, when the workspace first shows Query.
  let didAutorun = false;
  $effect(() => {
    if (!preview || !active || didAutorun || !canRun) return;
    didAutorun = true;
    if (kind === "query") resultView = "graph";
    run();
  });

  // Fit a moderate graph when the reduction still leaves its labels readable;
  // wider graphs keep their natural scale and scroll instead of shrinking to noise.
  function measureGraph(event: Event) {
    const image = event.currentTarget as HTMLImageElement;
    const width = graphPreview?.clientWidth ?? 0;
    graphFit = width > 0 && image.naturalWidth > 0 && image.naturalWidth <= width * 2;
    if (graphPreview && !graphFit) {
      graphPreview.scrollLeft = (graphPreview.scrollWidth - width) / 2;
    }
  }

  function traceArtifactProducer(path: string, owner: string) {
    code = { draft: producerQuery(path, owner), error: null };
  }

  // Mirrors the core's `validate_expr` so Run is never enabled for an
  // expression the command would reject. Tab/LF/CR stay allowed.
  // oxlint-disable-next-line no-control-regex -- control characters are the thing being rejected
  const CTRL_REJECT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
  function codeValid(draft: string): boolean {
    return (
      draft.trim() !== "" &&
      !draft.trimStart().startsWith("-") &&
      !CTRL_REJECT.test(draft) &&
      new TextEncoder().encode(draft).length <= 100_000
    );
  }

  // Only the browser demo runs examples on selection.
  function loadExample(expr: string) {
    root = parseQuery(expr, kind);
    if (code) code = { draft: expr, error: null };
    noImplicit = DEFAULT_FLAGS.noImplicit;
    noTool = DEFAULT_FLAGS.noTool;
    transitions = false;
    if (detailsEl) detailsEl.open = false;
    if (preview) void tick().then(run);
  }

  function revertToBuilder() {
    code = null;
  }

  function setFeedback(msg: string) {
    feedback = msg;
    clearTimeout(fbTimer);
    fbTimer = setTimeout(() => (feedback = ""), 3000);
  }

  const isMac = isMacPlatform();

  function onKey(e: KeyboardEvent) {
    if (
      !e.isComposing &&
      !e.repeat &&
      !e.shiftKey &&
      isPrimaryModifier(e, isMac) &&
      e.key === "Enter"
    ) {
      if (viewEl?.contains(e.target as Node) && canRun) {
        e.preventDefault();
        run();
      }
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<section bind:this={viewEl}>
  <div class="row view-head">
    <h1 class="view-title" id="query-heading">Query</h1>
  </div>
  <div class="tabs" role="tablist" aria-label="Query command">
    {#each kinds as value}
      <button
        type="button"
        role="tab"
        aria-selected={kind === value}
        onclick={() => {
          if (kind !== value) onkindchange(value);
        }}
      >
        {value}
      </button>
    {/each}
  </div>
  <section class="query-panel" aria-labelledby="query-heading">
    <div class="row query-panel-head">
      <div class="sub-switch" role="tablist" aria-label="Query mode">
        <button
          type="button"
          role="tab"
          aria-selected={code !== null}
          disabled={code === null && !builderOk}
          onclick={toCode}
        >
          Code
        </button>
        <button type="button" role="tab" aria-selected={code === null} onclick={toBuilder}>
          Builder
        </button>
      </div>
      <details
        class="query-examples"
        bind:this={detailsEl}
        open={
          typeof location !== "undefined" && new URLSearchParams(location.search).has("examples")
        }
      >
        <summary class="custom-summary button">
          <Bookmarks size={14} />
          <span>Examples</span>
          <span class="query-caret">
            <CaretDown size={12} />
          </span>
        </summary>
        <button
          type="button"
          class="plain query-examples-backdrop"
          tabindex="-1"
          aria-label="Close examples menu"
          onclick={() => {
            if (detailsEl) detailsEl.open = false;
          }}
        ></button>
        <div class="dd-menu query-examples-dropdown" role="menu" aria-label="Query examples">
          {#each Object.entries(EXAMPLES[kind]) as [title, examples]}
            <div class="stack query-examples-group">
              <div class="menu-label">{title}</div>
              {#each examples as example}
                <button
                  type="button"
                  class="menu-item stack query-example-item"
                  role="menuitem"
                  onclick={() => loadExample(example.expr)}
                >
                  <code>{example.name}</code>
                  <span class="label">{example.desc}</span>
                </button>
              {/each}
            </div>
          {/each}
        </div>
      </details>
    </div>
    {#if code === null}
      <div class="query-builder">
        <QueryExpr
          bind:node={root}
          queryKind={kind}
          {errors}
          searchIndex={targetIndex}
          {kindIndex}
          {attrIndex}
          context="Root"
        />
      </div>
    {:else}
      <div class="query-code-body">
        <pre
          aria-hidden="true"
          bind:this={highlights}
        >{#each highlightQuery(code.draft) as part}<span class="query-{part.color}">{part.text}</span>{/each}{"\u200b"}</pre>
        <textarea
          class="input mono"
          id="query-code-input"
          onscroll={({ currentTarget }) =>
            highlights?.scrollTo(currentTarget.scrollLeft, currentTarget.scrollTop)
          }
          aria-label="Bazel query expression"
          aria-invalid={!!code.error}
          aria-describedby={codeWarning ? "query-code-message" : undefined}
          spellcheck="false"
          autocomplete="off"
          value={code.draft}
          oninput={(event) => (code = { draft: event.currentTarget.value, error: null })}
        ></textarea>
        {#if codeWarning}
          <Notice
            id="query-code-message"
            tone={code.error ? "error" : "warning"}
            onaction={revertToBuilder}
            actionLabel="Revert to last Builder"
          >
            {code.error ?? "The edited query differs from the Builder expression."}
          </Notice>
        {/if}
      </div>
    {/if}
    <div class="query-shared">
      <div class="command-preview command">
        <pre
          class="code-block"
        ><code>{command || "Invalid options: check quoting and escapes."}</code></pre>
        <CopyButton text={command} label="Copy command line" disabled={!valid || command === ""} />
      </div>
      <div class="row wrap query-flags">
        {#if kind === "query"}
          <label class="query-check">
            <input type="checkbox" bind:checked={noImplicit} />
            <code>--noimplicit_deps</code>
          </label>
          <label class="query-check">
            <input type="checkbox" bind:checked={noTool} />
            <code>--notool_deps</code>
          </label>
        {:else}
          <label>
            Build options
            <input
              class="input mono"
              type="text"
              maxlength={16 * 1024}
              placeholder="--config=opt (use --flag=value)"
              bind:value={buildFlags}
            />
          </label>
          {#if kind === "cquery"}
            <label class="query-check">
              <input type="checkbox" bind:checked={transitions} /> Transitions
            </label>
          {/if}
        {/if}
        <div class="row wrap">
          {#if runBlockReason}
            <span class="text-xs dim">{runBlockReason}</span>
          {/if}
          <button
            type="button"
            class="button button-primary"
            disabled={!canRun}
            title={runBlockReason ?? "Run query"}
            onclick={run}
          >
            {qstate.running ? "Running…" : "Run"}
          </button>
        </div>
      </div>
    </div>
  </section>
  <section class="query-panel" aria-labelledby="query-results-heading">
    <div class="row query-panel-head query-results-head">
      <h2 id="query-results-heading">Results</h2>
      <div class="sub-switch" role="tablist" aria-label="Result view">
        <button
          type="button"
          role="tab"
          aria-selected={resultView === "raw"}
          onclick={() => (resultView = "raw")}
        >
          Raw
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={resultView !== "raw"}
          onclick={() => (resultView = kind === "query" ? "graph" : "table")}
        >
          {kind === "query" ? "Graph" : kind === "aquery" ? "Actions" : "Table"}
        </button>
      </div>
      <span class="push caption">{resultCount}</span>
    </div>
    {#if current?.error}
      <Notice tone="error">{current?.error}</Notice>
    {/if}
    {#if failedOutput}
      <Notice tone="error">
        <p>{failedOutput.summary}</p>
        {#if failedOutput.tail}
          <NoticeDetails text={failedOutput.tail} summary="Show Bazel output" />
        {/if}
      </Notice>
    {/if}
    {#if graphWarn && !stored?.truncated}
      <Notice tone="warning"><pre>{graphWarn}</pre></Notice>
    {/if}
    {#if
      stored && !failedOutput && (resultView === "raw" ? stored.stdoutTruncated : stored.truncated)
    }
      <Notice tone={resultView === "graph" ? "error" : "warning"}>
        {#if resultView === "raw"}
          Showing a truncated preview of the output.
        {:else if resultView === "graph"}
          Bazel truncated the graph output — it cannot be rendered.
        {:else if kind === "aquery"}
          Action data exceeds 32 MiB. Narrow the expression and run again.
        {:else}
          Bazel truncated this output.
        {/if}
      </Notice>
    {/if}
    {#if graph && "error" in graph}
      <Notice tone="error">{graph.error}</Notice>
    {/if}
    <div class="scroll-x">
      {#if waiting}
        <p class="query-empty" role="status">Running…</p>
      {:else if stored && !failedOutput}
        {#if resultView === "raw"}
          {#if rawLines.length === 0}
            <p class="query-empty">
              {kind === "aquery" ? "No actions matched." : "No targets matched."}
            </p>
          {:else}
            <div class="command-preview">
              <CopyButton text={stored.stdout} label="Copy output" />
              {#if kind === "query" && onselecttarget}
                <pre
                  class="code-block raw-output"
                >{#each rawShown as line, i}{#if i > 0}{"\n"}{/if}{const key = $derived(resolveTargetLink(line))}{#if key}<button type="button" class="table-link mono query-raw-link" onclick={() => onselecttarget?.(key)}>{line}</button>{:else}{line}{/if}{/each}</pre>
              {:else}
                <pre class="code-block raw-output">{rawShown.join("\n")}</pre>
              {/if}
            </div>
            {#if rawMore > 0}
              <p class="query-empty">… {rawMore.toLocaleString()} more lines not shown.</p>
            {/if}
          {/if}
        {:else if resultView === "table" && kind === "aquery"}
          {#if stored.actions}
            <TargetActions
              actions={stored.actions}
              error={null}
              oninputclick={traceArtifactProducer}
              showOwner
            />
          {/if}
        {:else if resultView === "table"}
          {#if !rows.length}
            <p class="query-empty">No configured targets matched.</p>
          {:else}
            <table class="lens-table">
              <thead>
                <tr>
                  <th scope="col">Label</th>
                  <th scope="col">Configuration</th>
                  {#if transitions}<th scope="col">Transitions</th>{/if}
                </tr>
              </thead>
              <tbody>
                {#each rows.slice(0, RAW_LINE_CAP) as row}
                  {const key = $derived(resolveTargetLink(row.label))}
                  <tr>
                    <td>
                      {#if key}
                        <button
                          type="button"
                          class="table-link mono"
                          onclick={() => onselecttarget?.(key)}
                        >
                          {row.label}
                        </button>
                      {:else}
                        <code>{row.label}</code>
                      {/if}
                    </td>
                    <td><code>{row.config}</code></td>
                    {#if transitions}
                      <td><pre>{row.transitions.join("\n")}</pre></td>
                    {/if}
                  </tr>
                {/each}
              </tbody>
            </table>
            {#if rows.length > RAW_LINE_CAP}
              <p class="query-empty">
                … {(rows.length - RAW_LINE_CAP).toLocaleString()} more rows not shown.
              </p>
            {/if}
          {/if}
        {:else if stored.truncated}
          <p class="query-empty">No graph to render.</p>
        {:else if graph && "error" in graph}
          <div class="command-preview">
            <CopyButton text={stored.stdout} label="Copy as DOT" />
            <pre class="code-block raw-output">{stored.stdout}</pre>
          </div>
        {:else if graph && "url" in graph}
          <div class="row wrap">
            <button
              type="button"
              class="button"
              onclick={() => {
                graphZoom = 1;
                graphDialog?.showModal();
                graphCanvas?.focus();
              }}
            >
              Open viewer
            </button>
            <CopyButton class="button" text={graph.svg} label="Copy as SVG" caption="Copy as SVG" />
            <CopyButton
              class="button"
              text={stored.stdout}
              label="Copy as DOT"
              caption="Copy as DOT"
            />
          </div>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll container needs focus for keyboard scrolling.) -->
          <div
            class="query-graph-preview"
            role="region"
            aria-label="Dependency graph preview"
            tabindex="0"
            bind:this={graphPreview}
          >
            <img
              class={["query-graph", { fit: graphFit }]}
              src={graph.url}
              alt="Dependency graph for the query"
              onload={measureGraph}
            />
          </div>
          <dialog
            class="query-graph-dialog"
            aria-label="Query dependency graph viewer"
            bind:this={graphDialog}
          >
            <div class="row query-graph-toolbar">
              <span>Graph</span>
              <button
                type="button"
                class="button"
                aria-label="Zoom out"
                disabled={graphZoom <= 0.25}
                onclick={() => (graphZoom = Math.max(0.25, graphZoom - 0.25))}
              >
                −
              </button>
              <button
                type="button"
                class="button"
                title="Reset to original size"
                onclick={() => (graphZoom = 1)}
              >
                {Math.round(graphZoom * 100)}%
              </button>
              <button
                type="button"
                class="button"
                aria-label="Zoom in"
                disabled={graphZoom >= 4}
                onclick={() => (graphZoom = Math.min(4, graphZoom + 0.25))}
              >
                +
              </button>
              <button type="button" class="button" onclick={() => graphDialog?.close()}>
                Close
              </button>
            </div>
            <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll container needs focus for keyboard scrolling.) -->
            <div
              class="grow scroll query-graph-canvas"
              role="region"
              aria-label="Graph canvas"
              tabindex="0"
              bind:this={graphCanvas}
            >
              <img src={graph.url} alt="Dependency graph for the query" style:zoom={graphZoom} />
            </div>
          </dialog>
        {:else if stored.stdout.trim() === ""}
          <p class="query-empty">No graph output.</p>
        {:else}
          <p class="query-empty" role="status">Rendering graph…</p>
        {/if}
      {:else if busyReason && !failedOutput && !current?.error}
        <p class="query-empty">Waiting — {busyReason}.</p>
      {:else if !failedOutput && !current?.error}
        <p class="query-empty">Select Run to fetch results.</p>
      {/if}
    </div>
  </section>
</section>
<div role="status" aria-live="polite" class={["query-feedback", { visible: !!feedback }]}>
  {feedback}
</div>
