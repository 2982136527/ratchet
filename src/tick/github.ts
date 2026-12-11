import { GITHUB_API_BASE, GITHUB_API_VERSION, resolveGitHubToken } from "../gate/github";
import { createFetchTransport, type HttpResponse, type HttpTransport } from "../gate/http";
import type {
  CheckEvent,
  CommitEvent,
  CompareEvent,
  IssueEvent,
  PullEvent,
  ReleaseEvent,
  RunEvent,
} from "./model";

export class TickApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status: number | null;
  constructor(code: string, message: string, retryable = true, status: number | null = null) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

export interface TickReader {
  commits(since: string, until: string): Promise<CommitEvent[]>;
  pulls(since: string): Promise<PullEvent[]>;
  issues(since: string): Promise<IssueEvent[]>;
  releases(since: string): Promise<ReleaseEvent[]>;
  runs(since: string): Promise<RunEvent[]>;
  checks(sha: string, branch: string): Promise<CheckEvent[]>;
  compare(base: string, head: string): Promise<CompareEvent>;
  pullFiles(number: number): Promise<string[]>;
  runsForSha(sha: string): Promise<RunEvent[]>;
  calls(): number;
}

export interface GitHubReaderOptions {
  repo: string;
  token: string;
  maxApiCalls: number;
  transport?: HttpTransport;
  apiBase?: string;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export class GitHubTickReader implements TickReader {
  private readonly repo: string;
  private readonly token: string;
  private readonly maxCalls: number;
  private readonly transport: HttpTransport;
  private readonly base: string;
  private used = 0;
  private readonly tagCache = new Map<string, string>();
  private readonly jobsCache = new Map<string, { failedJob: string | null; failedStep: string | null }>();

  constructor(options: GitHubReaderOptions) {
    this.repo = options.repo;
    this.token = options.token;
    this.maxCalls = options.maxApiCalls;
    this.transport = options.transport ?? createFetchTransport();
    this.base = (options.apiBase ?? GITHUB_API_BASE).replace(/\/+$/, "");
  }

  calls(): number {
    return this.used;
  }

  private async request(path: string, params: Record<string, string> = {}, allow404 = false): Promise<unknown> {
    if (this.used >= this.maxCalls) {
      throw new TickApiError(
        "tick.budget_api",
        `API call budget exhausted (${this.maxCalls}); the window is too wide or the repo too busy`,
        false,
      );
    }
    this.used += 1;
    const url = new URL(`${this.base}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let response: HttpResponse;
    try {
      response = await this.transport.request({
        url: url.toString(),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "x-github-api-version": GITHUB_API_VERSION,
          "user-agent": "ratchet-tick",
        },
      });
    } catch (caught) {
      throw new TickApiError("tick.api_error", caught instanceof Error ? caught.message : String(caught), true);
    }
    if (response.status === 404 && allow404) return null;
    if (response.status === 401) {
      throw new TickApiError("tick.api_error", `GitHub rejected the token (401) for ${path}`, false, 401);
    }
    if (response.status === 403 || response.status === 429) {
      const remaining = response.headers["x-ratelimit-remaining"];
      throw new TickApiError(
        "tick.api_error",
        `GitHub rate limit or permission failure (${response.status}, remaining ${remaining ?? "?"}) for ${path}`,
        true,
        response.status,
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new TickApiError("tick.api_error", `GitHub returned ${response.status} for ${path}`, response.status >= 500, response.status);
    }
    try {
      return JSON.parse(response.body) as unknown;
    } catch (caught) {
      throw new TickApiError("tick.api_error", `GitHub returned invalid JSON for ${path}: ${caught instanceof Error ? caught.message : String(caught)}`, true);
    }
  }

  private async paginate(path: string, params: Record<string, string> = {}, maxPages = 5): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.request(path, { ...params, per_page: "100", page: String(page) });
      const holder = record(data);
      const list = Array.isArray(data)
        ? data
        : array(holder.items ?? holder.workflow_runs ?? holder.check_runs ?? holder.files ?? holder.commits ?? holder.jobs);
      items.push(...list);
      if (list.length < 100) break;
    }
    return items;
  }

  private async tagSha(tag: string): Promise<string> {
    const cached = this.tagCache.get(tag);
    if (cached !== undefined) return cached;
    const commit = record(await this.request(`/repos/${this.repo}/commits/${encodeURIComponent(tag)}`));
    const sha = text(commit.sha);
    if (!/^[0-9a-f]{40}$/i.test(sha)) {
      throw new TickApiError("tick.api_error", `cannot resolve tag ${tag} to a commit sha`, false);
    }
    this.tagCache.set(tag, sha);
    return sha;
  }

  async commits(since: string, until: string): Promise<CommitEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/commits`, { since, until });
    return items.map((raw) => {
      const item = record(raw);
      const commit = record(item.commit);
      const author = record(commit.author);
      return {
        sha: text(item.sha),
        at: text(author.date),
        message: text(commit.message),
        author: text(record(item.author).login),
      };
    });
  }

  async pulls(since: string): Promise<PullEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/pulls`, {
      state: "closed",
      sort: "updated",
      direction: "desc",
    });
    const pulls: PullEvent[] = [];
    for (const raw of items) {
      const item = record(raw);
      const mergedAt = text(item.merged_at);
      if (mergedAt.length === 0) continue;
      if (Date.parse(mergedAt) < Date.parse(since)) continue;
      const user = record(item.user);
      const base = record(item.base);
      pulls.push({
        number: typeof item.number === "number" ? item.number : Number(item.number),
        title: text(item.title),
        body: text(item.body),
        mergedAt,
        mergeCommitSha: text(item.merge_commit_sha) || null,
        headSha: text(record(item.head).sha),
        headRef: text(record(item.head).ref),
        baseRef: text(base.ref),
        author: text(user.login),
        labels: array(item.labels).map((label) => text(record(label).name)),
        url: text(item.html_url),
      });
    }
    return pulls;
  }

  async issues(since: string): Promise<IssueEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/issues`, { state: "all", since });
    const issues: IssueEvent[] = [];
    for (const raw of items) {
      const item = record(raw);
      if (item.pull_request !== undefined) continue;
      issues.push({
        number: typeof item.number === "number" ? item.number : Number(item.number),
        title: text(item.title),
        body: text(item.body),
        state: text(item.state),
        updatedAt: text(item.updated_at),
        labels: array(item.labels).map((label) => text(record(label).name)),
        url: text(item.html_url),
      });
    }
    return issues;
  }

  async releases(since: string): Promise<ReleaseEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/releases`);
    const releases: ReleaseEvent[] = [];
    for (const raw of items) {
      const item = record(raw);
      const at = text(item.created_at);
      if (at.length === 0 || Date.parse(at) < Date.parse(since)) continue;
      const tag = text(item.tag_name);
      releases.push({
        id: String(item.id ?? tag),
        tag,
        at,
        sha: await this.tagSha(tag),
        draft: item.draft === true,
        prerelease: item.prerelease === true,
        body: text(item.body),
        url: text(item.html_url),
      });
    }
    return releases;
  }

  async runs(since: string): Promise<RunEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/actions/runs`, { created: `>=${since}` }, 10);
    const runs: RunEvent[] = [];
    for (const raw of items) {
      const item = record(raw);
      const conclusion = text(item.conclusion);
      const id = String(item.id ?? "");
      let failedJob: string | null = null;
      let failedStep: string | null = null;
      if (["failure", "timed_out", "cancelled"].includes(conclusion)) {
        const cached = this.jobsCache.get(id);
        if (cached !== undefined) {
          failedJob = cached.failedJob;
          failedStep = cached.failedStep;
        } else if (this.used < this.maxCalls) {
          const jobs = await this.paginate(`/repos/${this.repo}/actions/runs/${id}/jobs`, {}, 1);
          const failed = jobs.map(record).find((job) => job.conclusion === "failure");
          if (failed) {
            failedJob = text(failed.name) || null;
            const step = array(failed.steps)
              .map(record)
              .find((item) => item.conclusion === "failure");
            failedStep = step ? text(step.name) || null : null;
          }
          this.jobsCache.set(id, { failedJob, failedStep });
        }
      }
      runs.push({
        id,
        name: text(item.name),
        event: text(item.event),
        branch: text(item.head_branch),
        sha: text(item.head_sha),
        status: text(item.status),
        conclusion,
        at: text(item.created_at),
        url: text(item.html_url),
        failedJob,
        failedStep,
      });
    }
    return runs;
  }

  async runsForSha(sha: string): Promise<RunEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/actions/runs`, { head_sha: sha }, 2);
    return items.map((raw) => {
      const item = record(raw);
      return {
        id: String(item.id ?? ""),
        name: text(item.name),
        event: text(item.event),
        branch: text(item.head_branch),
        sha: text(item.head_sha),
        status: text(item.status),
        conclusion: text(item.conclusion),
        at: text(item.created_at),
        url: text(item.html_url),
        failedJob: null,
        failedStep: null,
      };
    });
  }

  async checks(sha: string, branch: string): Promise<CheckEvent[]> {
    const items = await this.paginate(`/repos/${this.repo}/commits/${sha}/check-runs`, {}, 1);
    return items.map((raw) => {
      const item = record(raw);
      const output = record(item.output);
      return {
        id: String(item.id ?? ""),
        name: text(item.name),
        conclusion: text(item.conclusion),
        at: text(item.completed_at) || text(item.started_at),
        sha,
        branch,
        title: text(output.title) || null,
        summary: text(output.summary) || null,
        url: text(item.html_url),
      };
    });
  }

  async compare(base: string, head: string): Promise<CompareEvent> {
    const raw = await this.request(`/repos/${this.repo}/compare/${base}...${head}`, {}, true);
    if (raw === null) return { baseSha: base, headSha: head, files: [], commits: [] };
    const data = record(raw);
    return {
      baseSha: text(data.base_commit ? record(data.base_commit).sha : base),
      headSha: text(record(array(data.commits).at(-1)).sha) || head,
      files: array(data.files).map((file) => text(record(file).filename)),
      commits: array(data.commits).map((raw) => {
        const item = record(raw);
        const commit = record(item.commit);
        return {
          sha: text(item.sha),
          at: text(record(commit.author).date),
          message: text(commit.message),
          author: text(record(item.author).login),
        };
      }),
    };
  }

  async pullFiles(number: number): Promise<string[]> {
    const items = await this.paginate(`/repos/${this.repo}/pulls/${number}/files`, {}, 3);
    return items.map((file) => text(record(file).filename)).filter((file) => file.length > 0);
  }
}

export function createTickReader(repo: string, maxApiCalls: number, options: { transport?: HttpTransport; apiBase?: string } = {}): TickReader {
  const token = resolveGitHubToken();
  if (token === null) {
    throw new TickApiError(
      "tick.api_error",
      "no GitHub token: set RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN, or log in with `gh auth token` (contents/actions/issues read; RATCHET_NO_KEYRING=1 disables the fallback)",
      false,
    );
  }
  return new GitHubTickReader({ repo, token: token.token, maxApiCalls, transport: options.transport, apiBase: options.apiBase });
}
