const MASKABLE_OPTION = /^--(?:\w+_env|env|default_override|invocation_policy)$/;
const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const MISSING_FLAGS_NOTICE =
  "Recorded options are unavailable for this invocation. Review or enter options before running.";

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

/** Builds RunDialog initial options and warning notice from recorded BEP options.
 * The runner assigns a fresh ID. Never pass a masked value back to Bazel. */
export function rerunPrompt(options?: { explicitCmdLine: readonly string[] }): {
  flags: string;
  notice?: string;
} {
  if (!options) return { flags: "", notice: MISSING_FLAGS_NOTICE };

  const recorded = options.explicitCmdLine.filter((flag) => !flag.startsWith("--invocation_id="));
  const kept = recorded.filter((flag, index) => {
    // Bazel can record an option and its value as two arguments.
    const next = recorded[index + 1];
    if (MASKABLE_OPTION.test(flag) && next && !next.startsWith("--")) {
      return !next.endsWith("[REDACTED]");
    }
    if (!flag.endsWith("[REDACTED]")) return true;
    const option = flag.startsWith("--") ? flag.split(/[=\s]/, 1)[0] : recorded[index - 1];
    return !MASKABLE_OPTION.test(option ?? "");
  });
  const flags = formatOptions(kept);
  return kept.length === recorded.length
    ? { flags }
    : {
        flags,
        notice: "Masked environment variables were omitted. Review options before running.",
      };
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
