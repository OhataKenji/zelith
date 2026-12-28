<script lang="ts">
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import AppView from "./AppView.svelte";
  import { createSession, emptyView } from "./lib/session";
  import { invoke, type Span } from "./lib/tracing";

  const { startupSpan = null }: { startupSpan?: Span | null } = $props();

  const requestedPage = typeof location === "undefined"
    ? null
    : new URLSearchParams(location.search).get("view");
  const initialPage =
    requestedPage === "targets" ||
    requestedPage === "history" ||
    requestedPage === "analytics" ||
    requestedPage === "query" ||
    requestedPage === "modules" ||
    requestedPage === "settings"
      ? requestedPage
      : undefined;
  let view = $state.raw(emptyView(initialPage));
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
  onMount(() => {
    void session.init(startupSpan).then(
      () => startupSpan?.end(),
      () => startupSpan?.end(true),
    );
    return () => session.dispose();
  });
</script>

<AppView {view} {session} />
