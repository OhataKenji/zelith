/** Debug-only, opt-in frontend tracing. Spans never carry user input, file
 * paths, labels, queries, or error text — only low-cardinality enums and
 * counts. Export goes over Tauri IPC to the core's debug-only OTLP provider,
 * so the webview CSP never widens and nothing leaves the process in release
 * builds or the browser preview. */
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  context as globalContext,
  isSpanContextValid,
  ROOT_CONTEXT,
  trace,
  SpanStatusCode,
  type Attributes,
  type Context,
  type ContextManager,
  type Span,
} from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import type { Transport } from "./session.ts";

const TRACER = "zelith-frontend";

/** Minimal stack context manager (the browser analogue of the SDK's
 * StackContextManager, which sdk-trace-base 2.x no longer registers):
 * synchronous nesting is exact, and `bind` carries context into callbacks. */
class FrontendContextManager implements ContextManager {
  private readonly stack: Context[] = [];

  active(): Context {
    return this.stack[this.stack.length - 1] ?? ROOT_CONTEXT;
  }

  with<A extends unknown[], R>(
    context: Context,
    fn: (this: unknown, ...args: A) => R,
    thisArg?: unknown,
    ...args: A
  ): R {
    this.stack.push(context);
    try {
      return fn.apply(thisArg, args);
    } finally {
      this.stack.pop();
    }
  }

  bind<T>(context: Context, target: T): T {
    if (typeof target !== "function") return target;
    const invoke = (fn: () => unknown) => this.with(context, fn);
    return function (this: unknown, ...args: unknown[]) {
      return invoke(() => Reflect.apply(target as CallableFunction, this, args));
    } as T;
  }

  enable(): this {
    return this;
  }

  disable(): this {
    this.stack.length = 0;
    return this;
  }
}

/** Install the context manager once; exposed for tests, which never run initTelemetry. */
export function installContextManager(): void {
  globalContext.setGlobalContextManager(new FrontendContextManager().enable());
}

/** Run `fn` inside an active span, recording errors without their message. */
export function withSpan<T>(name: string, fn: (span: Span) => T, attributes?: Attributes): T {
  return trace.getTracer(TRACER).startActiveSpan(name, { attributes }, (span) => {
    try {
      return fn(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Async counterpart of {@link withSpan}. */
export function withAsyncSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Attributes,
): Promise<T> {
  return trace.getTracer(TRACER).startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Start a span for a callback-based lifecycle; the caller ends it exactly once. */
export function startSpan(name: string, attributes?: Attributes): Span {
  return trace.getTracer(TRACER).startSpan(name, { attributes });
}

/** W3C `traceparent` header for `span`, or undefined when the span records
 * nothing (telemetry disabled), so native command spans can join this trace. */
export function traceparent(span: Span): string | undefined {
  const context = span.spanContext();
  if (!isSpanContextValid(context)) return undefined;
  return `00-${context.traceId}-${context.spanId}-${context.traceFlags.toString(16).padStart(2, "0")}`;
}

/** Wrap a transport so every command invocation is one `ipc.<command>` span
 * whose W3C context crosses the IPC boundary as a `traceparent` header. */
export function traceTransport(transport: Transport): Transport {
  return {
    ...transport,
    invoke: <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
      withAsyncSpan(
        `ipc.${command}`,
        (span) => {
          const header = traceparent(span);
          return header === undefined
            ? transport.invoke<T>(command, args)
            : transport.invoke<T>(command, args, { headers: { traceparent: header } });
        },
        {
          "rpc.system": "tauri",
          "rpc.method": command,
        },
      ),
  };
}

interface FrontendSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTime: [number, number];
  endTime: [number, number];
  status: "unset" | "ok" | "error";
  attributes: Array<{ key: string; value: string | number | boolean }>;
}

function primitiveAttributes(span: ReadableSpan): FrontendSpan["attributes"] {
  const attributes: FrontendSpan["attributes"] = [];
  for (const [key, value] of Object.entries(span.attributes)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      attributes.push({ key, value });
    }
  }
  return attributes;
}

/** Map an ended SDK span to the core's `FrontendSpan` IPC shape. Exported for tests. */
export function serializeSpan(span: ReadableSpan): FrontendSpan {
  const context = span.spanContext();
  const status =
    span.status.code === SpanStatusCode.ERROR
      ? "error"
      : span.status.code === SpanStatusCode.OK
        ? "ok"
        : "unset";
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: span.parentSpanContext?.spanId,
    name: span.name,
    startTime: span.startTime,
    endTime: span.endTime,
    status,
    attributes: primitiveAttributes(span),
  };
}

class IpcSpanExporter implements SpanExporter {
  export(
    spans: ReadableSpan[],
    resultCallback: (result: { code: 0 | 1; error?: Error }) => void,
  ): void {
    invoke("export_traces", { spans: spans.map(serializeSpan) }).then(
      () => resultCallback({ code: 0 }),
      // Tracing must never break the UI, so export failures are dropped.
      () => resultCallback({ code: 1 }),
    );
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/** Install the frontend span pipeline when the core exports development
 * traces; a fast no-op in release builds, the browser preview, and whenever
 * the core is not exporting. Returns the shutdown callback. */
export async function initTelemetry(): Promise<() => Promise<void>> {
  const noop = async (): Promise<void> => {};
  if (!import.meta.env.DEV || !isTauri()) return noop;
  try {
    if (!(await invoke<boolean>("telemetry_enabled"))) return noop;
  } catch {
    return noop;
  }
  try {
    const { BasicTracerProvider, BatchSpanProcessor } =
      await import("@opentelemetry/sdk-trace-base");
    const provider = new BasicTracerProvider({
      spanProcessors: [new BatchSpanProcessor(new IpcSpanExporter())],
    });
    trace.setGlobalTracerProvider(provider);
    installContextManager();
    addEventListener("pagehide", () => void provider.forceFlush());
    return async () => {
      await provider.shutdown();
    };
  } catch {
    return noop;
  }
}
