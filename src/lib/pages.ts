/** Lens Rail page destinations, in rail order. */
export const pages = [
  { id: "workspace", label: "Workspace" },
  { id: "targets", label: "Targets" },
  { id: "modules", label: "Modules" },
  { id: "query", label: "Query" },
  { id: "history", label: "Invocations" },
  { id: "analytics", label: "Analytics" },
  { id: "settings", label: "Settings" },
] as const;

export type Page = (typeof pages)[number]["id"];

export function pageShortcut(page: Page, isMac: boolean): string {
  return (isMac ? "⌘" : "Ctrl+") + (pages.findIndex(({ id }) => page === id) + 1);
}
