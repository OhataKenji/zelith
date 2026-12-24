import DiffMatchPatch from "diff-match-patch";
import { summarizeRunners, testName } from "./invocation.ts";
import type { InvocationDetail, InvocationRecord } from "./types.ts";
import { optionGroups, quoteShellArgument } from "./invocation/options.ts";

export type ComparisonInvocation = Pick<InvocationDetail, "record" | "bep">;

export interface ComparisonPart {
  text: string;
  changed: boolean;
}

export interface ComparisonRow {
  label: string;
  left: string;
  right: string;
  leftParts: ComparisonPart[];
  rightParts: ComparisonPart[];
  status: "same" | "changed" | "unknown";
  hasRedactions: boolean;
  orderOnly: boolean;
}

type Value = string | number | string[] | undefined;
type Cell = Value | null;
type Facet = (invocation: ComparisonInvocation) => Value;
type Format = (value: number) => string;

const MISSING = "Not recorded";
const NO_OPTIONS = "No options";
const EMPTY = "—";
const REDACTION_MARKER = "<REDACTED>";
const MODULE_MIRRORS = "--module_mirrors=";

// A recording cannot distinguish a literal marker from a hidden value.
function isRedactedOption(option: string): boolean {
  return option.includes(REDACTION_MARKER);
}

function duration(record: InvocationRecord | undefined): number | undefined {
  if (record?.startedAt === undefined || record.finishedAt === undefined) return undefined;
  const elapsed = record.finishedAt - record.startedAt;
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
}

function urlParts(option: string) {
  const [beforeFragment] = option.split("#", 1);
  const [endpoint] = beforeFragment.split("?", 1);
  return { endpoint, query: endpoint !== beforeFragment, fragment: beforeFragment !== option };
}

function matchesMaskedUrl(masked: string, other: string): boolean {
  // Only URL credentials can be followed by visible text. Do not let a
  // hidden login match a different host with an @ in its path or query.
  const a = urlParts(masked);
  const b = urlParts(other);
  if (a.query !== b.query || a.fragment !== b.fragment) return false;
  const at = a.endpoint.indexOf(`${REDACTION_MARKER}@`);
  if (at === -1) return a.endpoint === b.endpoint;
  const prefix = a.endpoint.slice(0, at);
  const suffix = a.endpoint.slice(at + REDACTION_MARKER.length);
  if (b.endpoint.length < prefix.length + suffix.length) return false;
  if (!b.endpoint.startsWith(prefix) || !b.endpoint.endsWith(suffix)) return false;
  return !/[/\\]/.test(b.endpoint.slice(prefix.length, -suffix.length));
}

function mirrorUrls(option: string): string[] {
  const value = option.slice(MODULE_MIRRORS.length);
  const split = value.indexOf("=");
  if (split === -1) return ["", ...value.split(",")];
  return [value.slice(0, split), ...value.slice(split + 1).split(",")];
}

function matchesMaskedOption(masked: string, other: string): boolean {
  // A hidden query on one mirror must not hide changes to later URLs.
  if (masked.startsWith(MODULE_MIRRORS) && masked !== MODULE_MIRRORS + REDACTION_MARKER) {
    if (!other.startsWith(MODULE_MIRRORS)) return false;
    const a = mirrorUrls(masked);
    const b = mirrorUrls(other);
    return (
      a.length === b.length &&
      a.every((url, i) => url === REDACTION_MARKER || matchesMaskedUrl(url, b[i]))
    );
  }
  if (masked.endsWith(`=${REDACTION_MARKER}`)) {
    return other.startsWith(masked.slice(0, -REDACTION_MARKER.length));
  }
  return matchesMaskedUrl(masked, other);
}

function visibleOptionPartsMatch(left: string, right: string): boolean {
  return (
    left === right ||
    (isRedactedOption(left) && matchesMaskedOption(left, right)) ||
    (isRedactedOption(right) && matchesMaskedOption(right, left))
  );
}

function bepOptions(invocation: ComparisonInvocation) {
  return invocation.bep.status === "ok" ? invocation.bep.data.options : undefined;
}

const dmp = new DiffMatchPatch();

function plainParts(text: string): ComparisonPart[] {
  return [{ text, changed: false }];
}

