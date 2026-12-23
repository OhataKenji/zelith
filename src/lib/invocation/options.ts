const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const REDACTION_MARKER = "<REDACTED>";

export interface RunPrompt {
  flags: string;
  notice?: "missing" | { omitted: string[] };
}

/** The recording has no way to distinguish a literal marker from a hidden value. */
export function isRedactedOption(option: string): boolean {
  return option.includes(REDACTION_MARKER);
}

/** Group a split value with its option without changing the arguments we keep. */
export function optionGroups(args: readonly string[]): string[][] {
  const groups: string[][] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (/^--[^\s=]+$/.test(flag) && value !== undefined && !value.startsWith("--")) {
      groups.push([flag, value]);
      i++;
    } else {
      groups.push([flag]);
    }
  }
  return groups;
}

/** Default options for a freshly opened Run dialog and direct target or package invocations.
 * Re-run takes its options from rerunPrompt instead. */
export function zelithRunFlags(besEndpoint: string | null): string {
  const flags = ["--color=yes", "--curses=no"];
  if (besEndpoint) {
    flags.push(
      `--bes_backend=${besEndpoint}`,
      "--bes_proxy=",
      "--bes_upload_mode=wait_for_upload_complete",
      "--tool_tag=zelith",
    );
  }
  return formatOptions(flags);
}

/** Only the editable flags go to Bazel. The notice lists what to re-enter. */
export function rerunPrompt(options?: { explicitCmdLine: readonly string[] }): RunPrompt {
  if (!options) return { flags: "", notice: "missing" };

  const kept: string[] = [];
  const omitted: string[] = [];
  for (const group of optionGroups(options.explicitCmdLine)) {
    if (/^--invocation_id(?:[=\s]|$)/.test(group[0])) continue;
    if (group.some(isRedactedOption)) omitted.push(group.join("="));
    else kept.push(...group);
  }
  const flags = formatOptions(kept);
  return omitted.length ? { flags, notice: { omitted } } : { flags };
}

/** Quotes one argument for a shell display without changing its value. */
export function quoteShellArgument(argument: string): string {
  if (SAFE_SHELL_ARGUMENT.test(argument)) return argument;

  const prefix = FLAG_ASSIGNMENT.exec(argument)?.[0] ?? "";
  const suffix = argument.slice(prefix.length).replaceAll("'", "'\\''");
  return `${prefix}'${suffix}'`;
}

/** Formats command options as a space-separated shell display. */
export function formatOptions(options: string[]): string {
  return options.map(quoteShellArgument).join(" ");
}
