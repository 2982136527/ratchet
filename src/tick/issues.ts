import { GITHUB_API_BASE, GITHUB_API_VERSION } from "../gate/github";
import { resolveGitHubToken } from "../github/token";
import type { FetchLike } from "../gate/http";
import type { Entry, Severity } from "../ledger/model";
import type { TickSignal } from "../config";

export const CANDIDATE_LABEL = "ratchet:candidate";
export const SEVERITY_LABELS: Record<Severity, string> = {
  S1: "P0",
  S2: "P1",
  S3: "P2",
};

export interface CandidateIssue {
  number: number;
  state: string;
  title: string;
  body: string;
  labels: string[];
  url: string;
}

export interface IssueTracker {
  list(): Promise<CandidateIssue[]>;
  labels(): Promise<string[]>;
  create(input: { title: string; body: string; labels: string[] }): Promise<{ number: number; url: string }>;
  comment(number: number, body: string): Promise<void>;
  close(number: number): Promise<void>;
  calls(): number;
}

export class TickIssueError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status: number | null;

  constructor(code: string, message: string, retryable = false, status: number | null = null) {
    super(message);
    this.name = "TickIssueError";
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

export interface IssueTrackerOptions {
  repo: string;
  token: string;
  fetchImpl?: FetchLike;
  apiBase?: string;
  maxApiCalls?: number;
}

export function createIssueTracker(repo: string): IssueTracker {
  let resolved: ReturnType<typeof resolveGitHubToken>;
  try {
    resolved = resolveGitHubToken();
  } catch (caught) {
    throw new TickIssueError(
      "tick.issues_token_invalid",
      `the GitHub token cannot be sent in an HTTP header: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }
  if (resolved === null) {
    throw new TickIssueError(
      "tick.issues_token_missing",
      "no GitHub token: set RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN with issues:write",
    );
  }
  return new GitHubIssueTracker({ repo, token: resolved.token });
}

export class GitHubIssueTracker implements IssueTracker {
  private readonly repo: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly base: string;
  private readonly maxCalls: number;
  private used = 0;

  constructor(options: IssueTrackerOptions) {
    this.repo = options.repo;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.base = (options.apiBase ?? GITHUB_API_BASE).replace(/\/+$/, "");
    this.maxCalls = options.maxApiCalls ?? 50;
  }

  calls(): number {
    return this.used;
  }

  private async request(method: string, path: string, body?: unknown): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
    if (this.used >= this.maxCalls) {
      throw new TickIssueError("tick.issues_budget", `issue API budget exhausted (${this.maxCalls})`, false);
    }
    this.used += 1;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
          "x-github-api-version": GITHUB_API_VERSION,
          "user-agent": "ratchet-tick",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (caught) {
      throw new TickIssueError("tick.issues_network", `cannot reach api.github.com while syncing issues: ${caught instanceof Error ? caught.message : String(caught)}`, true);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    const headers = Object.fromEntries(response.headers.entries());
    if (response.status === 401) {
      throw new TickIssueError("tick.issues_auth", "GitHub rejected the token (401) while syncing candidate issues", false, 401);
    }
    if (response.status === 403 || response.status === 429) {
      const retryAfter = headers["retry-after"];
      const wait = retryAfter === undefined ? "" : `; retry after ${retryAfter}s`;
      throw new TickIssueError(
        "tick.issues_forbidden",
        response.status === 429
          ? `GitHub rate limited issue creation (429)${wait}`
          : "GitHub refused issue access (403); the token needs issues:write",
        response.status === 429,
        response.status,
      );
    }
    if (response.status === 404) {
      throw new TickIssueError("tick.issues_not_found", `GitHub returned 404 for ${method} ${path}`, false, 404);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new TickIssueError("tick.issues_api", `GitHub returned HTTP ${response.status} for ${method} ${path}`, response.status >= 500, response.status);
    }
    return { status: response.status, headers, body: parsed };
  }

  private async paginate(path: string, maxPages = 5): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const result = await this.request("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      const data = Array.isArray(result.body) ? result.body : [];
      items.push(...data);
      if (data.length < 100) break;
    }
    return items;
  }

  async list(): Promise<CandidateIssue[]> {
    const raw = await this.paginate(`/repos/${this.repo}/issues?state=all`);
    const issues: CandidateIssue[] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null) continue;
      const value = item as Record<string, unknown>;
      if (value.pull_request !== undefined) continue;
      const number = typeof value.number === "number" ? value.number : Number(value.number);
      if (!Number.isInteger(number)) continue;
      issues.push({
        number,
        state: typeof value.state === "string" ? value.state : "unknown",
        title: typeof value.title === "string" ? value.title : "",
        body: typeof value.body === "string" ? value.body : "",
        labels: Array.isArray(value.labels)
          ? value.labels.flatMap((label) => {
              if (typeof label === "string") return [label];
              if (typeof label === "object" && label !== null && typeof (label as Record<string, unknown>).name === "string") {
                return [(label as Record<string, unknown>).name as string];
              }
              return [];
            })
          : [],
        url: typeof value.html_url === "string" ? value.html_url : "",
      });
    }
    return issues;
  }

  async labels(): Promise<string[]> {
    const raw = await this.paginate(`/repos/${this.repo}/labels`);
    return raw.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const name = (item as Record<string, unknown>).name;
      return typeof name === "string" ? [name] : [];
    });
  }

  async create(input: { title: string; body: string; labels: string[] }): Promise<{ number: number; url: string }> {
    const result = await this.request("POST", `/repos/${this.repo}/issues`, {
      title: input.title,
      body: input.body,
      labels: input.labels,
    });
    const value = result.body as Record<string, unknown> | null;
    const number = typeof value?.number === "number" ? value.number : Number(value?.number);
    if (!Number.isInteger(number)) throw new TickIssueError("tick.issues_api", "GitHub created an issue without a number");
    return { number, url: typeof value?.html_url === "string" ? value.html_url : "" };
  }

  async comment(number: number, body: string): Promise<void> {
    await this.request("POST", `/repos/${this.repo}/issues/${number}/comments`, { body });
  }

  async close(number: number): Promise<void> {
    await this.request("PATCH", `/repos/${this.repo}/issues/${number}`, { state: "closed" });
  }
}

export function candidateMarker(entryId: string): string {
  return `<!-- ratchet:candidate:${entryId} -->`;
}

export function severityLabel(severity: Severity): string {
  return SEVERITY_LABELS[severity];
}

function evidenceLine(item: Entry["evidence"][number]): string {
  const link = item.url === null || item.url === undefined || item.url.length === 0 ? "" : ` (${item.url})`;
  const sha = item.sha === null || item.sha === undefined || item.sha.length === 0 ? "" : ` on \`${item.sha}\``;
  switch (item.type) {
    case "commit":
      return `- commit \`${item.sha ?? "unknown"}\`${link}`;
    case "pr":
      return `- pull request #${item.number ?? "unknown"}${link}`;
    case "issue":
      return `- issue #${item.number ?? "unknown"}${link}`;
    case "check_run":
      return `- check run \`${item.run_id ?? "unknown"}\`${sha}${link}`;
    case "release":
      return `- release \`${item.tag ?? "unknown"}\`${link}`;
    case "file":
      return `- file \`${item.path ?? "unknown"}${item.line === null || item.line === undefined ? "" : `:${item.line}`}\``;
    case "command":
      return `- command \`${item.command ?? "unknown"}\` (exit ${item.exit_code ?? "unknown"})`;
    default:
      return `- ${String((item as { type?: unknown }).type ?? "evidence")}${link}`;
  }
}

export function candidateIssueBody(
  entry: Entry,
  options: { signal?: TickSignal | null; labels: string[]; skippedLabels?: string[] } = { labels: [] },
): string {
  const labels = options.labels.length > 0 ? options.labels.map((label) => `\`${label}\``).join(", ") : "none";
  const skipped = options.skippedLabels !== undefined && options.skippedLabels.length > 0
    ? `\n> Labels not applied because they do not exist in this repository: ${options.skippedLabels.map((label) => `\`${label}\``).join(", ")}.`
    : "";
  return [
    candidateMarker(entry.id),
    "",
    `## Candidate: ${entry.statement}`,
    "",
    "### Evidence",
    "",
    ...(entry.evidence.length === 0 ? ["- no evidence recorded"] : entry.evidence.map((item) => evidenceLine(item))),
    "",
    "### Scanner",
    "",
    `- signal: ${options.signal ?? "unknown (candidate predates --issues)"}`,
    `- class key: \`${entry.class_key}\``,
    `- severity: \`${entry.severity}\``,
    `- labels: ${labels}${skipped}`,
    "",
    "### Why this is worth fixing",
    "",
    entry.why,
    "",
    "---",
    "",
    `This issue is maintained by \`ratchet tick --issues\` for ledger candidate \`${entry.id}\`. It closes automatically when the candidate is promoted or retired. Do not remove the marker: it is the deduplication key.`,
    "",
  ].join("\n");
}

