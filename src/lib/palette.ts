import { rowStatus, type InvocationRow, type InvocationStatus } from "./invocation.ts";
import { search, type SearchIndex } from "./search.ts";
import { pageShortcut, pages, type Page } from "./pages.ts";
import type { InvocationRecord } from "./types.ts";

export type PaletteGroup = "commands" | "targets" | "invocations";

export type PaletteAction =
  | { readonly kind: "page"; readonly page: Page }
  | { readonly kind: "run" }
  | { readonly kind: "refresh" }
  | { readonly kind: "open-workspace" }
  | { readonly kind: "target"; readonly label: string }
  | { readonly kind: "invocation"; readonly row: InvocationRow };

export interface PaletteItem {
  readonly id: string;
  readonly group: PaletteGroup;
  readonly label: string;
  readonly detail?: string;
  readonly status?: InvocationStatus;
  readonly shortcut?: string;
  readonly action: PaletteAction;
}

export interface PaletteInput {
  readonly query: string;
  readonly targetIndex: SearchIndex | null;
  readonly invocations: ReadonlyArray<InvocationRow>;
  readonly idMatches?: readonly InvocationRecord[];
  readonly canRun: boolean;
  readonly canRefresh: boolean;
  readonly isMac: boolean;
}

const MATCH_LIMIT = 8;
const EMPTY_QUERY_INVOCATIONS = 5;
const QUERY_LIMIT = 512;

export function paletteQueryFor(mode: "quick-open" | "commands", query: string): string {
  const term = query.replace(/^\s*>\s*/, "");
  return mode === "commands" ? ">" + term : term;
}

export function invocationIdQuery(query: string): string | null {
  const value = query.slice(0, QUERY_LIMIT).trim();
  return /^[a-f0-9-]{4,36}$/i.test(value) ? value : null;
}

interface PaletteCommand extends Omit<PaletteItem, "group"> {
  readonly keywords: string;
}

const pageKeywords: Record<Page, string> = {
  workspace: "home bazel info",
  targets: "explorer packages tree",
  modules: "bzlmod dependencies",
  query: "expr bazel",
  history: "invocations logs runs",
  analytics: "stats metrics",
  settings: "scope target patterns bazelrc bes",
};

function commands(input: PaletteInput): PaletteCommand[] {
  const list: PaletteCommand[] = pages.map(({ id, label }) => ({
    id: `command:page-${id}`,
    label: `Go to ${label}`,
    keywords: pageKeywords[id],
    shortcut: pageShortcut(id, input.isMac),
    action: { kind: "page", page: id },
  }));
  if (input.canRun) {
    list.push({
      id: "command:run",
      label: "Run Bazel…",
      keywords: "build test execute",
      shortcut: input.isMac ? "⌘⇧R" : "Ctrl+Shift+R",
      action: { kind: "run" },
    });
  }
  if (input.canRefresh) {
    list.push({
      id: "command:refresh",
      label: "Refresh targets",
      keywords: "reload info scope sync",
      action: { kind: "refresh" },
    });
  }
  list.push({
    id: "command:open-workspace",
    label: "Open workspace…",
    keywords: "folder choose switch",
    shortcut: input.isMac ? "⌘O" : "Ctrl+O",
    action: { kind: "open-workspace" },
  });
  return list;
}

function invocationItem(row: InvocationRow): PaletteItem {
  const { record } = row;
  return {
    id: `invocation:${record.id}`,
    group: "invocations",
    label: `${record.cmd ?? "?"} ${record.commandArguments ?? record.id}`,
    detail: record.id.slice(0, 8),
    status: rowStatus(row),
    action: { kind: "invocation", row },
  };
}

/** Prefer live rows when the same invocation also arrived from SQLite. */
export function paletteRows(
  local: readonly InvocationRow[],
  saved: readonly InvocationRecord[],
): InvocationRow[] {
  const rows = new Map<string, InvocationRow>(local.map((row) => [row.record.id, row]));
  for (const record of saved) {
    if (!rows.has(record.id)) rows.set(record.id, { record });
  }
  return [...rows.values()]
    .sort((a, b) => (b.record.startedAt ?? -1) - (a.record.startedAt ?? -1))
    .slice(0, 200);
}

function idMatches(input: PaletteInput, needle: string): Map<string, InvocationRow> {
  // ID matches identify individual runs, even when the command was repeated.
  if (!invocationIdQuery(needle)) return new Map();
  const idHits = input.invocations.filter(({ record }) => record.id.toLowerCase().includes(needle));
  const hits = new Map(idHits.map((row) => [row.record.id, row]));
  for (const record of input.idMatches ?? []) {
    if (!hits.has(record.id)) hits.set(record.id, { record });
  }

  return hits;
}

function invocationRows(input: PaletteInput, needle: string): readonly InvocationRow[] {
  const hits = idMatches(input, needle);
  const seen = new Set<string>();
  const limit = needle ? MATCH_LIMIT : EMPTY_QUERY_INVOCATIONS;
  for (const row of input.invocations) {
    if (hits.size >= limit) break;
    const { id, commandArguments, cmd } = row.record;
    const command = [cmd, commandArguments].filter(Boolean).join(" ");
    if (!`${command} ${id}`.toLowerCase().includes(needle)) continue;
    const key = command || id;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.set(id, row);
  }
  return [...hits.values()].slice(0, limit);
}

/** Builds the flat, grouped result list for one palette query. */
export function paletteItems(input: PaletteInput): PaletteItem[] {
  const query = input.query.slice(0, QUERY_LIMIT).trim();
  if (query.startsWith(">")) {
    const needle = query.slice(1).trim().toLowerCase();
    return commands(input).flatMap(({ id, label, keywords, shortcut, action }) => {
      const matches =
        label.toLowerCase().includes(needle) || keywords.toLowerCase().includes(needle);
      return matches ? [{ id, group: "commands", label, shortcut, action }] : [];
    });
  }
  const needle = query.toLowerCase();
  const targetItems: PaletteItem[] =
    input.targetIndex === null
      ? []
      : search(input.targetIndex, query, MATCH_LIMIT).map((match) => ({
          id: `target:${match.target.label}`,
          group: "targets",
          label: match.target.label,
          detail: match.target.ruleClass,
          action: { kind: "target", label: match.target.label },
        }));

  const invocationItems = invocationRows(input, needle).map(invocationItem);
  return [...targetItems, ...invocationItems];
}