function diffParts(
  left: string,
  right: string,
  status: ComparisonRow["status"],
  leftEmpty = false,
  rightEmpty = false,
): { leftParts: ComparisonPart[]; rightParts: ComparisonPart[] } {
  const plain = { leftParts: plainParts(left), rightParts: plainParts(right) };
  if (status !== "changed" || left === right) return plain;
  if (leftEmpty || rightEmpty) {
    return {
      leftParts: leftEmpty ? plainParts(left) : [{ text: left, changed: true }],
      rightParts: rightEmpty ? plainParts(right) : [{ text: right, changed: true }],
    };
  }
  const diffs = dmp.diff_main(left, right);
  if (diffs.length === 0) return plain;
  dmp.diff_cleanupSemantic(diffs);
  if (diffs.some(([, text]) => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(text))) {
    return {
      leftParts: [{ text: left, changed: true }],
      rightParts: [{ text: right, changed: true }],
    };
  }
  return {
    leftParts: diffs.filter(([op]) => op !== 1).map(([op, text]) => ({ text, changed: op === -1 })),
    rightParts: diffs
      .filter(([op]) => op !== -1)
      .map(([op, text]) => ({ text, changed: op === 1 })),
  };
}

function display(value: Cell, format?: Format): string {
  if (value === null) return EMPTY;
  if (value === undefined) return MISSING;
  if (Array.isArray(value)) {
    return value.length === 0 ? NO_OPTIONS : value.map(quoteShellArgument).join("\n");
  }
  if (typeof value === "number") return format === undefined ? String(value) : format(value);
  return value;
}

function optionEntries(options: string[]) {
  return optionGroups(options).map((args, index) => {
    const text = display(args);
    const name = args[0].split(/[= \t]/, 1)[0];
    return { name, args, index, text, parts: [{ text, changed: true }] };
  });
}

function optionParts(entries: ReturnType<typeof optionEntries>): ComparisonPart[] {
  if (!entries.length) return plainParts(NO_OPTIONS);
  return entries.flatMap(({ parts }, i) =>
    i ? [{ text: "\n", changed: false }, ...parts] : parts,
  );
}

// Pop repeated flags in their recorded order. Inserting a different flag
// must not turn a hidden value into a replacement for an unrelated option.
function optionsByName(entries: ReturnType<typeof optionEntries>) {
  const byName = new Map<string, typeof entries>();
  for (const entry of entries.toReversed()) {
    const matches = byName.get(entry.name) ?? [];
    matches.push(entry);
    byName.set(entry.name, matches);
  }
  return byName;
}

// Match the forms rewritten by the recorder without changing the displayed arguments.
function comparableOption(args: string[]): string {
  return args.join("=").replace(/^(--[^= \t]+)[ \t]+/, "$1=");
}

function optionStatus(left: string[], right: string[]): ComparisonRow["status"] {
  if (left.some(isRedactedOption) || right.some(isRedactedOption)) {
    return visibleOptionPartsMatch(comparableOption(left), comparableOption(right))
      ? "unknown"
      : "changed";
  }
  return comparisonStatus(left, right);
}

function redactedOptionsRow(label: string, left: string[], right: string[]): ComparisonRow {
  const a = optionEntries(left);
  const b = optionEntries(right);
  const byName = optionsByName(b);
  let optionsChanged = a.length !== b.length;
  let moved = false;
  for (const entry of a) {
    const other = byName.get(entry.name)?.pop();
    if (!other) {
      optionsChanged = true;
      continue;
    }
    const status = optionStatus(entry.args, other.args);
    moved ||= entry.index !== other.index;
    optionsChanged ||= status === "changed";
    const { leftParts, rightParts } = diffParts(entry.text, other.text, status);
    entry.parts = leftParts;
    other.parts = rightParts;
  }
  return {
    label,
    left: display(left),
    right: display(right),
    leftParts: optionParts(a),
    rightParts: optionParts(b),
    status: optionsChanged || moved ? "changed" : "unknown",
    hasRedactions: true,
    orderOnly: moved && !optionsChanged,
  };
}

function comparisonStatus(left: Cell, right: Cell): ComparisonRow["status"] {
  if (left == null || right == null) return "unknown";
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((arg, i) => arg === right[i])
      ? "same"
      : "changed";
  }
  return left === right ? "same" : "changed";
}

