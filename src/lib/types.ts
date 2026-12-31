export interface ModuleNode {
  key: string;
  name: string;
  version: string;
  unexpanded?: boolean;
  dependencies: ModuleNode[];
  cycles?: ModuleNode[];
  extensionUsages?: ExtensionUsage[];
}

export interface ExtensionUsage {
  key: string;
  unexpanded?: boolean;
  used_repos?: string[];
  unused_repos?: string[];
}

export interface ModuleRepo {
  canonicalName: string;
  apparentName?: string;
  originalName?: string;
  repoRuleName: string;
  repoRuleBzlLabel?: string;
}

export interface ModuleExplanation {
  text: string;
  warning: string | null;
}

export interface ModulesSnapshot {
  root: ModuleNode;
  warning: string | null;
}

/** The analyzed root and exact configuration of one dependency in its graph. */
export interface TargetContext {
  root: string;
  checksum: string;
}

/** The one item currently selected in the target explorer. */
export type ExplorerSelection =
  | { kind: "target"; label: string; context?: TargetContext; fromPackage?: true }
  | { kind: "package"; path: string };

/** Each streamed_jsonproto Target has one payload matching its type. */
type TargetFields = { name: string; [field: string]: unknown };

export type PackageTarget = {
  type: "RULE" | "SOURCE_FILE" | "GENERATED_FILE" | "PACKAGE_GROUP" | "ENVIRONMENT_GROUP";
  rule?: TargetFields & { ruleClass: string };
  sourceFile?: TargetFields;
  generatedFile?: TargetFields;
  packageGroup?: TargetFields;
  environmentGroup?: TargetFields;
};

/** Location attached to a build target when the core has source metadata. */
export interface TargetLocation {
  file: string;
  line: number;
}

/** One selectable Bazel target. Labels are the stable identity used by the UI. */
export interface Target {
  label: string;
  pkg: string;
  name: string;
  ruleClass: string;
  location: TargetLocation | null;
}

/** Fetch status and timestamp for one workspace target index. */
export interface TargetIndexMeta {
  fetchedAt: number;
  status: "ok" | "partial";
}

/** The labels and rule classes needed by the target tree and search. */
export interface TargetIndex {
  meta: TargetIndexMeta;
  targets: Target[];
}

export type TargetInput = { label: string } | { file: string };
export type TargetAttribute = {
  name: string;
  /** The browser preview captured types without rule documentation. */
  type?: string;
} & ({ inputs: TargetInput[] } | { value: unknown });

/** Stardoc RuleInfo in ProtoJSON. Only help lookups need specific fields. */
export interface RuleInfo {
  [field: string]: unknown;
  docString?: string;
  attribute?: {
    [field: string]: unknown;
    name: string;
    type?: string | number;
    docString?: string;
  }[];
}

/** Query attributes and rule documentation loaded only after selecting a target. */
export interface TargetDetail {
  target: Target;
  ruleClassInfo: RuleInfo | null;
  attributes: (TargetAttribute & { explicitlySpecified: boolean })[];
  ruleOutput: string[];
  status: "ok" | "partial";
}

/** A key/value pair carried by an action, such as an environment variable. */
export interface ActionKeyValue {
  key: string;
  value: string;
}

/** Public metadata of the configuration an action runs under. */
export interface ActionConfiguration {
  mnemonic: string;
  platformName: string;
  checksum: string;
  isTool: boolean;
}

/** Fields displayed for an expanded action. */
interface TargetAction {
  aspectDescriptorIds: number[];
  actionKey: string;
  mnemonic: string;
  arguments: string[];
  environmentVariables: ActionKeyValue[];
  discoversInputs: boolean;
  executionInfo: ActionKeyValue[];
  paramFiles: { execPath: string; arguments: string[] }[];
  executionPlatform: string;
  templateContent: string;
  substitutions: ActionKeyValue[];
  fileContents: string;
  unresolvedSymlinkTarget: string;
  isExecutable: boolean;
}

