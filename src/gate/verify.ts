export type GateStatus = "green" | "not_green" | "not_ancestor" | "unknown" | "invalid";

export type GateCode =
  | "ok"
  | "gate.bad_sha"
  | "gate.api_error"
  | "gate.not_ancestor"
  | "gate.not_green";

export interface GateInput {
  sha: string;
  requireAncestor: boolean;
  defaultBranch: string;
  workflows: string[];
}

export type CiLookup =
  | { state: "green"; runUrl: string }
  | { state: "none"; detail: string }
  | { state: "unknown"; reason: string };

export interface GateDeps {
  commitExists(sha: string): boolean;
  isAncestorOf(sha: string, ref: string): boolean | null;
  findGreenCi(sha: string, workflow: string): CiLookup;
}

export interface GateResult {
  status: GateStatus;
  code: GateCode;
  sha: string;
  message: string;
  workflow?: string;
  runUrl?: string;
  runs?: Array<{ workflow: string; runUrl: string }>;
  ancestor?: boolean | null;
}

const FULL_SHA = /^[0-9a-f]{40}$/i;

export function verifyExactSha(input: GateInput, deps: GateDeps): GateResult {
  const sha = input.sha.trim();

  if (!FULL_SHA.test(sha)) {
    return {
      status: "invalid",
      code: "gate.bad_sha",
      sha,
      message: `--sha must be a full 40-character commit SHA (got ${sha.length} characters)`,
    };
  }

  const normalized = sha.toLowerCase();

  if (!deps.commitExists(normalized)) {
    return {
      status: "unknown",
      code: "gate.api_error",
      sha: normalized,
      message: `cannot prove commit ${normalized}: it is not present locally and the GitHub evidence adapter is not wired up`,
    };
  }

  if (input.requireAncestor) {
    const ancestor = deps.isAncestorOf(normalized, input.defaultBranch);
    if (ancestor === null) {
      return {
        status: "unknown",
        code: "gate.api_error",
        sha: normalized,
        message: `cannot determine whether ${normalized} is an ancestor of ${input.defaultBranch}`,
        ancestor: null,
      };
    }
    if (!ancestor) {
      return {
        status: "not_ancestor",
        code: "gate.not_ancestor",
        sha: normalized,
        message: `${normalized} is not an ancestor of ${input.defaultBranch}`,
        ancestor: false,
      };
    }
  }

  let firstUnknown: GateResult | null = null;
  const runs: Array<{ workflow: string; runUrl: string }> = [];
  for (const workflow of input.workflows) {
    const ci = deps.findGreenCi(normalized, workflow);
    if (ci.state === "green") {
      runs.push({ workflow, runUrl: ci.runUrl });
      continue;
    }
    if (ci.state === "none") {
      return {
        status: "not_green",
        code: "gate.not_green",
        sha: normalized,
        workflow,
        message: `no completed green \`${workflow}\` run exists for ${normalized} (${ci.detail})`,
        ancestor: input.requireAncestor ? true : null,
      };
    }
    firstUnknown ??= {
      status: "unknown",
      code: "gate.api_error",
      sha: normalized,
      workflow,
      message: `cannot query \`${workflow}\` for ${normalized}: ${ci.reason}`,
      ancestor: input.requireAncestor ? true : null,
    };
  }

  if (firstUnknown) return firstUnknown;

  const lastWorkflow = input.workflows[input.workflows.length - 1];
  return {
    status: "green",
    code: "ok",
    sha: normalized,
    message: `release-green: ${normalized}`,
    workflow: lastWorkflow,
    runs,
    ancestor: input.requireAncestor ? true : null,
  };
}