function row(
  label: string,
  facet: Facet,
  left: ComparisonInvocation | null,
  right: ComparisonInvocation | null,
  format?: Format,
): ComparisonRow {
  const leftValue: Cell = left === null ? null : facet(left);
  const rightValue: Cell = right === null ? null : facet(right);
  if (
    Array.isArray(leftValue) &&
    Array.isArray(rightValue) &&
    (leftValue.some(isRedactedOption) || rightValue.some(isRedactedOption))
  ) {
    return redactedOptionsRow(label, leftValue, rightValue);
  }
  const leftText = display(leftValue, format);
  const rightText = display(rightValue, format);
  const status = comparisonStatus(leftValue, rightValue);
  const leftEmpty = leftValue === "" || (Array.isArray(leftValue) && leftValue.length === 0);
  const rightEmpty = rightValue === "" || (Array.isArray(rightValue) && rightValue.length === 0);
  const { leftParts, rightParts } = diffParts(leftText, rightText, status, leftEmpty, rightEmpty);
  return {
    label,
    left: leftText,
    right: rightText,
    leftParts,
    rightParts,
    status,
    hasRedactions: false,
    orderOnly: false,
  };
}

const formatDate = (value: number) => new Date(value).toLocaleString();
const formatDuration = (value: number) => `${(value / 1000).toFixed(3)}s`;

function spawnCacheHits(invocation: ComparisonInvocation): string | undefined {
  if (invocation.bep.status !== "ok") return undefined;
  const counts = invocation.bep.data.runnerCounts;
  if (counts === undefined) return undefined;
  const summary = summarizeRunners(counts);
  return summary === null ? "0 spawns" : `${summary.hitPct}% (${summary.cached}/${summary.total})`;
}

function testSummary(invocation: ComparisonInvocation): string | undefined {
  if (invocation.bep.status !== "ok") return undefined;
  const tests = invocation.bep.data.tests;
  if (tests.length === 0) return undefined;
  const passed = tests.filter((t) => t.status === "PASSED").length;
  const failed = tests
    .filter((t) => t.status !== "PASSED")
    .map((t) => `${testName(t)} (${t.status})`)
    .sort();
  return failed.length === 0
    ? `${passed}/${tests.length} passed`
    : `${passed}/${tests.length} passed\n${failed.join("\n")}`;
}

export function comparisonRows(
  left: ComparisonInvocation | null,
  right: ComparisonInvocation | null,
): ComparisonRow[] {
  const hasTests =
    (left !== null && testSummary(left) !== undefined) ||
    (right !== null && testSummary(right) !== undefined);
  return [
    row("Duration", (invocation) => duration(invocation.record), left, right, formatDuration),
    row("Spawn cache hits", spawnCacheHits, left, right),
    row("Exit code", (invocation) => invocation.record.exitCode, left, right),
    ...(hasTests ? [row("Tests", testSummary, left, right)] : []),
    row("Invocation ID", (invocation) => invocation.record.id, left, right),
    row("Command", (invocation) => invocation.record.cmd, left, right),
    row("Command arguments", (invocation) => invocation.record.commandArguments, left, right),
    row("Workspace", (invocation) => invocation.record.workspace, left, right),
    row("Start date", (invocation) => invocation.record.startedAt, left, right, formatDate),
    row(
      "Explicit command options",
      (invocation) => bepOptions(invocation)?.explicitCmdLine,
      left,
      right,
    ),
    row("Effective command options", (invocation) => bepOptions(invocation)?.cmdLine, left, right),
    row(
      "Explicit startup options",
      (invocation) => bepOptions(invocation)?.explicitStartupOptions,
      left,
      right,
    ),
    row(
      "Effective startup options",
      (invocation) => bepOptions(invocation)?.startupOptions,
      left,
      right,
    ),
  ];
}

/** The combobox uses its display label as both row key and lookup key. */
export function comparisonLabels(records: readonly InvocationRecord[]): string[] {
  const names = records.map((r) => `${r.cmd ?? "?"} ${r.commandArguments ?? r.id}`);
  const short = records.map((r, i) => `${names[i]} (${r.id.slice(0, 8)})`);
  const counts = new Map<string, number>();
  for (const label of short) counts.set(label, (counts.get(label) ?? 0) + 1);
  return short.map((label, i) =>
    counts.get(label) !== 1 ? `${names[i]} (${records[i].id})` : label,
  );
}
