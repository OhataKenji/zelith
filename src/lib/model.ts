import type { Target } from "./types";
import { withSpan } from "./telemetry.ts";

/** Splits a Bazel label into package and target name. */
export function splitLabel(label: string): { pkg: string; name: string } {
  const i = label.indexOf("//");
  const rest = i >= 0 ? label.slice(i + 2) : label;
  const c = rest.indexOf(":");
  return c >= 0 ? { pkg: rest.slice(0, c), name: rest.slice(c + 1) } : { pkg: rest, name: rest };
}

/** Uses `:name` for the current package and the full label elsewhere. */
export function displayLabel(label: string, curPkg: string): string {
  if (!label.startsWith("//")) return label;
  const { pkg, name } = splitLabel(label);
  return pkg === curPkg ? `:${name}` : label;
}

/** Removes the package prefix when the file path lies inside that package. */
export function displayPath(path: string, pkg: string): string {
  return pkg !== "" && path.startsWith(pkg + "/") ? path.slice(pkg.length + 1) : path;
}

/** POSIX single-quote escaping; arguments of safe characters stay bare. */
export function shellQuote(argument: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(argument)) return argument;
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}

/** An action's arguments joined into one shell-readable command line. */
export function commandLine(action: { arguments: string[] }): string {
  return action.arguments
    .map((argument, index) =>
      index === 0 ? `'${argument.replaceAll("'", `'\\''`)}'` : shellQuote(argument),
    )
    .join(" ");
}

// ---------------------------------------------------------------------------
// Tree
//
// The directory hierarchy of packages is the skeleton; each package node also
// lists its direct targets as leaves, like files in a file tree. `count` is
// the total number of targets in the subtree. Files belong in the selected
// target's attributes, not in this tree.

/** Directory node used to group packages by Bazel package path. */
export interface DirNode {
  path: string;
  name: string;
  dirs: DirNode[];
  /** Targets declared in this package, sorted by name. */
  targets: Target[];
  /** Total targets in this subtree, local targets plus all descendants. */
  count: number;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Builds the package tree from target package paths; `byPath` resolves a
 * package selection without another scan. Shared by the sidebar tree and
 * the package view.
 */
export function buildTree(targets: readonly Target[]): {
  root: DirNode;
  byPath: Map<string, DirNode>;
} {
  return withSpan("ui.target_tree.build", () => buildTreeUntraced(targets), {
    "target.count": targets.length,
  });
}

function buildTreeUntraced(targets: readonly Target[]): {
  root: DirNode;
  byPath: Map<string, DirNode>;
} {
  const byPath = new Map<string, DirNode>();
  const root: DirNode = { path: "", name: "", dirs: [], targets: [], count: 0 };
  function ensure(path: string): DirNode {
    if (!path) return root;
    const existing = byPath.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const node: DirNode = {
      path,
      name: path.slice(slash + 1),
      dirs: [],
      targets: [],
      count: 0,
    };
    byPath.set(path, node);
    ensure(slash < 0 ? "" : path.slice(0, slash)).dirs.push(node);
    return node;
  }
  for (const target of targets) ensure(target.pkg).targets.push(target);
  // One bottom-up pass sorts each level and rolls child counts upward.
  const finish = (n: DirNode): number => {
    n.dirs.sort((a, b) => a.name.localeCompare(b.name));
    n.targets.sort((a, b) => compare(a.name, b.name));
    n.count = n.targets.length;
    for (const child of n.dirs) n.count += finish(child);
    return n.count;
  };
  finish(root);
  return { root, byPath };
}

/** Whether a rule class marks a test: `*_test` rules and `test_suite`s. */
export function isTestRule(ruleClass: string): boolean {
  return ruleClass.endsWith("_test") || ruleClass === "test_suite";
}

export interface PackageContents {
  readonly dirs: DirNode[];
  readonly targets: Target[];
  readonly pattern: `//${string}:all`;
  readonly primaryCmd: "test" | "build";
}

/** The package view's data: direct targets, the shared //path:all pattern, and primary command. */
export function packageContents({ path, targets, dirs }: DirNode): PackageContents {
  return {
    dirs,
    targets,
    pattern: `//${path}:all`,
    primaryCmd: targets.some((t) => isTestRule(t.ruleClass)) ? "test" : "build",
  };
}

/** Returns package ancestors from the root through the selected package. */
export function ancestorsOf(pkg: string): string[] {
  if (pkg === "") return [];
  const parts = pkg.split("/");
  const ancestors: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    ancestors.push(parts.slice(0, index + 1).join("/"));
  }
  return ancestors;
}
