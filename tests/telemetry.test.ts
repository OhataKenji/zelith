import { after, test } from "node:test";
import assert from "node:assert/strict";
import { trace, SpanStatusCode } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
  InMemorySpanExporter,
} from "@opentelemetry/sdk-trace-base";
import {
  installContextManager,
  serializeSpan,
  startSpan,
  traceparent,
  traceTransport,
  withAsyncSpan,
  withSpan,
} from "../src/lib/telemetry.ts";
import { buildTree } from "../src/lib/model.ts";
import { createIndex } from "../src/lib/search.ts";
import { logLines } from "../src/lib/log.ts";
import { comparisonRows } from "../src/lib/invocation-diff.ts";
import { createGraphRenderer } from "../src/lib/graph-renderer.ts";
import type { Target } from "../src/lib/types.ts";

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});
trace.setGlobalTracerProvider(provider);
installContextManager();

after(() => {
  trace.disable();
});

function finished() {
  const spans = exporter.getFinishedSpans();
  exporter.reset();
  return spans;
}

function target(label: string): Target {
  return { label, pkg: "app", name: label, ruleClass: "cc_library", location: null };
}

test("withSpan records attributes, nesting and error status without messages", () => {
  const result = withSpan(
    "outer",
    () => {
      withSpan("inner", () => "done");
      return 42;
    },
    { "test.count": 2 },
  );
  assert.equal(result, 42);
  const spans = finished();
  const inner = spans.find((span) => span.name === "inner")!;
  const outer = spans.find((span) => span.name === "outer")!;
  assert.equal(outer.attributes["test.count"], 2);
  assert.equal(
    inner.parentSpanContext?.spanId,
    outer.spanContext().spanId,
    "inner nests under the active outer span",
  );
  assert.equal(inner.spanContext().traceId, outer.spanContext().traceId);

  assert.throws(() =>
    withSpan("failing", () => {
      throw new Error("secret input text");
    }),
  );
  const [failed] = finished();
  assert.equal(failed.status.code, SpanStatusCode.ERROR);
  assert.doesNotMatch(failed.status.message ?? "", /secret input text/);
});

test("withAsyncSpan awaits and records rejection without the error message", async () => {
  const value = await withAsyncSpan("async.ok", async () => "yes");
  assert.equal(value, "yes");
  await assert.rejects(
    withAsyncSpan("async.fail", async () => {
      throw new Error("secret rejection text");
    }),
  );
  const spans = finished();
  const failed = spans.find((span) => span.name === "async.fail")!;
  assert.equal(failed.status.code, SpanStatusCode.ERROR);
  assert.doesNotMatch(failed.status.message ?? "", /secret rejection text/);
});

test("traceTransport wraps invocations in ipc spans with rpc attributes", async () => {
  const transport = traceTransport({
    invoke: <T>(command: string): Promise<T> => Promise.resolve(command as T),
    listen: () => Promise.resolve(() => {}),
  });
  const reply = await transport.invoke<string>("get_state", { unused: true });
  assert.equal(reply, "get_state");
  const [span] = finished();
  assert.equal(span.name, "ipc.get_state");
  assert.equal(span.attributes["rpc.system"], "tauri");
  assert.equal(span.attributes["rpc.method"], "get_state");
});

test("traceTransport forwards the span context as a W3C traceparent header", async () => {
  const calls: Array<{ headers?: Record<string, string> }> = [];
  const transport = traceTransport({
    invoke: <T>(
      command: string,
      args?: Record<string, unknown>,
      options?: { headers: Record<string, string> },
    ): Promise<T> => {
      calls.push(options ?? {});
      return Promise.resolve(command as T);
    },
    listen: () => Promise.resolve(() => {}),
  });
  await transport.invoke("run_query");
  const [span] = finished();
  assert.equal(span.name, "ipc.run_query");
  const header = calls[0].headers?.traceparent;
  assert.ok(header, "traceparent header is set");
  const [version, traceId, spanId, flags] = header.split("-");
  assert.equal(version, "00");
  assert.equal(traceId, span.spanContext().traceId);
  assert.equal(spanId, span.spanContext().spanId);
  assert.match(flags, /^[0-9a-f]{2}$/);
});

test("traceparent returns undefined for an invalid noop span context", () => {
  // Mirrors the NoopSpan a disabled pipeline hands out: all-zero ids.
  const noopLike = {
    spanContext: () => ({ traceId: "0".repeat(32), spanId: "0".repeat(16), traceFlags: 0 }),
  };
  assert.equal(traceparent(noopLike as never), undefined);
});

