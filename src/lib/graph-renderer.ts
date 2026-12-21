import { SpanStatusCode } from "@opentelemetry/api";
import { startSpan } from "./telemetry.ts";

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

export function createGraphRenderer(makeWorker: () => GraphWorker): GraphRenderer {
  let state: State = { kind: "cold" };

  function render(dot: string, ok: (svg: string) => void, fail: (error: string) => void) {
    if (state.kind === "disposed") return () => {};
    if (state.kind === "rendering") state.owner();
    const worker = state.kind === "warm" ? state.worker : makeWorker();
    const span = startSpan("ui.graph.render", { "graph.dot_bytes": dot.length });
    // span.end() ignores repeats, so exactly the first outcome wins.
    function endSpan(outcome: "ok" | "error" | "timeout" | "cancelled") {
      span.setAttribute("graph.outcome", outcome);
      if (outcome === "error" || outcome === "timeout") {
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      span.end();
    }
    // The cancel function identifies this render even if the worker is reused.
    function cancel() {
      if (finish("cold")) endSpan("cancelled");
    }
    function finish(next: "cold" | "warm") {
      if (state.kind !== "rendering" || state.owner !== cancel) return false;
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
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
      if (finish("cold")) {
        endSpan("timeout");
        fail("Graphviz could not lay out this result within 30s.");
      }
    }, VIZ_TIMEOUT);
    worker.onmessage = ({ data }) => {
      if (!finish("warm")) return;
      if (data.error) {
        endSpan("error");
        fail(data.error);
      } else {
        endSpan("ok");
        ok(data.svg ?? "");
      }
    };
    worker.onerror = (event) => {
      if (finish("cold")) {
        endSpan("error");
        fail(event.message || "the graph renderer crashed");
      }
    };
    worker.postMessage(dot);
    return cancel;
  }

  function dispose() {
    if (state.kind === "rendering") state.owner();
    else if (state.kind === "warm") state.worker.terminate();
    state = { kind: "disposed" };
  }

  return { render, dispose };
}
