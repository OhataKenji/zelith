const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const LOCAL_UPLOAD = "--experimental_build_event_upload_strategy=local";
export const COMPACT_EXECUTION_LOG =
  "--execution_log_compact_file=%workspace%/zelith_tmp_bazel_compact_exec_log.binpb.zst";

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
      LOCAL_UPLOAD,
      COMPACT_EXECUTION_LOG,
    );
  }
  return formatOptions(flags);
}

/** Builds RunDialog initial options and warning notice from recorded BEP options.
 * Drops only `--invocation_id=` because the runner assigns a fresh id per invocation. */
export function rerunPrompt(options?: { explicitCmdLine: readonly string[] }): {
  flags: string;
  notice?: string;
} {
  return options
    ? {
        flags: formatOptions(
          options.explicitCmdLine.filter((flag) => !flag.startsWith("--invocation_id=")),
        ),
      }
    : { flags: "", notice: MISSING_FLAGS_NOTICE };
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
