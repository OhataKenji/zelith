import { isTauri } from "@tauri-apps/api/core";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { isBrowserPreview } from "./lib/preview-mode";
import { initTracing } from "./lib/tracing";

const startupSpan = await initTracing(import.meta.env.DEV);
const preview = isBrowserPreview(new URLSearchParams(location.search), import.meta.env, isTauri());

if (preview) {
  const { installPreview } = await import("./preview");
  installPreview();
}

// The entry HTML always includes the mount element.
mount(App, {
  target: document.getElementById("app-root")!,
  props: { startupSpan },
});
