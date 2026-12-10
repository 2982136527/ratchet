import { problemFrom, type GateProblem } from "./errors";
import {
  badShaResult,
  normalizeFullSha,
  verifyExactSha,
  type AncestorLookup,
  type CiLookup,
  type GateCode,
  type GateDeps,
  type GateInput,
  type GateResult,
  type GateRunEvidence,
  type GateStatus,
  type NoneKind,
  type RunSummary,
} from "./verify";

export type GateEvent = "push" | "pull_request" | "merge_group";

export interface WorkflowRef {
  name: string;
  id: number;
  path: string;
}

export interface AncestorEvidence {
  state: "ancestor" | "not_ancestor";
  compareStatus: string;
  aheadBy: number | null;
  behindBy: number | null;
}

export interface PullRequestEvidence {
  sha: string;
  updatedAt: string;
}

export interface RunRequest {
  sha: string;
  workflow: WorkflowRef;
  event: GateEvent;
  branch: string;
  pr: number | null;
  createdSince: string | null;
}

export type RunEvidence =
  | { state: "green"; run: GateRunEvidence }
  | { state: "none"; kind: NoneKind; detail: string; candidates: RunSummary[] };

export interface GateEvidence {
  resolveWorkflows(names: string[]): Promise<WorkflowRef[]>;
  ancestor(sha: string, branch: string): Promise<AncestorEvidence>;
  pullRequest(pr: number): Promise<PullRequestEvidence>;
  runs(request: RunRequest): Promise<RunEvidence>;
  tagExists(tag: string): Promise<boolean>;
  releaseExists(tag: string): Promise<boolean>;
}

export interface GateRunInput extends GateInput {
  repo: string;
  event: GateEvent;
  pr: number | null;
  branch: string;
  tag: string | null;
}

export interface WorkflowState {
  name: string;
  workflowId: number;
  path: string;
  green: boolean | null;
  run?: GateRunEvidence;
  detail?: string;
  kind?: NoneKind;
  candidates?: RunSummary[];
}

export interface TagState {
  checked: boolean;
  name?: string;
  exists?: boolean;
  releaseExists?: boolean;
}

export interface GateRunResult extends GateResult {
  workflows: WorkflowState[];
  tag: TagState;
}

export const PR_RUN_WINDOW_DAYS = 7;

export type GateExitCode = 0 | 2 | 3 | 4 | 5 | 6;

export function exitCodeFor(result: GateResult): GateExitCode {
  if (result.status === "green") return 0;
  if (result.status === "invalid") return 2;
  if (result.code === "gate.workflow_unknown") return 3;
  if (result.status === "not_green" || result.status === "not_ancestor") return 4;
  if (result.status === "conflict") return 6;
  return 5;
}

