import { rowStatus, type InvocationRow } from "./invocation.ts";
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
  | { readonly kind: "invocation"; readonly id: string };

export interface PaletteItem {
  readonly id: string;
  readonly group: PaletteGroup;
  readonly label: string;
  readonly detail?: string;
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

interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly keywords: string;
  readonly shortcut?: string;
  readonly action: PaletteAction;
}

const pageKeywords: Record<Page, string> = {
  workspace: "home bazel info",
  targets: "explorer packages tree",
  modules: "bzlmod dependencies",
  query: "expr bazel",
  history: "invocations logs runs",
  analytics: "stats metrics",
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
      label: "Reload targets",
      keywords: "refresh info scope sync",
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

function commandMatches(command: PaletteCommand, needle: string): boolean {
  return (
    command.label.toLowerCase().includes(needle) || command.keywords.toLowerCase().includes(needle)
  );
}

function invocationItem(row: InvocationRow): PaletteItem {
  const { record } = row;
  const status = rowStatus(row);
  return {
    id: `invocation:${record.id}`,
    group: "invocations",
    label: `${record.cmd ?? "?"} ${record.pattern ?? record.id}`,
    detail: `${status.label} · ${record.id.slice(0, 8)}`,
    action: { kind: "invocation", id: record.id },
  };
}

function invocationRows(input: PaletteInput, needle: string): readonly InvocationRow[] {
  if (!needle) return input.invocations.slice(0, EMPTY_QUERY_INVOCATIONS);

  // Keep live status on duplicate IDs and rank ID hits above command and pattern hits.
  const idHits = input.invocations.filter(({ record }) => record.id.toLowerCase().includes(needle));
  const hits = new Map(idHits.map((row) => [row.record.id, row]));
  for (const record of input.idMatches ?? []) {
    if (!hits.has(record.id)) hits.set(record.id, { record });
  }
  for (const row of input.invocations) {
    const { id, pattern, cmd } = row.record;
    if (pattern?.toLowerCase().includes(needle) || cmd?.toLowerCase().includes(needle)) {
      hits.set(id, row);
    }
  }
  return [...hits.values()].slice(0, MATCH_LIMIT);
}

/** Builds the flat, grouped result list for one palette query. */
export function paletteItems(input: PaletteInput): PaletteItem[] {
  const query = input.query.slice(0, QUERY_LIMIT).trim();
  if (query.startsWith(">")) {
    const needle = query.slice(1).trim().toLowerCase();
    const available = commands(input);
    return (
      needle ? available.filter((command) => commandMatches(command, needle)) : available
    ).map((command) => ({
      id: command.id,
      group: "commands",
      label: command.label,
      shortcut: command.shortcut,
      action: command.action,
    }));
  }
  const needle = query.toLowerCase();
  const targetItems: PaletteItem[] =
    query === "" || input.targetIndex === null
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
