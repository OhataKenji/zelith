import type { FileSet, OutputGroup, ReportedFile } from "./types.ts";

/** Expand just the requested BEP group, tolerating missing or repeated sets. */
export function reportedFiles(
  group: OutputGroup,
  sets: Map<string, FileSet>,
): { files: ReportedFile[]; incomplete: boolean } {
  const files = new Map<string, ReportedFile>();
  const queue: FileSet[] = [group];
  const seen = new Set<string>();
  let incomplete = group.incomplete;
  function visit(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    const child = sets.get(id);
    if (child) queue.push(child);
    else incomplete = true;
  }
  for (const node of queue) {
    for (const id of node.children) {
      visit(id);
    }
  }
  for (const node of queue) {
    for (const file of node.files) files.set(file.path, file);
  }
  return { files: [...files.values()], incomplete };
}