export interface ActionSummary {
  mnemonic: string;
  output: string;
  extraOutputs: number;
  isTool: boolean;
}

export interface ActionPage {
  id: number;
  total: number;
  rows: ActionSummary[];
}

export interface ArtifactPath {
  producer?: number;
  path: string;
  tree: boolean;
}

export interface ActionDetail {
  action: TargetAction;
  owner: string;
  ruleClass: string | null;
  configuration: ActionConfiguration | null;
  aspects: { id: number; name: string; parameters: ActionKeyValue[] }[];
  outputs: ArtifactPath[];
  inputs:
    | { paths: ArtifactPath[]; truncated?: boolean; error?: never }
    | { error: string; paths?: never };
}

export type TargetTab = "ruleClass" | "definition" | "configured" | "actions";

export type ConfigurationSummary = Pick<ActionConfiguration, "checksum" | "mnemonic" | "isTool">;
export type ConfiguredInput = ConfigurationSummary & { label: string };

/** A single cquery result with its resolved attributes and direct inputs. */
export interface ConfiguredTarget {
  inputs: ConfiguredInput[];
  configuration:
    | (ActionConfiguration & {
        id: number;
        fragments: { name: string; fragmentOptionNames: string[] }[];
        fragmentOptions: {
          name: string;
          options: { name: string | null; value: string | null }[];
        }[];
      })
    | null;
  attributes: TargetAttribute[];
}

/** Each result has exactly one key, `configured` or `actions`, identifying the tab that produced it. */
export type TargetTabData = { configured: ConfiguredTarget } | { actions: ActionPage };

/** A user-facing summary for a failed core operation. */
export interface IngestError {
  exitCode: number | null;
  summary: string;
}

/** Target patterns included in discovery. */
export interface TargetScope {
  include: string[];
}

/** Per-workspace state inside the aggregate snapshot. */
export interface WorkspaceState {
  workspace: string;
  scope: TargetScope;
  /** Equal for matching Git origins within one app-state snapshot. */
  repositoryGroup?: number;
  rootRelpath?: string | null;
}

/** The result of one target-list refresh: the parsed index, or the error
 * that prevented it. A partial fetch carries both. */
export interface TargetLoad {
  snapshot: TargetIndex | null;
  error: IngestError | null;
}

/** One Bazel invocation Zelith owns; presence in `invocations` means the
 * core still owns its worker, including the final output drain. */
export interface ZelithOwnedInvocation {
  id: string;
  workspace: string;
  cmd: string;
  commandArguments: string;
  startedAt: number;
  stoppable: boolean;
  stopping: boolean;
  console: boolean;
}

/** The local facts of one released terminal invocation whose build-event
 * record is missing or unreadable. `processExitCode` is the Bazel process's
 * own exit, never a BEP exit code, `output` is its bounded terminal tail,
 * and the entry is never persisted. */
export interface ProcessDiagnostic {
  id: string;
  workspace: string;
  cmd: string;
  commandArguments: string;
  startedAt: number;
  processExitCode: number | null;
  output: string;
}

/** The workspace-scoped history reply: saved build-event records, or the
 * store failure that kept them from loading, plus the workspace's local
 * diagnostics for terminal completions without a readable record. */
export type InvocationHistory = {
  saved: { Ok: InvocationRecord[] } | { Err: string };
  diagnostics: ProcessDiagnostic[];
};

/** The aggregate core snapshot pushed on every change; `revision` grows
 * monotonically so stale pushes cannot overwrite newer state. */
export interface AppState {
  revision: number;
  besError: string | null;
  /** The actual bound endpoint, or null if the receiver cannot accept invocations. */
  besEndpoint: string | null;
  bazel: string | null;
  lastWorkspace: string | null;
  workspaces: WorkspaceState[];
  invocations: ZelithOwnedInvocation[];
}

/** `open_workspace` reply: the canonical id plus the fresh aggregate state. */
export interface OpenWorkspaceResult {
  workspace: string;
  state: AppState;
}

