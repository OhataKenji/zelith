import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphRenderer } from "../src/lib/graph-renderer.ts";

type Reply = { svg?: string; error?: string };

function fakeSpans() {
  const spans: Array<{ ends: Array<boolean | undefined> }> = [];
  const startSpan = () => {
    const span = { ends: [] as Array<boolean | undefined> };
    spans.push(span);
    return {
      traceId: "0".repeat(32),
      spanId: "1".repeat(16),
      end(failed?: boolean) {
        span.ends.push(failed);
      },
    };
  };
  return { spans, startSpan };
}

function setup() {
  const jobs: Array<{
    dot: string;
    reply: (data: Reply) => void;
    crash: (message: string) => void;
  }> = [];
  const workers: Array<{ stops: number }> = [];
  const renderer = createGraphRenderer(() => {
    const worker = {
      stops: 0,
      onmessage: null as ((event: MessageEvent<Reply>) => void) | null,
      onerror: null as ((event: ErrorEvent) => void) | null,
      postMessage(dot: string) {
        const onmessage = this.onmessage;
        const onerror = this.onerror;
        assert.ok(onmessage);
        assert.ok(onerror);
        jobs.push({
          dot,
          reply: (data) => onmessage(new MessageEvent("message", { data })),
          crash: (message) => onerror(new ErrorEvent("error", { message })),
        });
      },
      terminate() {
        this.stops++;
      },
    };
    workers.push(worker);
    return worker;
  });
  return { renderer, workers, jobs };
}

test("stale cleanup and replies cannot disturb the next render on a warm worker", () => {
  const { renderer, workers, jobs } = setup();
  const results: string[] = [];
  const ok = (svg: string) => results.push(svg);
  const cancelFirst = renderer.render("first", ok, assert.fail);
  jobs[0].reply({ svg: "one" });
  renderer.render("second", ok, assert.fail);
  cancelFirst();
  jobs[0].reply({ error: "late" });
  jobs[1].reply({ svg: "two" });
  assert.deepEqual(results, ["one", "two"]);
  assert.deepEqual(
    jobs.map((job) => job.dot),
    ["first", "second"],
  );
  assert.equal(workers.length, 1);
  assert.equal(workers[0].stops, 0);
  renderer.dispose();
  renderer.dispose();
  assert.equal(workers[0].stops, 1);
});

test("replacement, abandonment and disposal each stop only the active job", () => {
  const { renderer, workers, jobs } = setup();
  const first = renderer.render("first", assert.fail, assert.fail);
  const second = renderer.render("second", assert.fail, assert.fail);
  first();
  assert.deepEqual(
    workers.map((worker) => worker.stops),
    [1, 0],
  );
  second();
  renderer.render("third", assert.fail, assert.fail);
  renderer.dispose();
  second();
  const after = renderer.render("after", assert.fail, assert.fail);
  after();
  assert.equal(jobs.length, 3);
  for (const job of jobs) job.reply({ svg: "late" });
  assert.deepEqual(
    workers.map((worker) => worker.stops),
    [1, 1, 1],
  );
});

test("a timed-out layout fails once and the next layout starts cold", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { renderer, workers, jobs } = setup();
  const errors: string[] = [];
  renderer.render("slow", assert.fail, (error) => errors.push(error));
  t.mock.timers.tick(29_999);
  assert.equal(errors.length, 0);
  t.mock.timers.tick(1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /30s/);
  assert.equal(workers[0].stops, 1);
  renderer.render("new", assert.fail, (error) => errors.push(error));
  jobs[0].reply({ svg: "late" });
  jobs[1].reply({ error: "invalid DOT" });
  t.mock.timers.tick(30_000);
  assert.equal(errors.length, 2);
  assert.equal(errors[1], "invalid DOT");
  assert.equal(workers[1].stops, 0);
  renderer.dispose();
});

test("a crashed worker fails the current job and the next render starts fresh", () => {
  const { renderer, workers, jobs } = setup();
  const failures: string[] = [];
  renderer.render("first", assert.fail, (error) => failures.push(error));

  jobs[0].crash("Worker exited");
  assert.deepEqual(failures, ["Worker exited"]);
  assert.equal(workers[0].stops, 1);

  const results: string[] = [];
  renderer.render("second", (svg) => results.push(svg), assert.fail);
  assert.equal(workers.length, 2);
  jobs[0].crash("Late crash");
  jobs[0].reply({ svg: "late" });
  jobs[1].reply({ svg: "current" });
  assert.deepEqual(failures, ["Worker exited"]);
  assert.deepEqual(results, ["current"]);
  renderer.dispose();
});

test("a synchronous makeWorker failure ends the span once as failed and rethrows", () => {
  const boom = new Error("worker unavailable");
  const { spans, startSpan } = fakeSpans();
  const renderer = createGraphRenderer(() => {
    throw boom;
  }, startSpan);
  assert.throws(
    () => renderer.render("dot", assert.fail, assert.fail),
    (error) => error === boom,
  );
  assert.equal(spans.length, 1);
  assert.deepEqual(spans[0].ends, [true]);
});

test("a synchronous postMessage failure ends the span once, frees the worker and rethrows", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const boom = new Error("post failed");
  const { spans, startSpan } = fakeSpans();
  const jobs: Array<{ reply: (data: Reply) => void }> = [];
  let stops = 0;
  let rejectPost = true;
  const renderer = createGraphRenderer(() => {
    const worker = {
      onmessage: null as ((event: MessageEvent<Reply>) => void) | null,
      onerror: null as ((event: ErrorEvent) => void) | null,
      postMessage() {
        if (rejectPost) throw boom;
        const handler = this.onmessage;
        assert.ok(handler);
        jobs.push({ reply: (data) => handler(new MessageEvent("message", { data })) });
      },
      terminate() {
        stops++;
      },
    };
    return worker;
  }, startSpan);
  const errors: string[] = [];
  assert.throws(
    () => renderer.render("dot", assert.fail, (error) => errors.push(error)),
    (error) => error === boom,
  );
  assert.deepEqual(spans[0].ends, [true]);
  assert.equal(stops, 1);
  t.mock.timers.tick(30_000);
  assert.deepEqual(errors, []);
  assert.deepEqual(spans[0].ends, [true]);
  rejectPost = false;
  const results: string[] = [];
  renderer.render("next", (svg) => results.push(svg), assert.fail);
  jobs[0].reply({ svg: "ok" });
  assert.deepEqual(results, ["ok"]);
  assert.deepEqual(spans[1].ends, [false]);
  renderer.dispose();
});
