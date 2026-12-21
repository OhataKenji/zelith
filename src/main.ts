import { isTauri } from "@tauri-apps/api/core";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { initTelemetry } from "./lib/telemetry.ts";

const preview =
  import.meta.env.MODE === "preview" ||
  (import.meta.env.DEV && new URLSearchParams(location.search).has("preview"));

if (!isTauri() && preview) {
  const { installPreview } = await import("./preview");
  installPreview();
}

// Fast no-op in release builds and the preview; never blocks startup on failure.
await initTelemetry();

// The entry HTML always includes the mount element.
mount(App, { target: document.getElementById("app-root")! });