/** Commands accepted by the Run dialog. */
export type BazelCommand = "build" | "test" | "run";

/** An invocation and the facts observed in its build events. */
export interface InvocationRecord {
  id: string;
  workspace?: string;
  rootRelpath?: string | null;
  cmd?: string;
  commandArguments?: string;
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number;
}

/** A section result that distinguishes missing, partial, and failed data. */
export type Section<T> =
  | { status: "ok"; data: T }
  | { status: "incomplete" | "truncated"; data: T; note: string }
  | { status: "missing" | "pending" }
  | { status: "parse_error" | "read_error" | "not_available"; note: string };

/** One `bazel info` key/value pair reported for a workspace. */
export interface BazelInfoEntry {
  key: string;
  value: string;
}

/** Release version and every `bazel info` entry for one workspace. */
export interface WorkspaceInfo {
  version: string | null;
  entries: BazelInfoEntry[];
}

/** One BEP runner_count entry. Bazel can leave exec_kind empty. */
export interface RunnerCount {
  name: string;
  count: number;
  execKind?: string;
}

export interface ActionCacheStatistics {
  sizeInBytes?: string;
  saveTimeInMs?: string;
  hits: number;
  misses: number;
  missDetails: Array<{ reason: string | number; count: number }>;
  loadTimeInMs?: string;
  cacheCheckSemaphoreWaitTimeInMs?: string;
}

/** BEP BuildMetrics.ActionSummary. Decimal strings preserve 64-bit integers. */
export interface BepActionSummary {
  actionsCreated?: string;
  actionsCreatedNotIncludingAspects?: string;
  actionsExecuted: string;
  actionData: Array<{
    mnemonic: string;
    actionsExecuted: string;
    firstStartedMs: string;
    lastEndedMs: string;
    systemTime?: string;
    userTime?: string;
    actionsCreated: string;
  }>;
  remoteCacheHits?: string;
  runnerCount: RunnerCount[];
  actionCacheStatistics?: ActionCacheStatistics;
}

/** Output artifacts reused from the action cache. */
export interface ReusedArtifacts {
  files: number;
  bytes: number;
}

/** Hit/miss counter pair (e.g. remote analysis cache). */
export interface CounterPair {
  hits: number;
  misses: number;
}

/** Bazel-reported cache counters from BEP `BuildMetrics`. */
export interface CacheMetrics {
  reusedArtifacts?: ReusedArtifacts;
  remoteAnalysisCache?: CounterPair;
}

export interface TestKey {
  readonly label: string;
  readonly configuration?: string;
}

/** Parsed build-event data retained for inspection in the invocation view. */
export interface Bep {
  targets: Array<{ label: string; ok: boolean; aspect?: string; configuration?: string }>;
  tests: Array<
    TestKey & {
      status: string;
      totalNumCached?: number;
      totalRunCount?: number;
    }
  >;
  originalCommandLine?: string;
  canonicalCommandLine?: string;
  options?: {
    startupOptions: string[];
    explicitStartupOptions: string[];
    cmdLine: string[];
    explicitCmdLine: string[];
  };
  actionSummary?: BepActionSummary;
  cacheMetrics?: CacheMetrics;
  truncated: boolean;
}

export interface ArtifactFile {
  pathPrefix: string[];
  name: string;
}

export interface OutputGroup {
  name: string;
  incomplete: boolean;
  fileSets: { id: string }[];
  inlineFiles: ArtifactFile[];
}

export interface Artifacts {
  targets: Array<
    Bep["targets"][number] & {
      outputGroup: OutputGroup[];
      directoryOutput: ArtifactFile[];
    }
  >;
  namedSetOfFiles: Array<{
    id: string;
    files: ArtifactFile[];
    fileSets: { id: string }[];
  }>;
}

/** Saved detail sections associated with an invocation record. */
export interface InvocationDetail {
  record: InvocationRecord;
  log: Section<string>;
  bep: Section<Bep>;
  artifacts: Section<Artifacts>;
}
