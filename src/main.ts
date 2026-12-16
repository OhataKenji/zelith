import { isTauri } from "@tauri-apps/api/core";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

const preview =
  import.meta.env.MODE === "preview" ||
  (import.meta.env.DEV && new URLSearchParams(location.search).has("preview"));

const sample = !isTauri() && preview;
if (sample) {
  const { installPreview } = await import("./preview");
  installPreview();
}

// The entry HTML always includes the mount element.
mount(App, { props: { preview: sample }, target: document.getElementById("app-root")! });