export async function runGate(input: GateRunInput, evidence: GateEvidence): Promise<GateRunResult> {
  const normalized = normalizeFullSha(input.sha);
  if (normalized === null) {
    return wrap(badShaResult(input.sha), [], tagFor(input.tag, false));
  }

  if (input.workflows.length === 0) {
    return wrap(
      failure("unknown", "gate.workflow_unknown", normalized, "gate.required_workflows is empty", {
        code: "gate.workflow_unknown",
        message: "gate.required_workflows is empty",
      }),
      [],
      tagFor(input.tag, false),
    );
  }

  let refs: WorkflowRef[];
  try {
    refs = await evidence.resolveWorkflows(input.workflows);
  } catch (caught) {
    const problem = problemFrom(caught);
    return wrap(failure("unknown", problem.code, normalized, problem.message, problem), [], tagFor(input.tag, false));
  }

  const byName = new Map(refs.map((ref) => [ref.name, ref]));
  for (const name of input.workflows) {
    if (!byName.has(name)) {
      const problem: GateProblem = {
        code: "gate.workflow_unknown",
        message: `workflow \`${name}\` was not resolved to an id`,
      };
      return wrap(failure("unknown", problem.code, normalized, problem.message, problem), [], tagFor(input.tag, false));
    }
  }

  let createdSince: string | null = null;
  if (input.event === "pull_request") {
    if (input.pr === null) {
      const problem: GateProblem = { code: "gate.pr_missing", message: "--event=pull_request requires --pr <number>" };
      return wrap(failure("invalid", problem.code, normalized, problem.message, problem), [], tagFor(input.tag, false));
    }
    try {
      const pull = await evidence.pullRequest(input.pr);
      const head = pull.sha.toLowerCase();
      if (head !== normalized) {
        return wrap(
          failure(
            "conflict",
            "gate.pr_head_mismatch",
            normalized,
            `PR #${input.pr} head is ${head}, not ${normalized}`,
            { code: "gate.pr_head_mismatch", message: `PR #${input.pr} head is ${head}, not ${normalized}` },
          ),
          [],
          tagFor(input.tag, false),
        );
      }
      const updated = Date.parse(pull.updatedAt);
      if (!Number.isFinite(updated)) {
        const problem: GateProblem = {
          code: "gate.api_error",
          message: `GitHub returned an unparsable updated_at for PR #${input.pr}: ${pull.updatedAt}`,
        };
        return wrap(failure("unknown", problem.code, normalized, problem.message, problem), [], tagFor(input.tag, false));
      }
      createdSince = new Date(updated - PR_RUN_WINDOW_DAYS * 86_400_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
    } catch (caught) {
      const problem = problemFrom(caught);
      return wrap(failure("unknown", problem.code, normalized, problem.message, problem), [], tagFor(input.tag, false));
    }
  }

  let ancestorLookup: AncestorLookup | null = null;
  if (input.requireAncestor) {
    try {
      const found = await evidence.ancestor(normalized, input.defaultBranch);
      ancestorLookup =
        found.state === "ancestor"
          ? {
              state: "ancestor",
              compareStatus: found.compareStatus,
              aheadBy: found.aheadBy,
              behindBy: found.behindBy,
            }
          : {
              state: "not_ancestor",
              compareStatus: found.compareStatus,
              aheadBy: found.aheadBy,
              behindBy: found.behindBy,
            };
    } catch (caught) {
      const problem = problemFrom(caught);
      ancestorLookup = { state: "unknown", reason: problem.message, problem };
    }
  }

  const ciLookups = new Map<string, CiLookup>();
  if (ancestorLookup === null || ancestorLookup.state === "ancestor") {
    for (const workflow of input.workflows) {
      const ref = byName.get(workflow);
      if (ref === undefined) {
        ciLookups.set(workflow, {
          state: "none",
          kind: "missing",
          detail: `workflow \`${workflow}\` was not resolved`,
        });
        break;
      }
      let lookup: CiLookup;
      try {
        const found = await evidence.runs({
          sha: normalized,
          workflow: ref,
          event: input.event,
          branch: input.branch,
          pr: input.pr,
          createdSince,
        });
        lookup =
          found.state === "green"
            ? { state: "green", runUrl: found.run.url, evidence: found.run }
            : { state: "none", kind: found.kind, detail: found.detail, candidates: found.candidates };
      } catch (caught) {
        const problem = problemFrom(caught);
        lookup = { state: "unknown", reason: problem.message, problem };
      }
      ciLookups.set(workflow, lookup);
      if (lookup.state === "none") break;
    }
  }

  const deps: GateDeps = {
    isAncestorOf: (): AncestorLookup =>
      ancestorLookup ?? { state: "unknown", reason: "the ancestor check was not requested" },
    findGreenCi: (_sha, workflow): CiLookup =>
      ciLookups.get(workflow) ?? {
        state: "none",
        kind: "missing",
        detail: `workflow \`${workflow}\` was not queried`,
      },
  };

  const verdict = verifyExactSha(
    {
      sha: input.sha,
      requireAncestor: input.requireAncestor,
      defaultBranch: input.defaultBranch,
      workflows: input.workflows,
    },
    deps,
  );

  let tag = tagFor(input.tag, false);
  if (input.tag !== null && verdict.status === "green") {
    tag = { checked: true, name: input.tag };
    try {
      const exists = await evidence.tagExists(input.tag);
      if (exists) {
        return wrap(
          failure(
            "conflict",
            "gate.tag_exists",
            verdict.sha,
            `tag ${input.tag} already exists in ${input.repo}`,
            { code: "gate.tag_exists", message: `tag ${input.tag} already exists in ${input.repo}` },
          ),
          workflowStates(input, verdict, byName),
          { ...tag, exists: true },
        );
      }
      const releaseExists = await evidence.releaseExists(input.tag);
      if (releaseExists) {
        return wrap(
          failure(
            "conflict",
            "gate.release_exists",
            verdict.sha,
            `release ${input.tag} already exists in ${input.repo}`,
            { code: "gate.release_exists", message: `release ${input.tag} already exists in ${input.repo}` },
          ),
          workflowStates(input, verdict, byName),
          { ...tag, exists: false, releaseExists: true },
        );
      }
      tag = { ...tag, exists: false, releaseExists: false };
    } catch (caught) {
      const problem = problemFrom(caught);
      return wrap(
        failure("unknown", problem.code, verdict.sha, problem.message, problem),
        workflowStates(input, verdict, byName),
        tag,
      );
    }
  } else if (input.tag !== null) {
    tag = { checked: false, name: input.tag };
  }

  return wrap(verdict, workflowStates(input, verdict, byName), tag);
}

function workflowStates(input: GateRunInput, verdict: GateResult, refs: Map<string, WorkflowRef>): WorkflowState[] {
  return input.workflows.map((name) => {
    const ref = refs.get(name);
    const run = verdict.runs?.find((item) => item.workflow === name);
    const isDecisive = verdict.workflow === name;
    let green: boolean | null = null;
    if (run) green = true;
    else if (isDecisive) green = verdict.status === "not_green" ? false : null;
    const state: WorkflowState = {
      name,
      workflowId: ref?.id ?? 0,
      path: ref?.path ?? "",
      green,
    };
    if (run) state.run = run;
    if (isDecisive && verdict.status !== "green") {
      state.detail = verdict.message;
      if (verdict.detailKind) state.kind = verdict.detailKind;
      if (verdict.candidates) state.candidates = verdict.candidates;
    }
    return state;
  });
}

function tagFor(tag: string | null, checked: boolean): TagState {
  return tag === null ? { checked: false } : { checked, name: tag };
}

function failure(
  status: GateStatus,
  code: GateCode,
  sha: string,
  message: string,
  problem: GateProblem,
): GateResult {
  return { status, code, sha, message, problem };
}

function wrap(verdict: GateResult, workflows: WorkflowState[], tag: TagState): GateRunResult {
  return { ...verdict, workflows, tag };
}

