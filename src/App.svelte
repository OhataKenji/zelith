<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { isTauri } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import AppView from "./AppView.svelte";
  import { COMMANDS } from "./lib/commands";
  import type { CliDestination } from "./lib/navigation";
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
    const label = "//rates:rate_server";
    if (!view.snapshot?.targets.some((target) => target.label === label)) return;
    previewTargetSeeded = true;
    session.select({ kind: "target", label });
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
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let pending = Promise.resolve();

    function receiveCliDestination() {
      pending = pending
        .then(async () => {
          if (disposed) return;
          const destination = await invoke<CliDestination | null>(COMMANDS.takeCliDestination);
          if (!disposed && destination) session.openCliDestination(destination);
        })
        .catch(() => {});
      return pending;
    }

    async function initialize() {
      if (!preview && isTauri()) {
        // Listen before reading the slot. Apply a startup link before the session restores preferences.
        const remove = await listen<null>("cli-open", receiveCliDestination).catch(() => undefined);
        if (disposed) {
          remove?.();
          return;
        }
        unlisten = remove;
        await receiveCliDestination();
      }
      await session.init(startupSpan);
    }

    void initialize().catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      session.dispose();
    };
  });
</script>

<AppView {view} {session} {preview} />
