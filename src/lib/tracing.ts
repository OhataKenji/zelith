import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";
import { COMMANDS } from "./commands.ts";

// Module evaluation is the earliest frontend point a span can cover.
const loadedUs = unixUs();

/** W3C trace context shared by one frontend trace. */
export interface SpanContext {
  readonly traceId: string;
  readonly spanId: string;
}

/** A measured frontend operation. `end` records it once, fire-and-forget. */
export interface Span extends SpanContext {
  end(failed?: boolean): void;
}

/** Coarse user-visible operations recorded next to `ipc.*` command spans. */
export type UiSpanName = "ui.refresh" | "ui.query" | "ui.graph" | "ui.startup";

/** Commands whose IPC calls become `ipc.<command>` spans and carry trace context. */
const TRACED_COMMANDS: ReadonlySet<string> = new Set([
  COMMANDS.getState,
  COMMANDS.openWorkspace,
  COMMANDS.getWorkspaceInfo,
  COMMANDS.refresh,
  COMMANDS.getPackageTargets,
  COMMANDS.getTargetDetail,
  COMMANDS.readTarget,
  COMMANDS.getModules,
  COMMANDS.explainModule,
  COMMANDS.showModuleExtension,
  COMMANDS.getModuleRepos,
  COMMANDS.runQuery,
  COMMANDS.startInvocation,
  COMMANDS.stopInvocation,
  COMMANDS.listInvocations,
  COMMANDS.listInvocationWorkspaces,
  COMMANDS.listHistory,
  COMMANDS.getInvocationMetrics,
  COMMANDS.getAnalytics,
  COMMANDS.getInvocation,
  COMMANDS.getComparison,
  COMMANDS.getTestLog,
  COMMANDS.prepareInvocationTiming,
]);

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export interface FrontendTracing {
  readonly enabled: boolean;
  enable(): void;
  invoke<T>(
    command: string,
    args?: Record<string, unknown>,
    parent?: SpanContext | null,
  ): Promise<T>;
  startSpan(name: UiSpanName, startUs?: number): Span | null;
}

function unixUs(): number {
  return Math.round((performance.timeOrigin + performance.now()) * 1000);
}

function hex(digits: number): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, digits);
}

function context(parent?: SpanContext | null): SpanContext {
  return { traceId: parent?.traceId ?? hex(32), spanId: hex(16) };
}

function traceparent(ctx: SpanContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

/**
 * Builds the frontend tracer around one raw invoke. While disabled, invoke
 * returns the underlying promise untouched: no context, span, or timing work.
 * Traced commands carry a `traceparent` argument so the core can parent its
 * spans; spans are recorded only while enabled.
 */
export function createFrontendTracing(invokeImpl: Invoke): FrontendTracing {
  let enabled = false;

  function begin(
    name: string,
    ctx: SpanContext,
    parent: SpanContext | null | undefined,
    startUs: number,
  ): Span {
    let ended = false;
    return {
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      end(failed = false) {
        if (ended) return;
        ended = true;
        const args: Record<string, unknown> = {
          name,
          traceparent: traceparent(ctx),
          startUs,
          endUs: unixUs(),
          failed,
        };
        if (parent) args.parentSpanId = parent.spanId;
        void invokeImpl("record_frontend_span", args).catch(() => {});
      },
    };
  }

  function invoke<T>(
    command: string,
    args?: Record<string, unknown>,
    parent?: SpanContext | null,
  ): Promise<T> {
    if (!enabled || !TRACED_COMMANDS.has(command)) return invokeImpl(command, args);
    const ctx = context(parent);
    const span = begin(`ipc.${command}`, ctx, parent, unixUs());
    return invokeImpl<T>(command, { ...args, traceparent: traceparent(ctx) }).then(
      (result) => {
        span.end();
        return result;
      },
      (error: unknown) => {
        span.end(true);
        throw error;
      },
    );
  }

  function startSpan(name: UiSpanName, startUs?: number): Span | null {
    if (!enabled) return null;
    return begin(name, context(), null, startUs ?? unixUs());
  }

  return {
    get enabled() {
      return enabled;
    },
    enable() {
      enabled = true;
    },
    invoke,
    startSpan,
  };
}

const frontend = createFrontendTracing(tauriInvoke);

/** The app's invoke: the traced commands are measured, everything else passes through. */
export const invoke = frontend.invoke;

/** Starts a UI span; null while tracing is off, so callers can pass it blindly. */
export const startSpan = frontend.startSpan;

/**
 * Enables recording when a dev core exports spans. Returns the startup span
 * for the caller to end once session init settles, or null when off.
 */
export async function initTracing(dev: boolean): Promise<Span | null> {
  if (!dev || !isTauri()) return null;
  let on = false;
  try {
    on = await tauriInvoke<boolean>("tracing_enabled");
  } catch {
    return null;
  }
  if (!on) return null;
  frontend.enable();
  return frontend.startSpan("ui.startup", loadedUs);
}
