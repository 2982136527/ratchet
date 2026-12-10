import { VERSION } from "../version";
import { GateApiError, clip } from "./errors";
import { createFetchTransport, type HttpTransport } from "./http";
import {
  type AncestorEvidence,
  type GateEvidence,
  type PullRequestEvidence,
  type RunEvidence,
  type RunRequest,
  type WorkflowRef,
} from "./run";
import type { GateRunEvidence, NoneKind, RunSummary } from "./verify";

export const GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const MAX_PAGES = 5;
export const PAGE_SIZE = 100;

export interface GitHubEvidenceOptions {
  repo: string;
  token: string;
  transport?: HttpTransport;
  apiBase?: string;
}

export function createGitHubEvidence(options: GitHubEvidenceOptions): GateEvidence {
  return new GitHubEvidence(options);
}

export function resolveToken(
  env: Record<string, string | undefined> = process.env,
): { token: string; source: string } | null {
  for (const source of ["RATCHET_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const) {
    const raw = env[source];
    if (raw === undefined) continue;
    const token = raw.trim();
    if (token.length === 0) continue;
    if (/[\u0000-\u001f\u007f"\\]/.test(token)) {
      throw new GateApiError({
        code: "gate.token_invalid",
        message: `${source} contains characters that cannot be sent in an HTTP header`,
      });
    }
    return { token, source };
  }
  return null;
}

class GitHubEvidence implements GateEvidence {
  private readonly repo: string;
  private readonly token: string;
  private readonly transport: HttpTransport;
  private readonly apiBase: string;

  constructor(options: GitHubEvidenceOptions) {
    this.repo = options.repo;
    this.token = options.token;
    this.transport = options.transport ?? createFetchTransport();
    this.apiBase = (options.apiBase ?? GITHUB_API_BASE).replace(/\/+$/, "");
  }

  async resolveWorkflows(names: string[]): Promise<WorkflowRef[]> {
    const byId = new Map<number, ApiWorkflow>();
    let total = Number.POSITIVE_INFINITY;

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data = await this.getJson<{ total_count?: unknown; workflows?: unknown }>(
        `/repos/${this.repo}/actions/workflows`,
        { per_page: PAGE_SIZE, page },
      );
      const list = expectArray(data.workflows, "workflows");
      total = typeof data.total_count === "number" ? data.total_count : byId.size + list.length;
      for (const raw of list) {
        const workflow = asWorkflow(raw);
        byId.set(workflow.id, workflow);
      }
      if (list.length === 0 || byId.size >= total) break;
    }

    if (byId.size < total) {
      throw new GateApiError({
        code: "gate.evidence_ambiguous",
        message: `GitHub reported ${total} workflows but only ${byId.size} could be read (limit ${MAX_PAGES * PAGE_SIZE}); refusing to guess which workflow is the gate`,
      });
    }

    const all = [...byId.values()];
    return names.map((name) => {
      const matches = all.filter((workflow) => workflow.name === name);
      if (matches.length === 0) {
        throw new GateApiError({
          code: "gate.workflow_unknown",
          message: `workflow \`${name}\` is not defined in ${this.repo} (${all.length} workflows checked)`,
        });
      }
      if (matches.length > 1) {
        throw new GateApiError({
          code: "gate.workflow_unknown",
          message: `${matches.length} workflows in ${this.repo} are named \`${name}\` (ids ${matches
            .map((workflow) => workflow.id)
            .join(", ")}); refusing to guess which one is the gate`,
        });
      }
      const match = matches[0];
      if (match === undefined) {
        throw new GateApiError({ code: "gate.workflow_unknown", message: `workflow \`${name}\` was not resolved` });
      }
      return { name: match.name, id: match.id, path: match.path };
    });
  }

  async ancestor(sha: string, branch: string): Promise<AncestorEvidence> {
    const data = await this.getJson<{ status?: unknown; ahead_by?: unknown; behind_by?: unknown }>(
      `/repos/${this.repo}/compare/${sha}...${encodeURIComponent(branch)}`,
    );
    const status = typeof data.status === "string" ? data.status : null;
    if (status === null) {
      throw new GateApiError({
        code: "gate.evidence_ambiguous",
        message: `GitHub compare ${sha}...${branch} returned no status`,
      });
    }
    const aheadBy = numberOrNull(data.ahead_by);
    const behindBy = numberOrNull(data.behind_by);
    if (status === "ahead" || status === "identical") {
      return { state: "ancestor", compareStatus: status, aheadBy, behindBy };
    }
    if (status === "behind" || status === "diverged") {
      return { state: "not_ancestor", compareStatus: status, aheadBy, behindBy };
    }
    throw new GateApiError({
      code: "gate.evidence_ambiguous",
      message: `GitHub compare ${sha}...${branch} returned unknown status ${clip(status, 40)}`,
    });
  }

  async pullRequest(pr: number): Promise<PullRequestEvidence> {
    const data = await this.getJson<{ head?: unknown; updated_at?: unknown }>(`/repos/${this.repo}/pulls/${pr}`);
    const head = isRecord(data.head) ? data.head.sha : undefined;
    if (typeof head !== "string" || typeof data.updated_at !== "string") {
      throw new GateApiError({
        code: "gate.api_error",
        message: `GitHub returned a pull request without head.sha/updated_at for #${pr}`,
      });
    }
    return { sha: head.toLowerCase(), updatedAt: data.updated_at };
  }

  async runs(request: RunRequest): Promise<RunEvidence> {
    const sha = request.sha.toLowerCase();
    const byId = new Map<number, ApiRun>();
    let total = Number.POSITIVE_INFINITY;
    let green: ApiRun | null = null;

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const query: Record<string, string | number> = { per_page: PAGE_SIZE, page };
      if (request.event === "pull_request") {
        query.event = "pull_request";
        if (request.createdSince !== null) query.created = `>=${request.createdSince}`;
      } else {
        query.head_sha = sha;
      }
      const data = await this.getJson<{ total_count?: unknown; workflow_runs?: unknown }>(
        `/repos/${this.repo}/actions/workflows/${request.workflow.id}/runs`,
        query,
      );
      const list = expectArray(data.workflow_runs, "workflow_runs");
      total = typeof data.total_count === "number" ? data.total_count : byId.size + list.length;
      for (const raw of list) {
        const run = asRun(raw);
        byId.set(run.id, run);
        if (green === null && isGreen(run, request, sha)) green = run;
      }
      if (green !== null || list.length === 0 || byId.size >= total) break;
    }

    if (green !== null) {
      return { state: "green", run: toEvidence(green, request.workflow) };
    }
    if (byId.size < total) {
      throw new GateApiError({
        code: "gate.evidence_ambiguous",
        message: `GitHub reported ${total} runs for ${request.workflow.name} but only ${byId.size} could be read (limit ${MAX_PAGES * PAGE_SIZE}); refusing to classify a partial list`,
      });
    }
    return classifyNone([...byId.values()], request, sha);
  }

  async tagExists(tag: string): Promise<boolean> {
    return this.exists(`/repos/${this.repo}/git/ref/tags/${encodeURIComponent(tag)}`);
  }

  async releaseExists(tag: string): Promise<boolean> {
    return this.exists(`/repos/${this.repo}/releases/tags/${encodeURIComponent(tag)}`);
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await this.getJson<unknown>(path);
      return true;
    } catch (caught) {
      if (caught instanceof GateApiError && caught.problem.code === "gate.not_found") return false;
      throw caught;
    }
  }

  private async getJson<T>(path: string, query?: Record<string, string | number>): Promise<T> {
    const url = new URL(`${this.apiBase}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, String(value));
      }
    }
    const response = await this.transport.request({
      url: url.toString(),
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": `ratchet/${VERSION}`,
      },
    });

    if (response.status >= 200 && response.status < 300) {
      try {
        return JSON.parse(response.body) as T;
      } catch {
        throw new GateApiError({
          code: "gate.api_error",
          message: `GitHub returned invalid JSON for ${path}`,
        });
      }
    }
    throw this.problemFor(response, path);
  }

  private problemFor(response: { status: number; headers: Record<string, string>; body: string }, path: string): GateApiError {
    const message = apiMessage(response.body);
    const suffix = message.length > 0 ? `: ${clip(message, 160)}` : "";

    if (response.status === 401) {
      return new GateApiError({
        code: "gate.unauthorized",
        status: 401,
        message: "GitHub rejected the token (HTTP 401)",
      });
    }
    if (response.status === 403 || response.status === 429) {
      if (response.status === 429 || isRateLimited(response)) {
        return rateLimitedProblem(response);
      }
      return new GateApiError({
        code: "gate.forbidden",
        status: response.status,
        message: clip(`GitHub returned ${response.status} for ${path}${suffix}`, 200),
      });
    }
    if (response.status === 404) {
      return new GateApiError({
        code: "gate.not_found",
        status: 404,
        message: `GitHub returned 404 for ${path}`,
      });
    }
    if (response.status >= 500) {
      return new GateApiError({
        code: "gate.api_error",
        status: response.status,
        message: clip(`GitHub returned ${response.status} for ${path}${suffix}`, 200),
      });
    }
    return new GateApiError({
      code: "gate.api_error",
      status: response.status,
      message: clip(`GitHub returned ${response.status} for ${path}${suffix}`, 200),
    });
  }
}

interface ApiWorkflow {
  id: number;
  name: string;
  path: string;
}

interface ApiRun {
  id: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  event: string;
  head_branch: string | null;
  head_sha: string;
  html_url: string;
  created_at: string;
  completed_at: string | null;
  pull_requests: Array<{ number: number }>;
}

function asWorkflow(value: unknown): ApiWorkflow {
  if (!isRecord(value) || typeof value.id !== "number" || typeof value.name !== "string" || typeof value.path !== "string") {
    throw new GateApiError({
      code: "gate.evidence_ambiguous",
      message: "GitHub returned a workflow without id/name/path; refusing to guess",
    });
  }
  return { id: value.id, name: value.name, path: value.path };
}

function asRun(value: unknown): ApiRun {
  if (
    !isRecord(value) ||
    typeof value.id !== "number" ||
    typeof value.status !== "string" ||
    typeof value.event !== "string" ||
    typeof value.head_sha !== "string" ||
    typeof value.html_url !== "string"
  ) {
    throw new GateApiError({
      code: "gate.evidence_ambiguous",
      message: "GitHub returned a workflow run without id/status/event/head_sha/html_url; refusing to guess",
    });
  }
  const pullRequests = Array.isArray(value.pull_requests)
    ? value.pull_requests
        .filter(isRecord)
        .map((item) => ({ number: typeof item.number === "number" ? item.number : -1 }))
        .filter((item) => item.number >= 1)
    : [];
  return {
    id: value.id,
    run_attempt: typeof value.run_attempt === "number" ? value.run_attempt : 1,
    status: value.status,
    conclusion: typeof value.conclusion === "string" ? value.conclusion : null,
    event: value.event,
    head_branch: typeof value.head_branch === "string" ? value.head_branch : null,
    head_sha: value.head_sha,
    html_url: value.html_url,
    created_at: typeof value.created_at === "string" ? value.created_at : "",
    completed_at: typeof value.completed_at === "string" ? value.completed_at : null,
    pull_requests: pullRequests,
  };
}

function isGreen(run: ApiRun, request: RunRequest, sha: string): boolean {
  if (run.status !== "completed" || run.conclusion !== "success") return false;
  if (request.event === "pull_request") {
    if (run.event !== "pull_request") return false;
    return associatedWithPullRequest(run, request.pr, sha);
  }
  if (run.event !== request.event) return false;
  if (run.head_sha.toLowerCase() !== sha) return false;
  if (request.event === "push" && run.head_branch !== request.branch) return false;
  return true;
}

function associatedWithPullRequest(run: ApiRun, pr: number | null, sha: string): boolean {
  if (pr === null) return false;
  if (run.pull_requests.length > 0) return run.pull_requests.some((item) => item.number === pr);
  return run.head_sha.toLowerCase() === sha;
}

function classifyNone(runs: ApiRun[], request: RunRequest, sha: string): RunEvidence {
  if (request.event === "pull_request") {
    const prRuns = runs.filter((run) => run.event === "pull_request");
    const summaries = [...prRuns].sort(newestFirst).map(toSummary).slice(0, 10);
    const kind = (value: NoneKind, detail: string): RunEvidence => ({
      state: "none",
      kind: value,
      detail,
      candidates: summaries,
    });
    const associated = prRuns.filter((run) => associatedWithPullRequest(run, request.pr, sha));
    if (associated.length === 0) {
      return prRuns.length === 0
        ? kind("missing", `no pull_request run exists in the 7-day window for PR #${request.pr ?? "?"}`)
        : kind(
            "missing",
            `pull_request runs exist in the window, but none is associated with PR #${request.pr ?? "?"} and SHA ${sha}`,
          );
    }
    const latest = [...associated].sort(newestFirst)[0];
    if (latest !== undefined && latest.status !== "completed") {
      return kind("pending", `latest pull_request run for PR #${request.pr ?? "?"} is ${latest.status}`);
    }
    return kind("not_success", `pull_request runs for PR #${request.pr ?? "?"}: ${summaryLine(associated)}`);
  }

  const all = runs.filter((run) => run.head_sha.toLowerCase() === sha);
  const summaries = [...all].sort(newestFirst).map(toSummary).slice(0, 10);
  const kind = (value: NoneKind, detail: string): RunEvidence => ({
    state: "none",
    kind: value,
    detail,
    candidates: summaries,
  });

  if (request.event === "merge_group") {
    const group = all.filter((run) => run.event === "merge_group");
    if (group.length === 0) return kind("missing", `no merge_group run exists for this SHA`);
    const latest = [...group].sort(newestFirst)[0];
    if (latest !== undefined && latest.status !== "completed") {
      return kind("pending", `latest merge_group run for this SHA is ${latest.status}`);
    }
    return kind("not_success", `merge_group runs for this SHA: ${summaryLine(group)}`);
  }

  const onBranch = all.filter((run) => run.event === "push" && run.head_branch === request.branch);
  if (onBranch.length === 0) {
    const pushSuccesses = all.filter((run) => run.event === "push" && isCompletedSuccess(run));
    if (pushSuccesses.length > 0) {
      const branches = [...new Set(pushSuccesses.map((run) => run.head_branch ?? "null"))].slice(0, 3).join(", ");
      return kind("wrong_branch", `a completed/success push run exists only on ${branches}, not ${request.branch}`);
    }
    const successOtherEvent = all.find((run) => run.event !== "push" && isCompletedSuccess(run));
    if (successOtherEvent !== undefined) {
      return kind(
        "wrong_event",
        `a completed/success ${successOtherEvent.event} run exists, but release-green requires event=push on ${request.branch}`,
      );
    }
    if (all.length === 0) return kind("missing", `no workflow run exists for this SHA`);
    return kind("not_success", `runs for this SHA: ${summaryLine(all)}`);
  }

  const latest = [...onBranch].sort(newestFirst)[0];
  if (latest !== undefined && latest.status !== "completed") {
    return kind("pending", `latest push run on ${request.branch} is ${latest.status}`);
  }
  return kind("not_success", `push runs on ${request.branch}: ${summaryLine(onBranch)}`);
}

