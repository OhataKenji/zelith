import type {
  ActionConfiguration,
  ActionKeyValue,
  ActionDetail,
  ActionSummary,
  ActionPage,
} from "../lib/types.ts";

/** The browser capture stores paths directly, without Bazel's graph IDs. */
export interface CapturedAction {
  output: string;
  mnemonic: string;
  owner: string;
  arguments: string[];
  inputs: string[];
  inputsTruncated?: boolean;
  outputs: string[];
  environmentVariables: ActionKeyValue[];
  configuration: ActionConfiguration | null;
  executionPlatform: string;
}

const graphs = new Map<number, CapturedAction[]>();
let nextId = 0;

export function previewActions(rows: CapturedAction[]): ActionPage {
  const id = ++nextId;
  graphs.set(id, rows);
  return { id, total: rows.length, rows: previewPage(id, 0) };
}

export function releaseActions(id: number): void {
  graphs.delete(id);
}

export function previewPage(id: number, offset: number): ActionSummary[] {
  return graphs
    .get(id)!
    .slice(offset, offset + 100)
    .map(({ mnemonic, output, outputs, configuration }) => ({
      mnemonic,
      output: output || outputs[0] || "—",
      extraOutputs: outputs.length - Number(outputs.includes(output || outputs[0]!)),
      isTool: configuration?.isTool ?? false,
    }));
}

export function previewDetail(id: number, index: number): ActionDetail {
  const rows = graphs.get(id)!;
  const {
    owner,
    configuration,
    inputs,
    inputsTruncated,
    outputs,
    output: _,
    ...action
  } = rows[index]!;
  return {
    owner,
    configuration,
    ruleClass: null,
    aspects: [],
    action: {
      ...action,
      actionKey: "",
      aspectDescriptorIds: [],
      discoversInputs: false,
      executionInfo: [],
      paramFiles: [],
      templateContent: "",
      substitutions: [],
      fileContents: "",
      unresolvedSymlinkTarget: "",
      isExecutable: false,
    },
    outputs: outputs.map((path) => ({ path, tree: false })),
    inputs: {
      truncated: inputsTruncated,
      paths: inputs.map((path) => {
        const producer = rows.findIndex((row) => row.outputs.includes(path));
        return { path, tree: false, producer: producer < 0 ? undefined : producer };
      }),
    },
  };
}
