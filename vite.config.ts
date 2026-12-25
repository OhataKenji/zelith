import { svelte } from "@sveltejs/vite-plugin-svelte";
import { sveltePhosphorOptimize } from "phosphor-svelte/vite";
import { defineConfig } from "vite";
import { perfettoPreview } from "./scripts/vite-perfetto-preview.ts";

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte(), sveltePhosphorOptimize(), perfettoPreview()],
  optimizeDeps: {
    // Pre-bundle lazy Console dependencies so its first open does not reload the app.
    include: ["@xterm/addon-fit", "@xterm/xterm"],
    // Exclude phosphor-svelte so Vite dev does not pre-bundle the full icon index
    // before sveltePhosphorOptimize rewrites imports.
    exclude: ["phosphor-svelte"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  // 3. to access the Tauri environment variables set by the CLI with type safety,
  // add the `TAURI_` prefix to any variables starting with `TAURI_`
  envPrefix: ["VITE_", "TAURI_ENV_*"],
});
