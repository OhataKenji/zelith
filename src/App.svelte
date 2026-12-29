<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import AppView from "./AppView.svelte";
  import { createSession, emptyView } from "./lib/session";
  import { invoke, type Span } from "./lib/tracing";

  const {
    startupSpan = null,
    preview = false,
  }: {
    startupSpan?: Span | null;
    preview?: boolean;
  } = $props();

  const requestedPage =
    typeof location === "undefined" ? null : new URLSearchParams(location.search).get("view");
  const validPage =
    requestedPage === "targets" ||
    requestedPage === "history" ||
    requestedPage === "analytics" ||
    requestedPage === "query" ||
    requestedPage === "modules" ||
    requestedPage === "settings"
      ? requestedPage
      : undefined;
  const initialPage = validPage ?? untrack(() => (preview ? "targets" : undefined));
  let view = $state.raw(emptyView(initialPage));
  let previewTargetSeeded = false;
  let previewModuleSeeded = false;
  const session = createSession(
    {
      invoke,
      listen: <T>(event: string, callback: (payload: T) => void) =>
        listen<T>(event, (e) => callback(e.payload)),
    },
    (next) => {
      view = next;
    },
    initialPage,
  );

  $effect(() => {
    if (!preview || previewTargetSeeded || view.page !== "targets" || view.selection) return;
    const binary = view.snapshot?.targets.find((target) => target.ruleClass === "cc_binary");
    if (!binary) return;
    previewTargetSeeded = true;
    session.select({ kind: "target", label: binary.label });
    session.setTargetTab("actions");
  });

  $effect(() => {
    if (!preview || previewModuleSeeded || view.page !== "modules" || !view.modules) return;
    const { snapshot, busy, loadError, selected } = view.modules;
    if (!snapshot) {
      if (!busy && !loadError) void session.loadModules();
      return;
    }
    // Show a direct dependency with extension usages and generated repositories.
    const featured = snapshot.root.dependencies.find((module) => module.name === "rules_python");
    previewModuleSeeded = true;
    if (!selected && featured) session.selectModule(featured.key);
  });

  onMount(() => {
    void session.init(startupSpan).catch(() => {});
    return () => session.dispose();
  });
</script>

<AppView {view} {session} {preview} />
