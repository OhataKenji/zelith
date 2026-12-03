import type { Plugin } from "vite";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import sirv from "sirv";
import { fileURLToPath } from "node:url";

const PERFETTO_DIR = fileURLToPath(new URL("../src-tauri/resources/perfetto", import.meta.url));
const HISTORY_JSON = fileURLToPath(new URL("../src/preview/history.json", import.meta.url));

interface PreviewLane {
  tid: number;
  name: string;
  events: Record<string, unknown>[];
}
interface PreviewItem {
  record: { id: string };
  profile: { lanes: PreviewLane[] };
}

// Same-origin stand-in for the native `perfetto://` scheme: the browser
// preview has no Tauri handler, so the dev server serves (and `--mode preview`
// bundles) the pinned assets under this prefix plus a gzipped fixture trace
// per captured invocation id. The production Tauri build never runs this hook.
const VIEWER_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
  "style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; " +
  "img-src 'self' data: blob:; font-src 'self' data:; " +
  "frame-ancestors 'self'; object-src 'none'; base-uri 'none'";

function previewTraces(): Map<string, unknown[]> {
  const history = JSON.parse(readFileSync(HISTORY_JSON, "utf8")) as PreviewItem[];
  // The capture stores thread ids on the lane; the trace format wants them
  // on every event plus a thread_name marker per lane.
  return new Map(
    history.map((item) => [
      item.record.id,
      item.profile.lanes.flatMap((lane) => [
        {
          ph: "M",
          name: "thread_name",
          pid: 1,
          tid: lane.tid,
          args: { name: lane.name },
        },
        ...lane.events.map((event) => ({ ...event, pid: 1, tid: lane.tid })),
      ]),
    ]),
  );
}

export function perfettoPreview(): Plugin {
  let base = "/";
  let outDir = "";
  let isPreviewBuild = false;
  return {
    name: "zelith-perfetto-preview",
    apply(_config, env) {
      return env.command === "serve" || env.mode === "preview";
    },
    configResolved(config) {
      base = config.base.endsWith("/") ? config.base : `${config.base}/`;
      outDir = resolve(config.root, config.build.outDir);
      isPreviewBuild = config.command === "build" && config.mode === "preview";
    },
    configureServer(server) {
      const traces = previewTraces();
      server.middlewares.use(`${base}__perfetto/trace`, (req, res) => {
        const match = /^\/([^/]+)\/profile\.json\.gz$/.exec(req.url ?? "");
        const events = match ? traces.get(match[1]) : undefined;
        if (req.method !== "GET" || !events) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader("content-type", "application/octet-stream");
        res.setHeader("x-content-type-options", "nosniff");
        res.end(gzipSync(JSON.stringify({ traceEvents: events })));
      });
      server.middlewares.use(
        `${base}__perfetto`,
        sirv(PERFETTO_DIR, {
          dev: true,
          setHeaders(res) {
            res.setHeader("content-security-policy", VIEWER_CSP);
          },
        }),
      );
    },
    closeBundle(error?: Error) {
      if (error || !isPreviewBuild) return;
      const dest = join(outDir, "__perfetto");
      cpSync(PERFETTO_DIR, dest, { recursive: true });
      for (const [id, events] of previewTraces()) {
        const traceDir = join(dest, "trace", id);
        mkdirSync(traceDir, { recursive: true });
        writeFileSync(
          join(traceDir, "profile.json.gz"),
          gzipSync(JSON.stringify({ traceEvents: events })),
        );
      }
    },
  };
}
