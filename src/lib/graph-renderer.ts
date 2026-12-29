import { startSpan } from "./tracing.ts";

interface GraphWorker {
  onmessage: ((event: MessageEvent<{ svg?: string; error?: string }>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(dot: string): void;
  terminate(): void;
}

type State =
  | { kind: "disposed" }
  | { kind: "cold" }
  | { kind: "warm"; worker: GraphWorker }
  | { kind: "rendering"; worker: GraphWorker; owner: () => void };

const VIZ_TIMEOUT = 30_000;

interface GraphRenderer {
  render: (dot: string, ok: (svg: string) => void, fail: (error: string) => void) => () => void;
  dispose: () => void;
}

export function createGraphRenderer(
  makeWorker: () => GraphWorker,
  startSpanFn: typeof startSpan = startSpan,
): GraphRenderer {
  let state: State = { kind: "cold" };

  function render(dot: string, ok: (svg: string) => void, fail: (error: string) => void) {
    if (state.kind === "disposed") return () => {};
    const span = startSpanFn("ui.graph");
    if (state.kind === "rendering") state.owner();
    let worker: GraphWorker;
    try {
      worker = state.kind === "warm" ? state.worker : makeWorker();
    } catch (error) {
      span?.end(true);
      throw error;
    }
    // The cancel function identifies this render even if the worker is reused.
    function cancel() {
      finish("cold");
    }
    function finish(next: "cold" | "warm", failed = false) {
      if (state.kind !== "rendering" || state.owner !== cancel) return false;
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      span?.end(failed);
      if (next === "warm") {
        state = { kind: "warm", worker };
      } else {
        state = { kind: "cold" };
        worker.terminate();
      }
      return true;
    }

    state = { kind: "rendering", worker, owner: cancel };
    const timer = setTimeout(() => {
      if (finish("cold", true)) fail("Graphviz could not lay out this result within 30s.");
    }, VIZ_TIMEOUT);
    worker.onmessage = ({ data }) => {
      if (!finish("warm", Boolean(data.error))) return;
      if (data.error) fail(data.error);
      else ok(data.svg ?? "");
    };
    worker.onerror = (event) => {
      if (finish("cold", true)) fail(event.message || "the graph renderer crashed");
    };
    try {
      worker.postMessage(dot);
    } catch (error) {
      finish("cold", true);
      throw error;
    }
    return cancel;
  }

  function dispose() {
    if (state.kind === "rendering") state.owner();
    else if (state.kind === "warm") state.worker.terminate();
    state = { kind: "disposed" };
  }

  return { render, dispose };
}
