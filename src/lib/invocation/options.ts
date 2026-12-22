const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const REDACTION_MARKER = "<REDACTED>";
export const MISSING_FLAGS_NOTICE =
  "Recorded options are unavailable for this invocation. Review or enter options before running.";
export const REDACTED_FLAGS_NOTICE =
  "Redacted options were omitted. Re-enter any you need before running.";

/** Each redacted BEP option and its value are stored in a single token. */
export function isRedactedOption(option: string): boolean {
  return option.includes(REDACTION_MARKER);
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

/** Omit redacted options and let the runner assign a fresh invocation ID. */
export function rerunPrompt(options?: { explicitCmdLine: readonly string[] }): {
  flags: string;
  notice?: string;
} {
  if (!options) return { flags: "", notice: MISSING_FLAGS_NOTICE };

  const kept: string[] = [];
  let redacted = false;
  for (const flag of options.explicitCmdLine) {
    if (isRedactedOption(flag)) {
      redacted = true;
    } else if (!flag.startsWith("--invocation_id=")) {
      kept.push(flag);
    }
  }
  const flags = formatOptions(kept);
  return redacted ? { flags, notice: REDACTED_FLAGS_NOTICE } : { flags };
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
