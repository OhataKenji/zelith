import { isTauri } from "@tauri-apps/api/core";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { initTracing } from "./lib/tracing";

const startupSpan = await initTracing(import.meta.env.DEV);

const preview =
  import.meta.env.MODE === "preview" ||
  (import.meta.env.DEV && new URLSearchParams(location.search).has("preview"));

if (!isTauri() && preview) {
  const { installPreview } = await import("./preview");
  installPreview();
}

// The entry HTML always includes the mount element.
mount(App, {
  target: document.getElementById("app-root")!,
  props: { startupSpan },
});