function isCompletedSuccess(run: ApiRun): boolean {
  return run.status === "completed" && run.conclusion === "success";
}

function summaryLine(runs: ApiRun[]): string {
  const counts = new Map<string, number>();
  for (const run of runs) {
    const key = `${run.status}/${run.conclusion ?? "null"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([key, count]) => `${key} ×${count}`).join(", ");
}

function newestFirst(a: ApiRun, b: ApiRun): number {
  return (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || b.run_attempt - a.run_attempt;
}

function toEvidence(run: ApiRun, workflow: WorkflowRef): GateRunEvidence {
  return {
    workflow: workflow.name,
    workflowId: workflow.id,
    runId: run.id,
    runAttempt: run.run_attempt,
    status: run.status,
    conclusion: run.conclusion,
    event: run.event,
    headBranch: run.head_branch,
    headSha: run.head_sha,
    completedAt: run.completed_at,
    url: run.html_url,
    runUrl: run.html_url,
  };
}

function toSummary(run: ApiRun): RunSummary {
  return {
    runId: run.id,
    runAttempt: run.run_attempt,
    status: run.status,
    conclusion: run.conclusion,
    event: run.event,
    headBranch: run.head_branch,
    url: run.html_url,
  };
}

function rateLimitedProblem(response: { status: number; headers: Record<string, string> }): GateApiError {
  const retryAfter = numberOrNull(response.headers["retry-after"]);
  const resetAt = epochToIso(response.headers["x-ratelimit-reset"] ?? null);
  const when = resetAt ?? (retryAfter !== null ? `${retryAfter}s` : "the reset window");
  return new GateApiError({
    code: "gate.rate_limited",
    status: response.status,
    retryAfterSeconds: retryAfter,
    resetAt,
    message: clip(`GitHub rate limit hit (HTTP ${response.status}); retry after ${when}`, 200),
  });
}

function isRateLimited(response: { headers: Record<string, string>; body: string }): boolean {
  return (
    response.headers["x-ratelimit-remaining"] === "0" ||
    /rate limit/i.test(response.body) ||
    response.headers["retry-after"] !== undefined
  );
}

function apiMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed) && typeof parsed.message === "string") return parsed.message;
  } catch {
    return "";
  }
  return "";
}

function epochToIso(value: string | null): string | null {
  if (value === null) return null;
  const epoch = Number(value);
  if (!Number.isFinite(epoch) || epoch <= 0) return null;
  const date = new Date(epoch * 1000);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function expectArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new GateApiError({
      code: "gate.api_error",
      message: `GitHub response is missing ${name}[]; refusing to read an empty list`,
    });
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