export interface IssueSyncResult {
  created: number;
  closed: number;
  skipped_labels: string[];
  issues: Array<{ entry_id: string; number: number; url: string; action: "created" | "closed" | "kept" }>;
  warnings: string[];
}

export async function syncCandidateIssues(
  tracker: IssueTracker,
  entries: Entry[],
  options: { signals?: Map<string, TickSignal>; tickId: string },
): Promise<IssueSyncResult> {
  const issues = await tracker.list();
  let labelNames: Set<string>;
  const warnings: string[] = [];
  try {
    labelNames = new Set(await tracker.labels());
  } catch (caught) {
    labelNames = new Set();
    warnings.push(`could not read repository labels; creating issues without labels: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  const missingLabels = new Set<string>();
  if (!labelNames.has(CANDIDATE_LABEL)) missingLabels.add(CANDIDATE_LABEL);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const existing = new Map<string, CandidateIssue>();
  const result: IssueSyncResult = { created: 0, closed: 0, skipped_labels: [], issues: [], warnings };
  for (const issue of issues) {
    const marker = /<!-- ratchet:candidate:([^ >]+) -->/.exec(issue.body);
    const entryId = marker?.[1];
    if (entryId === undefined) continue;
    const prior = existing.get(entryId);
    if (prior !== undefined) continue;
    existing.set(entryId, issue);
    const entry = byId.get(entryId);
    if (entry !== undefined && entry.state === "candidate") continue;
    if (issue.state !== "open") continue;
    const outcome = entry === undefined
      ? `No matching ledger entry remains for \`${entryId}\`; closing this candidate issue.`
      : entry.state === "promoted"
        ? `Candidate \`${entryId}\` was promoted${entry.promoted === null ? "" : ` to rule \`${entry.promoted.rule_id}\``} in the ledger; closing this candidate issue.`
        : entry.state === "retired"
          ? `Candidate \`${entryId}\` was retired${entry.retired === null ? "" : ` (${entry.retired.reason})`} in the ledger; closing this candidate issue.`
          : `Candidate \`${entryId}\` is now \`${entry.state}\` in the ledger; closing this candidate issue.`;
    await tracker.comment(issue.number, `${outcome}\n\nLedger state observed by tick \`${options.tickId}\`.`);
    await tracker.close(issue.number);
    result.closed += 1;
    result.issues.push({ entry_id: entryId, number: issue.number, url: issue.url, action: "closed" });
  }

  for (const entry of entries) {
    if (entry.state !== "candidate") continue;
    if (existing.has(entry.id)) continue;
    const signal = options.signals?.get(entry.id);
    const labels: string[] = [];
    if (labelNames.has(CANDIDATE_LABEL)) labels.push(CANDIDATE_LABEL);
    const severity = severityLabel(entry.severity);
    if (labelNames.has(severity)) labels.push(severity);
    const skipped = [...missingLabels, ...(labelNames.has(severity) ? [] : [severity])];
    for (const label of skipped) missingLabels.add(label);
    const body = candidateIssueBody(entry, { signal, labels, skippedLabels: skipped });
    const created = await tracker.create({ title: entry.statement.slice(0, 256), body, labels });
    existing.set(entry.id, {
      number: created.number,
      state: "open",
      title: entry.statement,
      body,
      labels,
      url: created.url,
    });
    result.created += 1;
    result.issues.push({ entry_id: entry.id, number: created.number, url: created.url, action: "created" });
  }
  result.skipped_labels = [...missingLabels].sort();
  return result;
}
