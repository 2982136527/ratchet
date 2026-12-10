export type GateReasonCode =
  | "gate.bad_sha"
  | "gate.bad_tag"
  | "gate.not_green"
  | "gate.not_ancestor"
  | "gate.workflow_unknown"
  | "gate.pr_head_mismatch"
  | "gate.pr_missing"
  | "gate.tag_exists"
  | "gate.release_exists"
  | "gate.git_missing"
  | "gate.token_missing"
  | "gate.token_invalid"
  | "gate.unauthorized"
  | "gate.forbidden"
  | "gate.rate_limited"
  | "gate.not_found"
  | "gate.network"
  | "gate.api_error"
  | "gate.evidence_ambiguous";

export interface GateProblem {
  code: GateReasonCode;
  message: string;
  status?: number;
  retryAfterSeconds?: number | null;
  resetAt?: string | null;
  detail?: string;
}

export class GateApiError extends Error {
  readonly problem: GateProblem;

  constructor(problem: GateProblem) {
    super(problem.message);
    this.name = "GateApiError";
    this.problem = problem;
  }
}

export function problemFrom(caught: unknown): GateProblem {
  if (caught instanceof GateApiError) return caught.problem;
  const message = caught instanceof Error ? caught.message : String(caught);
  return {
    code: "gate.api_error",
    message: `unexpected evidence adapter failure: ${clip(message, 200)}`,
  };
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}
