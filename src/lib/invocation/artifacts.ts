import type { ArtifactFile, Artifacts, OutputGroup } from "../types.ts";

export function artifactPath({ pathPrefix, name }: ArtifactFile): string {
  return name && [...pathPrefix, name].join("/");
}

/** Follow the references of one output group, including shared and nested sets. */
export function groupPaths(
  group: OutputGroup,
  sets: ReadonlyMap<string, Artifacts["namedSetOfFiles"][number]>,
): { paths: string[]; missing: string[] } {
  // Bazel can report the same output inline and in a named set.
  const paths = new Set(group.inlineFiles.map(artifactPath));
  const ids = new Set(group.fileSets.map((ref) => ref.id));
  const missing: string[] = [];
  // Set iteration visits appended IDs once, even when several sets share a child.
  for (const id of ids) {
    const set = sets.get(id);
    if (!set) {
      missing.push(id);
      continue;
    }
    for (const file of set.files) paths.add(artifactPath(file));
    for (const child of set.fileSets) ids.add(child.id);
  }
  return { paths: [...paths], missing };
}
