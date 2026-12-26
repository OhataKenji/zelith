import { countFailedTests, summarizeRunners } from "../lib/invocation.ts";
import type { Bep, TestKey } from "../lib/types.ts";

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
  testLogs?: Array<TestKey & { log: string }>;
  timing?: { analysisMs?: number; executionMs?: number };
  arguments?: string;
  stdout?: string;
}

// Only move the time origin. Keep the actual durations, gaps and outcomes.
// Older captures lack BEP phase measurements. Don't split wall time by guesswork.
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
  failedTestCount?: number;
} {
  const { record, bep, timing } = item;
  const runners = summarizeRunners(bep.runnerCounts);
  return {
    ...record,
    workspace,
    failedTestCount: bep.tests.length && !bep.truncated ? countFailedTests(bep.tests) : undefined,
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