test("serializeSpan maps to the core FrontendSpan wire shape", () => {
  const parent = startSpan("wire.parent", { "test.flag": true });
  parent.end();
  const spans = finished();
  assert.equal(spans.length, 1);
  const serialized = serializeSpan(spans[0]);
  assert.equal(serialized.name, "wire.parent");
  assert.equal(serialized.traceId, spans[0].spanContext().traceId);
  assert.equal(serialized.spanId, spans[0].spanContext().spanId);
  assert.equal(serialized.parentSpanId, undefined);
  assert.deepEqual(serialized.startTime, spans[0].startTime);
  assert.deepEqual(serialized.endTime, spans[0].endTime);
  assert.equal(serialized.status, "unset");
  assert.deepEqual(serialized.attributes, [{ key: "test.flag", value: true }]);
});

test("serializeSpan carries the parent span id and error status", () => {
  withSpan(
    "wire.outer",
    () => {
      withSpan("wire.inner", (span) => span.setStatus({ code: SpanStatusCode.ERROR }));
    },
    { "test.array": [1, 2], "test.count": 1 },
  );
  const spans = finished();
  const inner = serializeSpan(spans.find((span) => span.name === "wire.inner")!);
  const outer = serializeSpan(spans.find((span) => span.name === "wire.outer")!);
  assert.equal(inner.parentSpanId, outer.spanId);
  assert.equal(inner.status, "error");
  assert.equal(inner.traceId, outer.traceId);
  // Non-primitive attribute values never cross the IPC boundary.
  assert.deepEqual(outer.attributes, [{ key: "test.count", value: 1 }]);
});

test("buildTree emits ui.target_tree.build with the target count", () => {
  buildTree([target("a"), target("b"), target("c")]);
  const [span] = finished();
  assert.equal(span.name, "ui.target_tree.build");
  assert.equal(span.attributes["target.count"], 3);
});

test("createIndex emits ui.search_index.build with the target count", () => {
  createIndex([target("a"), target("b")]);
  const [span] = finished();
  assert.equal(span.name, "ui.search_index.build");
  assert.equal(span.attributes["target.count"], 2);
});

test("logLines emits ui.log.parse with byte and line counts", () => {
  logLines("first\nsecond\nthird");
  const [span] = finished();
  assert.equal(span.name, "ui.log.parse");
  assert.equal(span.attributes["log.bytes"], "first\nsecond\nthird".length);
  assert.equal(span.attributes["log.lines"], 3);
});

test("comparisonRows emits ui.invocation.diff with the row count", () => {
  comparisonRows(null, null);
  const [span] = finished();
  assert.equal(span.name, "ui.invocation.diff");
  assert.equal(typeof span.attributes["diff.rows"], "number");
});

test("createGraphRenderer finishes ui.graph.render with its outcome", async () => {
  const renderer = createGraphRenderer(() => ({
    onmessage: null,
    onerror: null,
    postMessage() {
      setTimeout(
        () => this.onmessage?.(new MessageEvent("message", { data: { svg: "<svg/>" } })),
        0,
      );
    },
    terminate() {},
  }));
  const svg = await new Promise<string>((resolve) => {
    renderer.render("digraph {}", resolve, () => assert.fail("render must not fail"));
  });
  assert.equal(svg, "<svg/>");
  const [span] = finished();
  assert.equal(span.name, "ui.graph.render");
  assert.equal(span.attributes["graph.dot_bytes"], "digraph {}".length);
  assert.equal(span.attributes["graph.outcome"], "ok");
  assert.equal(span.status.code, SpanStatusCode.UNSET);
  renderer.dispose();
});

test("createGraphRenderer marks failures as error outcomes", async () => {
  const renderer = createGraphRenderer(() => ({
    onmessage: null,
    onerror: null,
    postMessage() {
      setTimeout(
        () => this.onmessage?.(new MessageEvent("message", { data: { error: "bad graph" } })),
        0,
      );
    },
    terminate() {},
  }));
  await new Promise<void>((resolve) => {
    renderer.render(
      "digraph {}",
      () => assert.fail("must fail"),
      () => resolve(),
    );
  });
  const [span] = finished();
  assert.equal(span.attributes["graph.outcome"], "error");
  assert.equal(span.status.code, SpanStatusCode.ERROR);
  renderer.dispose();
});
