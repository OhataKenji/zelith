<script lang="ts">
  import { isTauri } from "@tauri-apps/api/core";
  import { focusContent, focusList, isDetailEscape, onFocusKeydown, plainKey, rowKeydown } from "./lib/focus";
  import { installMenu, type MenuAction } from "./lib/menu";
  import { onMount, tick, untrack } from "svelte";
  import {
    ArrowClockwise,
    ArrowLeft,
    ArrowRight,
    CaretDown,
    CaretUp,
    ChartBar,
    ClockCounterClockwise,
    Folders,
    Gear,
    HardDrives,
    MagnifyingGlass,
    Package,
    SidebarSimple,
    TreeStructure,
  } from "phosphor-svelte";
  import { canRunPackage, canSend } from "./lib/session";
  import type { Session, SessionView } from "./lib/session";
  import {
    filterInvocations,
    historyEmptyMessage,
    invocationWorkspaceNames,
    matchesInvocationFilter,
    rowStatus,
    type InvocationRow,
  } from "./lib/invocation";
  import { zelithRunFlags } from "./lib/invocation/options";
  import { buildTree, packageContents } from "./lib/model";
  import { paletteQueryFor, type PaletteAction } from "./lib/palette";
  import { pageShortcut, pages, type Page } from "./lib/pages";
  import { isExternalTarget } from "./lib/target";
  import { createIndex } from "./lib/search";
  import { isMacPlatform, matchAppShortcut } from "./lib/shortcuts";
  import ResizableSidebar from "./lib/ResizableSidebar.svelte";
  import Tree from "./lib/Tree.svelte";
  import PackageView from "./lib/PackageView.svelte";
  import TargetView from "./lib/TargetView.svelte";
  import SettingsView from "./lib/SettingsView.svelte";
  import WorkspaceView from "./lib/WorkspaceView.svelte";
  import WorkspacePrompt from "./lib/WorkspacePrompt.svelte";
  import WorkspaceSwitcher from "./lib/WorkspaceSwitcher.svelte";
  import InvocationStatus from "./lib/InvocationStatus.svelte";
  import Notice from "./lib/Notice.svelte";
  import NoticeDetails from "./lib/NoticeDetails.svelte";
  import InvocationView from "./lib/InvocationView.svelte";
  import InvocationList from "./lib/InvocationList.svelte";
  import InvocationFilters from "./lib/InvocationFilters.svelte";
  import AnalyticsView from "./lib/AnalyticsView.svelte";
  import QueryView from "./lib/QueryView.svelte";
  import ModulesView from "./lib/ModulesView.svelte";
  import CommandPalette from "./lib/CommandPalette.svelte";
  import RunDialog from "./lib/RunDialog.svelte";
  import type { BazelCommand } from "./lib/types";

  let consoleComponent: Promise<typeof import("./lib/ConsoleView.svelte")> | undefined;
  function loadConsole() {
    return (consoleComponent ??= import("./lib/ConsoleView.svelte"));
  }

  let { view, session }: { view: SessionView; session: Session } =
    $props();

  const st = $derived(view.state);
  const workspacePath = $derived(st?.workspace ?? null);
  const core = $derived(view.core);
  const snap = $derived(view.snapshot);
  const tree = $derived(snap ? buildTree(snap.targets) : null);
  const targetIndex = $derived(snap ? createIndex(snap.targets) : null);
  const selection = $derived(view.selection);
  const selectedTarget = $derived(selection?.kind === "target" ? selection.label : null);
  const pkg = $derived.by(() => {
    if (view.page !== "targets" || selection?.kind !== "package") return null;
    const node = tree?.byPath.get(selection.path);
    return node ? packageContents(node) : null;
  });
  const missingPackage = $derived(view.page === "targets" && selection?.kind === "package" && !pkg);
  const invocation = $derived(view.invocation);

  let opening = $state(false);
  let switchError = $state<string | null>(null);
  const invocationFilter = $derived(view.invocationFilter);

  // One surface owns the overlay layer at a time: the workspace prompt, the
  // command palette, or the run dialog. `opening` stays independent.
  type Surface =
    | { kind: "workspace"; path: string }
    | { kind: "palette" }
    | { kind: "run"; cmd: BazelCommand; pattern: string; flags: string; notice?: string };
  let surface = $state<Surface | null>(null);

  let paletteQuery = $state("");
  const canOpenPalette = $derived(
    st !== null && (surface === null || surface.kind === "palette"),
  );
  const promptPath = $derived(surface?.kind === "workspace" ? surface.path : null);
  const promptInitial = $derived(promptPath ?? st?.workspace ?? core?.lastWorkspace ?? "");

  const isMac = isMacPlatform();
  const sidebars = $state({
    targets: { width: 210, hidden: false },
    history: { width: 250, hidden: false },
  });
  const sidebar = $derived(
    view.page === "targets" || (view.page === "history" && view.selectedInvocationId)
      ? sidebars[view.page] : null,
  );

  onMount(() => {
    if (isTauri()) {
      void installMenu(activate).catch((error) => { switchError = String(error); });
    }
  });

  function toggleSidebar(event: Event) {
    if (!st || !sidebar || surface || event.defaultPrevented) return;
    event.preventDefault();
    if (!sidebar.hidden && document.activeElement?.closest("#workspace-sidebar")) {
      focusContent();
    }
    sidebar.hidden = !sidebar.hidden;
  }

  const pageIcons = {
    workspace: HardDrives,
    targets: Folders,
    modules: Package,
    query: TreeStructure,
    history: ClockCounterClockwise,
    analytics: ChartBar,
    settings: Gear,
  } satisfies Record<Page, typeof Folders>;

  const filteredInvocations = $derived(filterInvocations(view.invocationRows, invocationFilter));
  const position = $derived(filteredInvocations.findIndex(row => row.record.id === view.selectedInvocationId));
  // Keep the sidebar small even when the selected day contains thousands of runs.
  const firstNeighbor = $derived(Math.max(0, Math.min(position - 20, filteredInvocations.length - 41)));
  const neighbors = $derived(filteredInvocations.slice(firstNeighbor, firstNeighbor + 41));
  const workspaceNames = $derived(invocationWorkspaceNames(neighbors));
  let lastInvocation = $state<string | null>(null);
  let listRange = $state.raw<{ start: number; end: number } | null>(null);
  let pendingScroll: number | null = null;
  let timeline = $state<HTMLDivElement>();
  let sidebarList = $state<HTMLUListElement>();

  const detailId = $derived(view.page === "history" ? view.selectedInvocationId : null);
  // A chart day or filter edit starts a new list, even after Clear all.
  $effect.pre(() => {
    void invocationFilter;
    void workspacePath;
    lastInvocation = null;
    listRange = null;
    pendingScroll = null;
  });
  $effect(() => {
    if (detailId) {
      lastInvocation = detailId;
      pendingScroll ??= 0;
      if (sidebarList && !sidebar?.hidden && position >= 0)
        sidebarList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }
  });
  $effect(() => {
    // A palette pin can move when the full list arrives. Restore only once.
    if (!timeline || !lastInvocation || pendingScroll === null || view.historyLoading) return;
    const row = timeline.querySelector('[aria-current="true"]');
    if (!row) return;
    timeline.scrollTop = pendingScroll;
    row.scrollIntoView({ block: "nearest" });
    pendingScroll = null;
  });

  function showList() {
    session.showInvocationList();
    void tick().then(focusList);
  }

  function openDetail(id: string) {
    pendingScroll = timeline?.scrollTop ?? 0;
    session.selectInvocation(id);
    void tick().then(focusContent);
  }
  const historyEmpty = $derived(historyEmptyMessage(invocationFilter));
  const showHistorySelection = $derived(!invocation || matchesInvocationFilter(invocation, invocationFilter));

  function startWithZelithFlags(cmd: BazelCommand, pattern: string) {
    session.start(cmd, pattern, zelithRunFlags(core?.besEndpoint ?? null));
  }

  function openRunDialog(
    cmd: BazelCommand,
    pattern: string,
    flags = zelithRunFlags(core?.besEndpoint ?? null),
    notice?: string,
  ) {
    surface = { kind: "run", cmd, pattern, flags, notice };
  }

  function openWorkspacePrompt(path = "") {
    if (opening) return;
    switchError = null;
    surface = { kind: "workspace", path };
  }

  function closeWorkspacePrompt() {
    if (surface?.kind === "workspace") surface = null;
  }

  // Registered workspaces switch in place; anything else (BES history paths)
  // goes through the prompt so a stray click cannot start `bazel query //...`.
  async function switchWorkspace(path: string) {
    const registered = core?.workspaces.find((w) => w.workspace === path);
    if (!registered) {
      openWorkspacePrompt(path);
      return;
    }
    if (opening) return;
    opening = true;
    switchError = null;
    try {
      const ok = await session.openWorkspace(registered.workspace, registered.scope);
      if (ok && surface?.kind === "workspace") surface = null;
    } catch (e) {
      switchError = String(e);
    } finally {
      opening = false;
    }
  }

  // A workspace switch or loss clears workspace-scoped state and transient
  // surfaces; an explicit workspace prompt keeps its path for the next attempt.
  $effect(() => {
    void workspacePath;
    switchError = null;
    untrack(() => {
      if (surface?.kind === "run" || surface?.kind === "palette") {
        surface = null;
      }
    });
  });

  // A repeated ⌘O keeps the path already typed; explicit workspace picks
  // may still replace the prompt. With no workspace the prompt is already
  // the whole view, so the shortcut must not remount it.
  function openWorkspaceShortcut() {
    if (st && surface?.kind !== "workspace") openWorkspacePrompt("");
  }

  // An open run form keeps its edits; the prompt owns the keyboard too.
  function openRunShortcut() {
    if (!canOpenPalette || missingPackage) return;
    if (pkg) {
      if (canRunPackage(view, pkg)) {
        openRunDialog(pkg.primaryCmd, pkg.pattern);
      }
    } else {
      openRunDialog("build", selectedTarget ?? "//...");
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    switch (matchAppShortcut(event, isMac)) {
      case "open-workspace":
        event.preventDefault();
        openWorkspaceShortcut();
        break;
      case "run":
        if (!st) return;
        event.preventDefault();
        openRunShortcut();
        break;
      case "toggle-sidebar":
        toggleSidebar(event);
        break;
    }
    if (surface) return;
    if (isDetailEscape(event)) returnToList(event);
    else if (view.page === "history") invocationKeydown(event);
  }

  function invocationKeydown(event: KeyboardEvent) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !plainKey(event)) return;
    if (event.key === "/" && timeline && !target.closest("input,textarea,select,[contenteditable]")) {
      event.preventDefault();
      timeline.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    } else if (event.key === "Escape" && sidebarList?.contains(target)) {
      returnToList(event);
    } else if (detailId && target.matches("main")) {
      stepInvocation(event);
    }
  }

  function stepInvocation(event: KeyboardEvent) {
    if (position < 0 || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const next = filteredInvocations[position + (event.key === "ArrowUp" ? -1 : 1)];
    if (next && !event.repeat) session.selectInvocation(next.record.id);
  }

  function returnToList(event: KeyboardEvent) {
    if (!sidebar && view.page !== "modules") return;
    event.preventDefault();
    if (detailId) return showList();
    if (sidebar) sidebar.hidden = false;
    void tick().then(focusList);
  }

  function activate(destination: MenuAction) {
    if (!canOpenPalette || (!surface && document.querySelector("dialog[open]"))) return;
    if (destination === "quick-open" || destination === "commands") {
      paletteQuery = paletteQueryFor(destination, surface?.kind === "palette" ? paletteQuery : "");
      surface = { kind: "palette" };
    } else if (surface === null) {
      selectPage(destination);
    }
  }

  async function onPaletteSelect(action: PaletteAction) {
    switch (action.kind) {
      case "page":
        selectPage(action.page);
        break;
      case "run":
        openRunShortcut();
        break;
      case "refresh":
        session.refresh();
        break;
      case "open-workspace":
        openWorkspacePrompt("");
        break;
      case "target":
        selectTarget(action.label);
        await tick();
        if (surface === null && view.page === "targets" && selectedTarget === action.label) {
          focusContent();
        }
        break;
      case "invocation":
        session.selectInvocation(action.row);
        await tick();
        if (
          surface === null &&
          view.page === "history" &&
          view.selectedInvocationId === action.row.record.id
        ) {
          focusContent();
        }
        break;
    }
  }

  function selectPage(page: Page) {
    surface = null;
    if (page === "history") return showList();
    session.showPage(page);
    void tick().then(() => {
      if (view.page === page && !surface) focusList();
    });
  }

  function selectTarget(label: string) {
    session.select({ kind: "target", label });
  }
</script>

<svelte:window onkeydowncapture={onFocusKeydown} onkeydown={onWindowKeydown} />

{#snippet invocationRow(row: InvocationRow)}
  {@const { record, zelithOwnedInvocation } = row}
  {@const startedAt = new Date(record.startedAt ?? NaN)}
  {@const status = rowStatus(row)}
  {@const active = view.selectedInvocationId === record.id}
  {@const workspace = zelithOwnedInvocation?.workspace ?? record.workspace}
  <li>
    <button
      class="selectable invocation-row"
      data-list-row
      onkeydown={rowKeydown}
      title={`${record.cmd ?? "Command not recorded"} ${record.commandArguments ?? record.id} — ${status.label}${workspace ? ` — ${workspace}` : ""}`}
      aria-label={`${record.cmd ?? "Command not recorded"} ${record.commandArguments ?? record.id}: ${status.label}${workspace ? ` — ${workspace}` : ""}`}
      class:selected={active}
      aria-current={active ? "true" : undefined}
      onclick={() => session.selectInvocation(record.id)}
    >
      <span class="row invocation-label">
        <InvocationStatus {...status} compact />
        <span class="invocation-arguments"><strong>{record.cmd ?? "?"}</strong> {record.commandArguments ?? record.id}</span>
      </span>
      <span class="row invocation-meta">
        <span class="truncate" title={workspace}>{workspace && workspaceNames.get(workspace)}</span>
        {#if Number.isFinite(startedAt.getTime())}
          <time class="invocation-time" datetime={startedAt.toISOString()}>
            {startedAt.toLocaleString([], {
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })}
          </time>
        {:else}
          <span class="invocation-time">Time not recorded</span>
        {/if}
      </span>
    </button>
  </li>
{/snippet}

<div class="stack win">
  <header class="toolbar" data-focus-region="toolbar" tabindex="-1">
    <div class="toolbar-context">
      <div class="app-brand">
        <img src="{import.meta.env.BASE_URL}favicon.svg" width="22" height="22" alt="Zelith" />
      </div>
      <div class="sidebar-toggle-slot">
        {#if st && sidebar && surface?.kind !== "workspace"}
          {@const action = sidebar.hidden ? "Show sidebar" : "Hide sidebar"}
          <button
            type="button"
            class="button button-ghost icon-button dim"
            aria-label={action}
            aria-controls="workspace-sidebar"
            aria-expanded={!sidebar.hidden}
            title={`${action} (${isMac ? "⌘B" : "Ctrl+B"})`}
            onclick={toggleSidebar}
          >
            <SidebarSimple size={17} />
          </button>
        {/if}
      </div>
      <WorkspaceSwitcher
        workspace={st?.workspace ?? null}
        {opening}
        onswitch={switchWorkspace}
        onopennew={() => openWorkspacePrompt()}
        onreturn={st && surface?.kind === "workspace" ? closeWorkspacePrompt : undefined}
      />
      {#if st && surface?.kind !== "workspace"}
        <div class="page-navigation">
          <button
            type="button"
            class="button button-ghost icon-button"
            aria-label="Go back"
            title="Go back"
            disabled={!view.canGoBack}
            onclick={() => session.navigate("back")}
          >
            <ArrowLeft size={17} />
          </button>
          <button
            type="button"
            class="button button-ghost icon-button"
            aria-label="Go forward"
            title="Go forward"
            disabled={!view.canGoForward}
            onclick={() => session.navigate("forward")}
          >
            <ArrowRight size={17} />
          </button>
        </div>
      {/if}
    </div>
    {#if st !== null}
      <button
        type="button"
        class="row caption toolbar-search"
        aria-label="Find target or invocation"
        disabled={!canOpenPalette}
        onclick={() => activate("quick-open")}
      >
        <MagnifyingGlass size={15} />
        <span class="truncate grow">Find target or invocation…</span>
        {#if isTauri()}<kbd class="dim no-shrink toolbar-search-kbd">{isMac ? "⌘P" : "Ctrl+P"}</kbd>{/if}
      </button>
    {/if}
  </header>

  {#if view.error}<Notice tone="error">{view.error}</Notice>{/if}
  {#if switchError}<Notice tone="error">{switchError}</Notice>{/if}
  {#if core?.besError}
    <Notice tone={core.besEndpoint ? "warning" : "error"}>BES receiver: {core.besError}</Notice>
  {/if}

  {#if core === null}
    <div class="content dim">loading…</div>
  {:else if st === null || surface?.kind === "workspace"}
    <main class="content" data-focus-region="content" tabindex="-1" aria-label="Open workspace">
      {#key promptPath ?? "initial"}
        <WorkspacePrompt
          initial={promptInitial}
          initialScope={{ include: ["//..."] }}
          bazelAvailable={core.bazel !== null}
          besEndpoint={core.besEndpoint}
          bind:opening
          onopen={session.openWorkspace}
          onclose={st ? closeWorkspacePrompt : undefined}
        />
      {/key}
    </main>
  {/if}
  {#if core && st}
    <div class="lens-workspace" hidden={surface?.kind === "workspace"}>
      <nav data-focus-region="navigation" class="stack rail" aria-label="Pages">
        {#each pages as { id, label } (id)}
          {@const Icon = pageIcons[id]}
          <button
            type="button"
            class="button button-ghost rail-btn"
            class:rail-settings={id === "settings"}
            title={isTauri() ? `${label} (${pageShortcut(id, isMac)})` : label}
            aria-label={label}
            aria-current={view.page === id ? "page" : undefined}
            onclick={() => selectPage(id)}
          >
            <Icon size={19} />
            <span class="rail-lbl">{label}</span>
          </button>
        {/each}
      </nav>

      {#if sidebar}
        <ResizableSidebar hidden={sidebar.hidden} bind:preferred={sidebar.width}>
          {#if view.page === "targets"}
            <div class="row wrap sidebar-head">
              <h2>Targets</h2>
              <button
                type="button"
                class="button button-ghost icon-button"
                aria-label="Refresh targets"
                title="Refresh targets"
                onclick={session.refresh}
                disabled={view.snapshotLoading}
              >
                <ArrowClockwise size={14} />
              </button>
            </div>
            <div class="sidebar-body">
              {#if snap && tree}
                <Tree root={tree.root} {selection} onselect={session.select} />
              {:else if view.snapshotLoading}
                <p class="dim">Loading targets…</p>
              {/if}
            </div>
          {:else}
            <div class="sidebar-body">
              <ul class="list" aria-label="Matching invocations" bind:this={sidebarList}>
                {#each neighbors as row (row.record.id)}
                  {@render invocationRow(row)}
                {:else}
                  {#if !view.invocationsError}<li class="caption empty-row">{historyEmpty}</li>{/if}
                {/each}
              </ul>
            </div>
          {/if}
        </ResizableSidebar>
      {/if}

      {#snippet pageContent()}
        {#if view.page === "workspace"}
          <div class="page-center">
            {#key st.workspace}
              <WorkspaceView
                workspace={st.workspace}
                info={view.workspaceInfo}
                loading={view.workspaceInfoLoading}
                error={view.workspaceInfoError}
                onretry={session.loadWorkspaceInfo}
              />
            {/key}
          </div>
        {:else if view.page === "settings"}
          <div class="page-center">
            {#key st.workspace}
              <SettingsView
                workspace={st.workspace}
                scope={st.scope}
                besEndpoint={core.besEndpoint}
                onsavescope={(scope) => session.openWorkspace(st.workspace, scope)}
              />
            {/key}
          </div>
        {:else if view.page === "targets"}
          {#if snap?.meta.status === "partial"}
            <Notice tone="warning" onaction={view.snapshotLoading ? undefined : session.refresh}>
              Partial target list{view.snapshotError ? ` — ${view.snapshotError}` : ""}
            </Notice>
          {:else if snap && view.snapshotError}
            <Notice tone="warning" onaction={session.refresh}>
              Refresh failed — showing the target list from {new Date(
                snap.meta.fetchedAt,
              ).toLocaleTimeString()} ({view.snapshotError})
            </Notice>
          {/if}
          {#if snap}
            <div class="page-center">
              {#if selectedTarget !== null}
                {@const detail = view.targetDetail?.target.label === selectedTarget ? view.targetDetail : null}
                {@const target = detail?.target ?? snap.targets.find((item) => item.label === selectedTarget)}
                {#if target}
                  {#if detail?.status === "partial"}
                    <Notice tone="warning">Some target details could not be loaded.</Notice>
                  {/if}
                  {#key `${selectedTarget}:${snap.meta.fetchedAt}`}
                    <TargetView
                      index={snap}
                      {target}
                      {detail}
                      canLoadExternal={isTauri()}
                      tabData={view.targetTabData}
                      tabError={view.targetTabError}
                      tab={view.targetTab}
                      targetBuild={view.targetBuild}
                      onshowbuild={session.setShowBuild}
                      flags={view.targetFlags}
                      wsRoot={st.workspace}
                      canRun={canSend(view, selectedTarget)}
                      onselect={selectTarget}
                      onrun={startWithZelithFlags}
                      onopenflags={openRunDialog}
                      ontab={session.setTargetTab}
                      onapply={session.applyTargetFlags}
                    />
                  {/key}
                {/if}
                {#if !target && !isExternalTarget(selectedTarget)}
                  <p class="dim">Not Found — {selectedTarget}</p>
                {:else if !detail && view.targetDetailError}
                  <Notice
                    tone="error"
                    onaction={() =>
                      view.snapshotError ? session.refresh() : selectTarget(selectedTarget)}
                  >
                    Could not load target details: {view.targetDetailError}
                  </Notice>
                {:else if !detail}
                  <p class="dim">Loading target details…</p>
                {/if}
              {:else if pkg}
                {#key pkg.pattern}
                  <PackageView
                    {pkg}
                    onfolder={(path) => session.select({ kind: "package", path })}
                    canRun={canRunPackage(view, pkg)}
                    onselect={selectTarget}
                    onrun={startWithZelithFlags}
                    onopenflags={openRunDialog}
                  />
                {/key}
              {:else if selection?.kind === "package"}
                <p class="dim">Not Found — //{selection.path}</p>
              {/if}
            </div>
          {:else if view.snapshotLoading}
            <p class="dim">Loading targets…</p>
          {:else if view.snapshotError}
            <div class="target-recovery stack-spaced">
              <Folders size={32} aria-hidden="true" />
              <div role="alert"><h1 class="view-title">Could not load targets</h1></div>
              <p class="flush">Check that these patterns match packages in this workspace.</p>
              <pre class="mono">{st.scope.include.join("\n")}</pre>
              <div class="row wrap">
                <button type="button" class="button button-primary" onclick={() => selectPage("settings")}>Edit target patterns</button>
                <button type="button" class="button" onclick={session.refresh}>Retry</button>
              </div>
              <NoticeDetails text={view.snapshotError} preClass="code-block" />
            </div>
          {/if}
        {:else if view.page === "history"}
          {#if view.invocationsError}
            <Notice tone="error" onaction={session.loadInvocations}>
              Could not load history: {view.invocationsError}
            </Notice>
          {/if}
          {#if !view.selectedInvocationId}
            {#key st.workspace}
              <div class="pane scroll invocation-list" bind:this={timeline}>
                <div class="page-center">
                  <InvocationFilters history workspace={st.workspace} value={invocationFilter}
                    onchange={session.setInvocationFilter} />
                  <InvocationList rows={filteredInvocations} filter={invocationFilter} bind:range={listRange}
                    loading={view.historyLoading} unavailable={!!view.invocationsError} selectedId={lastInvocation}
                    onselect={openDetail} onkeydown={rowKeydown} />
                </div>
              </div>
            {/key}
          {:else}
            <div class="row no-shrink invocation-nav">
              <button type="button" class="button button-ghost" onclick={showList}>
                <ArrowLeft size={15} /> Invocations
              </button>
              <span class="push caption" aria-live="polite">
                {#if position >= 0 && !view.invocationsError && !view.historyLoading}
                  {position + 1} of {filteredInvocations.length}
                {/if}
              </span>
              {#each [-1, 1] as step}
                {@const next = position >= 0 ? filteredInvocations[position + step] : undefined}
                {@const Icon = step < 0 ? CaretUp : CaretDown}
                {@const action = step < 0 ? "Previous invocation" : "Next invocation"}
                <button type="button" class="button button-ghost icon-button" disabled={!next}
                  title={action} aria-label={action}
                  onclick={() => next && session.selectInvocation(next.record.id)}>
                  <Icon size={15} />
                </button>
              {/each}
            </div>
          {#if showHistorySelection && invocation?.zelithOwnedInvocation?.console}
            {#key `${invocation.zelithOwnedInvocation.workspace}:${invocation.zelithOwnedInvocation.id}`}
              <div class="console-container">
                {#await loadConsole() then { default: ConsoleView }}
                  <ConsoleView
                    record={invocation.record}
                    zelithOwnedInvocation={invocation.zelithOwnedInvocation}
                    onstop={session.stop}
                  />
                {/await}
              </div>
            {/key}
          {:else if showHistorySelection && (invocation || !view.invocationsError)}
            {#key `${st.workspace}:${view.selectedInvocationId}`}
              <InvocationView
                {view}
                reload={session.loadDetail}
                onstop={session.stop}
                onrerun={openRunDialog}
                onselecttarget={selectTarget}
                ontestlog={session.setTestLog}
                ontab={session.setInvocationTab}
                oncompare={session.setCompareTarget}
              />
            {/key}
          {/if}
          {/if}
        {/if}
        <div class="page-center" hidden={view.page !== "query"}>
          {#key st.workspace}
            <QueryView
              kind={view.queryKind}
              onkindchange={session.setQueryKind}
              {targetIndex}
              workspace={st.workspace}
              bazelAvailable={core !== null && core.bazel !== null}
              onselecttarget={selectTarget}
            />
          {/key}
        </div>
        <div class="page-center" hidden={view.page !== "analytics"}>
          {#key st.workspace}
            <AnalyticsView
              workspace={st.workspace}
              active={view.page === "analytics"}
              invocations={view.invocations}
              value={view.analyticsFilter}
              breakdown={view.breakdown}
              onbreakdownchange={session.setBreakdown}
              onchange={session.setAnalyticsFilter}
              onselectday={session.openHistoryDay}
            />
          {/key}
        </div>
      {/snippet}

      {#if view.page === "modules" && view.modules}
        {#key st.workspace}
          <ModulesView
            view={view.modules}
            missingKey={view.missingModule}
            bazelAvailable={core.bazel !== null}
            onload={session.loadModules}
            onselect={session.selectModule}
            onexplain={session.explainModule}
          />
        {/key}
      {/if}
      <main
        data-focus-region={view.page === "history" && !view.selectedInvocationId ? "list" : "content"}
        class="content"
        class:invocation-content={view.page === "history"}
        tabindex="-1"
        aria-label={view.page === "targets" ? (selectedTarget ?? "Targets") : undefined}
        hidden={view.page === "modules" && Boolean(view.modules)}
      >
        {@render pageContent()}
      </main>

    </div>

    <CommandPalette
      bind:query={paletteQuery}
      open={surface?.kind === "palette"}
      {targetIndex}
      workspace={st.workspace}
      paletteInvocations={session.paletteInvocations}
      invocations={view.paletteRows}
      canRun={!missingPackage && (pkg ? canRunPackage(view, pkg) : canSend(view, selectedTarget ?? "//..."))}
      canRefresh={Boolean(st && core?.bazel && !view.snapshotLoading)}
      {isMac}
      onselect={onPaletteSelect}
      onclose={() => {
        if (surface?.kind === "palette") surface = null;
      }}
    />
    {#if surface?.kind === "run"}
      <RunDialog
        workspace={st.workspace}
        cmd={surface.cmd}
        pattern={surface.pattern}
        flags={surface.flags}
        notice={surface.notice}
        {targetIndex}
        canRun={(pattern) => canSend(view, pattern)}
        onrun={(cmd, pattern, flags) => session.start(cmd, pattern, flags)}
        onclose={() => {
          if (surface?.kind === "run") surface = null;
        }}
      />
    {/if}
  {/if}
</div>
