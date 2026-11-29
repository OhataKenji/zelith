const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;
const ZELITH_EXACT_FLAGS = new Set(["--color=yes", "--curses=no"]);
const ZELITH_FLAG_PREFIXES = [
  "--bes_backend=",
  "--bes_proxy=",
  "--bes_upload_mode=",
  "--invocation_id=",
  "--tool_tag=",
];

/** Drops flags Zelith unconditionally injects so Re-run does not accumulate them. */
export function stripZelithFlags(options: readonly string[]): string[] {
  return options.filter(
    (flag) =>
      !ZELITH_EXACT_FLAGS.has(flag) &&
      !ZELITH_FLAG_PREFIXES.some((prefix) => flag.startsWith(prefix)),
  );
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
