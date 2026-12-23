const SAFE_SHELL_ARGUMENT = /^[A-Za-z0-9_:\-,.%@/=]+$/;
const FLAG_ASSIGNMENT = /^--[A-Za-z0-9_:\-,.%@/]+=/;

export const REDACTION_MARKER = "<REDACTED>";

export interface RunPrompt {
  flags: string;
  notice?: "missing" | { omitted: string[] };
}

const REDACTABLE_OPTIONS = new Set([
  "--client_env",
  "--action_env",
  "--host_action_env",
  "--repo_env",
  "--test_env",
  "--run_env",
  "--default_override",
  "--invocation_policy",
  "--experimental_tool_command_line",
  "--bes_header",
  "--remote_header",
  "--remote_cache_header",
  "--remote_exec_header",
  "--remote_downloader_header",
  "--remote_default_platform_properties",
  "--registry",
  "--remote_cache",
  "--remote_http_cache",
  "--remote_rest_cache",
  "--remote_bytestream_uri_prefix",
  "--remote_executor",
  "--experimental_remote_downloader",
  "--remote_downloader",
  "--experimental_remote_output_service",
  "--remote_proxy",
  "--remote_cache_proxy",
  "--bes_backend",
  "--bes_proxy",
  "--bes_results_url",
]);

const REDACTABLE_METADATA = new Set([
  "EXPLICIT_COMMAND_LINE",
  "REPO_URL",
  "GIT_URL",
  "GIT_REPOSITORY_URL",
  "CI_REPOSITORY_URL",
  "CIRCLE_REPOSITORY_URL",
  "BUILDKITE_REPO",
  "GITHUB_REPOSITORY",
  "TRAVIS_REPO_SLUG",
]);

// Recognize the stored forms from store/redact.rs, not arbitrary marker text.
function isProtected(flag: string, value: string): boolean {
  switch (flag) {
    case "--build_metadata": {
      const key = value
        .split("=", 1)[0]
        .trim()
        .toUpperCase()
        .replace(/^(STABLE|VOLATILE)_/, "");
      return REDACTABLE_METADATA.has(key);
    }
    case "--remote_default_exec_properties":
      return /^container-registry-(username|password)\s*=/.test(value.trimStart());
    case "--host_jvm_args":
      return /^-D(https?\.proxyPassword|javax\.net\.ssl\.(key|trust)StorePassword)=/.test(value);
    default:
      return REDACTABLE_OPTIONS.has(flag);
  }
}

/** A literal marker in an unrelated option (e.g. --define) is ordinary data. */
export function isRedactedOption(option: string): boolean {
  const split = option.indexOf("=");
  return (
    split > 0 &&
    option.includes(REDACTION_MARKER, split) &&
    isProtected(option.slice(0, split), option.slice(split + 1))
  );
}

/** Compare may need to line up an old, clear pair with one recorded masked flag. */
export function joinOptionPairs(args: readonly string[], mode: "rerun" | "compare"): string[] {
  const options: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (
      value !== undefined &&
      !value.startsWith("--") &&
      isProtected(flag, value) &&
      (mode === "compare" || value.includes(REDACTION_MARKER))
    ) {
      options.push(`${flag}=${value}`);
      i++;
    } else {
      options.push(flag);
    }
  }
  return options;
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
  for (const flag of joinOptionPairs(options.explicitCmdLine, "rerun")) {
    if (isRedactedOption(flag)) {
      omitted.push(flag);
    } else if (!flag.startsWith("--invocation_id=")) {
      kept.push(flag);
    }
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
