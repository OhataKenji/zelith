<script lang="ts">
  import { onMount } from "svelte";
  import { isTauri } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import AppView from "./AppView.svelte";
  import { isBrowserPreview } from "./lib/preview-mode";
  import { createSession, emptyView } from "./lib/session";
  import { invoke, type Span } from "./lib/tracing";

  const { startupSpan = null }: { startupSpan?: Span | null } = $props();

  const searchParams = typeof location === "undefined"
    ? new URLSearchParams()
    : new URLSearchParams(location.search);
  const requestedPage = searchParams.get("view");
  const preview = isBrowserPreview(searchParams, import.meta.env, isTauri());
  const validPage =
    requestedPage === "targets" ||
    requestedPage === "history" ||
    requestedPage === "analytics" ||
    requestedPage === "query" ||
    requestedPage === "modules" ||
    requestedPage === "settings"
      ? requestedPage
      : undefined;
  const initialPage = validPage ?? (preview ? "query" : undefined);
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
  // The browser demo should open Targets on a rich action inspector, not an
  // empty pane. A compiled binary has the densest action data in most Bazel repos.
  $effect(() => {
    if (
      !preview ||
      previewTargetSeeded ||
      view.page !== "targets" ||
      view.selection ||
      !view.snapshot
    )
      return;
    const { targets } = view.snapshot;
    const featured =
      targets.find((target) => target.ruleClass === "cc_binary") ??
      targets.find((target) => target.ruleClass.endsWith("_binary")) ??
      targets[0];
    if (!featured) return;
    previewTargetSeeded = true;
    session.select({ kind: "target", label: featured.label });
    session.setTargetTab("actions");
  });

  // Once the demo opens Modules, feature the direct dependency with the
  // richest extension surface so the inspector and repository list are visible.
  $effect(() => {
    if (
      !preview ||
      previewModuleSeeded ||
      view.page !== "modules" ||
      !view.modules?.snapshot ||
      view.modules.selected
    )
      return;
    const featured = view.modules.snapshot.root.dependencies.toSorted(
      (a, b) =>
        (b.extensionUsages?.length ?? 0) - (a.extensionUsages?.length ?? 0) ||
        b.dependencies.length - a.dependencies.length,
    )[0];
    if (!featured) return;
    previewModuleSeeded = true;
    session.selectModule(featured.key);
  });

  onMount(() => {
    void session
      .init(startupSpan)
      .then(() => {
        // Preview data is free to load; production keeps the explicit cold-cache action.
        if (!preview) return;
        void session.loadModules();
      })
      .catch(() => {});
    return () => session.dispose();
  });
</script>

<AppView {view} {session} {preview} />
