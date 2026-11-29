const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

/** Quotes one argument for a shell display without changing its value. */
export function quoteShellArgument(argument: string): string {
  if (SAFE_SHELL_ARGUMENT.test(argument)) return argument;

  const prefix = FLAG_ASSIGNMENT.exec(argument)?.[0] ?? "";
  const suffix = argument.slice(prefix.length).replaceAll("'", "'\\''");
  return `${prefix}'${suffix}'`;
}

/** Formats command options as a space-separated shell display. */
export function formatOptions(options: readonly string[]): string {
  return options.map(quoteShellArgument).join(" ");
}

function isZelithTail(options: readonly string[], end: number): boolean {
  return (
    end >= 5 &&
    options[end - 5].startsWith("--bes_backend=") &&
    options[end - 4] === "--bes_proxy=" &&
    options[end - 3] === "--bes_upload_mode=wait_for_upload_complete" &&
    options[end - 2].startsWith("--invocation_id=") &&
    options[end - 1] === "--tool_tag=zelith"
  );
}

/**
 * Strips Zelith's own injected terminal and BES flags from BEP
 * `explicitCmdLine` so Re-run and Edit flags… keep only caller options.
 * Must stay in lockstep with `src-tauri/src/runner.rs` and `src-tauri/src/runargs.rs`.
 */
export function rerunOptions(options: readonly string[]): string[] {
  let start = 0;
  let end = options.length;
  while (
    end - start >= 2 &&
    options[start] === "--color=yes" &&
    options[start + 1] === "--curses=no"
  ) {
    start += 2;
  }
  while (end - start >= 5 && isZelithTail(options, end)) {
    end -= 5;
  }
  return options
    .slice(start, end)
    .filter(
      (option) => !option.startsWith("--bes_backend=") && !option.startsWith("--invocation_id="),
    );
}
