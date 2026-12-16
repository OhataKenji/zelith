<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import AppView from "./AppView.svelte";
  import { createSession, emptyView } from "./lib/session";

  let { preview = false }: { preview?: boolean } = $props();
  const requestedPage = typeof location === "undefined"
    ? null
    : new URLSearchParams(location.search).get("view");
  const initialPage =
    requestedPage === "targets" ||
    requestedPage === "impact" ||
    requestedPage === "analytics" ||
    requestedPage === "query" ||
    requestedPage === "modules"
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
  let openedSample = false;
  $effect(() => {
    if (preview && !openedSample && view.snapshot) {
      openedSample = true;
      if (requestedPage === "build") session.exploreBuild("//rates:rate_server");
      if (requestedPage === "runfiles") session.exploreBuild("//dispatch:quote");
    }
  });
  onMount(() => {
    void session.init();
    return () => session.dispose();
  });
</script>

<AppView {view} {session} />
