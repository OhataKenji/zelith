const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const MISSING_FLAGS_NOTICE =
  "Recorded options are unavailable for this invocation. Review or enter options before running.";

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

/** Prefill recorded options as saved. Only the invocation ID is assigned afresh. */
export function rerunPrompt(options?: { explicitCmdLine: readonly string[] }): {
  flags: string;
  notice?: string;
} {
  if (!options) return { flags: "", notice: MISSING_FLAGS_NOTICE };
  const flags = optionGroups(options.explicitCmdLine)
    .filter(([flag]) => !/^--invocation_id(?:[=\s]|$)/.test(flag))
    .flat();
  return { flags: formatOptions(flags) };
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
