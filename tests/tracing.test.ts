import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrontendTracing, initTracing } from "../src/lib/tracing.ts";

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;

type Call = { command: string; args?: Record<string, unknown> };
type Recorded = Record<string, unknown>;

function harness(failOn?: string) {
  const calls: Call[] = [];
  const promises: Promise<unknown>[] = [];
  const invokeImpl = <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ command, args });
    const promise = (
      command === failOn
        ? Promise.reject(new Error("boom"))
        : Promise.resolve(command === "record_frontend_span" ? undefined : "result")
    ) as Promise<T>;
    promises.push(promise);
    return promise;
  };
  return { tracing: createFrontendTracing(invokeImpl), calls, promises };
}

function spans(calls: Call[]): Recorded[] {
  return calls
    .filter((call) => call.command === "record_frontend_span")
    .map((call) => call.args as Recorded);
}

test("disabled invoke is a zero-cost passthrough", async () => {
  const { tracing, calls, promises } = harness();
  assert.equal(tracing.enabled, false);
  const args = { workspace: "/w" };
  const pending = tracing.invoke("refresh", args);
  // The exact underlying promise and args object come back untouched.
  assert.equal(pending, promises[0]);
  assert.equal(await pending, "result");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "refresh");
  assert.equal(calls[0].args, args);
  assert.equal(spans(calls).length, 0);
});

test("untraced commands pass args through untouched", async () => {
  const { tracing, calls, promises } = harness();
  tracing.enable();
  const args = { id: 7 };
  assert.equal(tracing.invoke("release_actions", args), promises[0]);
  await tracing.invoke("read_console", { workspace: "/w", id: "x", offset: 0 });
  assert.equal(calls[0].args, args);
  assert.deepEqual(calls[1].args, { workspace: "/w", id: "x", offset: 0 });
  assert.equal(spans(calls).length, 0);
});

test("an enabled invoke records one ipc span matching the sent context", async () => {
  const { tracing, calls } = harness();
  tracing.enable();
  await tracing.invoke("refresh", { workspace: "/w" });
  const recorded = spans(calls);
  assert.equal(recorded.length, 1);
  const span = recorded[0];
  assert.equal(span.name, "ipc.refresh");
  assert.equal(span.failed, false);
  assert.equal(span.parentSpanId, undefined);
  assert.ok(Number.isInteger(span.startUs));
  assert.ok(Number.isInteger(span.endUs));
  assert.ok((span.endUs as number) >= (span.startUs as number));
  const ipc = calls.find((call) => call.command === "refresh");
  assert.equal(ipc?.args?.traceparent, span.traceparent);
  assert.match(String(span.traceparent), TRACEPARENT);
});

test("ui spans parent ipc calls inside one trace", async () => {
  const { tracing, calls } = harness();
  tracing.enable();
  const query = tracing.startSpan("ui.query");
  assert.ok(query);
  await tracing.invoke("run_query", { request: {} }, query);
  await tracing.invoke("run_query", { request: {} }, query);
  query.end();
  const recorded = spans(calls);
  assert.equal(recorded.length, 3);
  const [first, second, parent] = recorded;
  assert.equal(first.name, "ipc.run_query");
  assert.equal(second.name, "ipc.run_query");
  assert.equal(first.parentSpanId, query.spanId);
  assert.equal(second.parentSpanId, query.spanId);
  assert.equal(parent.name, "ui.query");
  assert.equal(parent.parentSpanId, undefined);
  const traceId = String(first.traceparent).split("-")[1];
  assert.equal(traceId, query.traceId);
  assert.equal(String(parent.traceparent).split("-")[1], query.traceId);
});

test("a rejected invoke records a failed span and still rejects", async () => {
  const { tracing, calls } = harness("refresh");
  tracing.enable();
  await assert.rejects(tracing.invoke("refresh"), /boom/);
  const recorded = spans(calls);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, "ipc.refresh");
  assert.equal(recorded[0].failed, true);
});

test("end is idempotent and disabled startSpan returns null", async () => {
  const { tracing, calls } = harness();
  assert.equal(tracing.startSpan("ui.graph"), null);
  tracing.enable();
  const span = tracing.startSpan("ui.graph");
  assert.ok(span);
  span.end();
  span.end(true);
  const recorded = spans(calls);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, "ui.graph");
  assert.equal(recorded[0].failed, false);
});

test("concurrent invokes record distinct span ids", async () => {
  const { tracing, calls } = harness();
  tracing.enable();
  await Promise.all([
    tracing.invoke("get_modules", { workspace: "/w" }),
    tracing.invoke("get_modules", { workspace: "/w" }),
  ]);
  const recorded = spans(calls);
  assert.equal(recorded.length, 2);
  const spanIds = recorded.map((span) => String(span.traceparent).split("-")[2]);
  assert.notEqual(spanIds[0], spanIds[1]);
});

test("a rejected span report is swallowed and records no user data", async () => {
  const { tracing, calls } = harness("record_frontend_span");
  tracing.enable();
  const result = await tracing.invoke("refresh", { workspace: "/secret-ws" });
  assert.equal(result, "result");
  const recorded = spans(calls);
  assert.equal(recorded.length, 1);
  assert.deepEqual(Object.keys(recorded[0]).sort(), [
    "endUs",
    "failed",
    "name",
    "startUs",
    "traceparent",
  ]);
  assert.ok(!JSON.stringify(recorded[0]).includes("/secret-ws"));
});

test("initTracing stays off without a dev native core", async () => {
  assert.equal(await initTracing(false), null);
  assert.equal(await initTracing(true), null);
});
