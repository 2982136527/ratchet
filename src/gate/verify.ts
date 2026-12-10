import type { GateProblem, GateReasonCode } from "./errors";

export type GateStatus = "green" | "not_green" | "not_ancestor" | "conflict" | "unknown" | "invalid";
export type GateCode = "ok" | GateReasonCode;

export interface GateInput {
  sha: string;
  requireAncestor: boolean;
  defaultBranch: string;
  workflows: string[];
}

export interface GateRunEvidence {
  workflow: string;
  workflowId?: number;
  runId?: number;
  runAttempt?: number;
  status?: string;
  conclusion?: string | null;
  event?: string;
  headBranch?: string | null;
  headSha?: string;
  completedAt?: string | null;
  url: string;
  runUrl?: string;
}

export interface RunSummary {
  runId: number;
  runAttempt: number;
  status: string;
  conclusion: string | null;
  event: string;
  headBranch: string | null;
  url: string;
}

export type NoneKind = "missing" | "not_success" | "wrong_branch" | "wrong_event" | "pending";

export type CiLookup =
  | { state: "green"; runUrl: string; evidence?: GateRunEvidence }
  | { state: "none"; detail: string; kind?: NoneKind; candidates?: RunSummary[] }
  | { state: "unknown"; reason: string; problem?: GateProblem };

export type AncestorLookup =
  | {
      state: "ancestor";
      compareStatus?: string;
      aheadBy?: number | null;
      behindBy?: number | null;
    }
  | {
      state: "not_ancestor";
      compareStatus?: string;
      aheadBy?: number | null;
      behindBy?: number | null;
    }
  | { state: "unknown"; reason: string; problem?: GateProblem };

export interface GateDeps {
  commitExists?(sha: string): boolean;
  isAncestorOf(sha: string, ref: string): AncestorLookup;
  findGreenCi(sha: string, workflow: string): CiLookup;
}

export interface GateResult {
  status: GateStatus;
  code: GateCode;
  sha: string;
  message: string;
  workflow?: string;
  runUrl?: string;
  runs?: GateRunEvidence[];
  ancestor?: boolean | null;
  ancestorDetail?: string;
  aheadBy?: number | null;
  behindBy?: number | null;
  detailKind?: NoneKind;
  candidates?: RunSummary[];
  problem?: GateProblem;
}

const FULL_SHA = /^[0-9a-f]{40}$/i;

export function normalizeFullSha(raw: string): string | null {
  const value = raw.trim();
  return FULL_SHA.test(value) ? value.toLowerCase() : null;
}

export function badShaResult(raw: string): GateResult {
  const value = raw.trim();
  const normalized = value.toLowerCase();
  return {
    status: "invalid",
    code: "gate.bad_sha",
    sha: normalized,
    message: `--sha must be a full 40-character commit SHA (got ${value.length} characters)`,
  };
}

export function verifyExactSha(input: GateInput, deps: GateDeps): GateResult {
  const normalized = normalizeFullSha(input.sha);
  if (normalized === null) return badShaResult(input.sha);

  if (deps.commitExists && !deps.commitExists(normalized)) {
    const problem: GateProblem = {
      code: "gate.not_found",
      message: `commit ${normalized} does not exist in the checked-out repository`,
    };
    return {
      status: "unknown",
      code: problem.code,
      sha: normalized,
      message: problem.message,
      problem,
    };
  }

  let ancestor: boolean | null = null;
  let ancestorDetail: string | undefined;
  let aheadBy: number | null | undefined;
  let behindBy: number | null | undefined;

  if (input.requireAncestor) {
    const lookup = deps.isAncestorOf(normalized, input.defaultBranch);
    if (lookup.state === "unknown") {
      const problem = lookup.problem ?? { code: "gate.api_error", message: lookup.reason };
      return {
        status: "unknown",
        code: problem.code,
        sha: normalized,
        message: lookup.reason,
        ancestor: null,
        problem,
      };
    }
    if (lookup.state === "not_ancestor") {
      ancestor = false;
      aheadBy = lookup.aheadBy ?? null;
      behindBy = lookup.behindBy ?? null;
      ancestorDetail = `compare ${lookup.compareStatus ?? "not_ancestor"} (ahead ${aheadBy ?? "?"}, behind ${behindBy ?? "?"})`;
      return {
        status: "not_ancestor",
        code: "gate.not_ancestor",
        sha: normalized,
        message: `${normalized} is not an ancestor of ${input.defaultBranch}: ${ancestorDetail}`,
        ancestor,
        ancestorDetail,
        aheadBy: aheadBy,
        behindBy: behindBy,
      };
    }
    ancestor = true;
    aheadBy = lookup.aheadBy ?? null;
    behindBy = lookup.behindBy ?? null;
    ancestorDetail = `compare ${lookup.compareStatus ?? "ancestor"} (ahead ${aheadBy ?? "?"}, behind ${behindBy ?? "?"})`;
  }

  let firstUnknown: GateResult | null = null;
  const runs: GateRunEvidence[] = [];

  for (const workflow of input.workflows) {
    const ci = deps.findGreenCi(normalized, workflow);
    if (ci.state === "green") {
      runs.push(ci.evidence ?? { workflow, runUrl: ci.runUrl, url: ci.runUrl });
      continue;
    }
    if (ci.state === "none") {
      return {
        status: "not_green",
        code: "gate.not_green",
        sha: normalized,
        workflow,
        message: `${workflow}: ${ci.detail}`,
        ancestor,
        ancestorDetail,
        aheadBy: aheadBy,
        behindBy: behindBy,
        detailKind: ci.kind ?? "missing",
        candidates: ci.candidates ?? [],
      };
    }
    firstUnknown ??= {
      status: "unknown",
      code: ci.problem?.code ?? "gate.api_error",
      sha: normalized,
      workflow,
      message: ci.reason,
      ancestor,
      ancestorDetail,
      aheadBy: aheadBy,
      behindBy: behindBy,
      problem: ci.problem ?? { code: "gate.api_error", message: ci.reason },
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
    runUrl: runs[runs.length - 1]?.url,
    runs,
    ancestor,
    ancestorDetail,
    aheadBy: aheadBy,
    behindBy: behindBy,
  };
}
