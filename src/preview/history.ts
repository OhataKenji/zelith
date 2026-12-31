import { summarizeRunners } from "../lib/invocation.ts";
import type { Artifacts, Bep, TestKey } from "../lib/types.ts";

export interface CapturedInvocation {
  record: {
    id: string;
    cmd: string;
    commandArguments: string;
    startedAt: number;
    finishedAt: number;
    exitCode: number;
  };
  log: string;
  bep: Bep;
  artifacts: Artifacts;
  testLogs?: Array<TestKey & { log: string }>;
  timing?: { analysisMs?: number; executionMs?: number };
  arguments?: string;
  stdout?: string;
}

// The fixture arranges captured invocations into plausible work sessions,
// preserving their ordering, outcomes, and measured durations. Don't split
// wall time without BEP phase measurements.
export function capturedRecord(
  item: CapturedInvocation,
  workspace: string,
  shift: number,
): CapturedInvocation["record"] & {
  workspace: string;
  spawnCacheHits?: number;
  spawnTotal?: number;
  analysisMs?: number;
  executionMs?: number;
} {
  const { record, bep, timing } = item;
  const runners = summarizeRunners(bep.actionSummary?.runnerCount);
  return {
    ...record,
    workspace,
    startedAt: record.startedAt + shift,
    finishedAt: record.finishedAt + shift,
    spawnCacheHits: runners?.cached,
    spawnTotal: runners?.total,
    ...timing,
  };
}

/** Match the latest recording of this exact command, including program arguments. */
export function findReplay(
  history: readonly CapturedInvocation[],
  cmd: string,
  pattern: string,
  args: string,
): CapturedInvocation | undefined {
  let latest: CapturedInvocation | undefined;
  for (const item of history) {
    if (
      item.record.cmd !== cmd ||
      item.record.commandArguments !== pattern ||
      (item.arguments ?? "") !== args.trim()
    )
      continue;
    if (!latest || item.record.finishedAt > latest.record.finishedAt) latest = item;
  }
  return latest;
}
