import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "../runtime";
import type { CheckInfo, PullSnapshot } from "./policy";

export interface ReviewClient {
  pull(repo: string, pr: number): Promise<PullSnapshot>;
  checks(repo: string, pr: number): Promise<CheckInfo[]>;
  updateBody(repo: string, pr: number, body: string): Promise<void>;
  merge(repo: string, pr: number, head: string): Promise<string>;
}

export class ReviewClientError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function gh(args: string[]): { code: number; stdout: string; stderr: string } {
  let result;
  try {
    result = spawnSync(["gh", ...args], { timeout: 120_000 });
  } catch (caught) {
    const code = (caught as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new ReviewClientError("the GitHub CLI (`gh`) is not installed; install it and run `gh auth login` (or set GH_TOKEN)");
    throw new ReviewClientError(`could not run gh: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function parseJson<T>(text: string, action: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ReviewClientError(`${action} returned unreadable JSON: ${text.slice(0, 300)}`);
  }
}

function assertOk(result: { code: number; stdout: string; stderr: string }, action: string): void {
  if (result.code === 0) return;
  const detail = (result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`).slice(0, 800);
  throw new ReviewClientError(`${action} failed: ${detail}`);
}

export type GhRunner = (args: string[]) => { code: number; stdout: string; stderr: string };

export function createReviewClient(run: GhRunner = gh): ReviewClient {
  return {
  async pull(repo, pr) {
    const result = run(["pr", "view", String(pr), "--repo", repo, "--json", "number,headRefOid,baseRefName,body,state"]);
    assertOk(result, `gh pr view ${pr}`);
    const parsed = parseJson<Record<string, unknown>>(result.stdout, `gh pr view ${pr}`);
    return {
      number: Number(parsed.number),
      head: String(parsed.headRefOid ?? ""),
      base: String(parsed.baseRefName ?? ""),
      state: String(parsed.state ?? ""),
      body: String(parsed.body ?? ""),
    };
  },
  async checks(repo, pr) {
    // `gh pr checks` copies status into its bucket, so a completed check whose
    // status is still IN_PROGRESS is indistinguishable from a pending one.
    // Read check-runs directly: conclusion is the verdict, status is only a
    // progress field.
    const headResult = run(["pr", "view", String(pr), "--repo", repo, "--json", "headRefOid"]);
    assertOk(headResult, `gh pr view ${pr}`);
    const head = String(parseJson<Record<string, unknown>>(headResult.stdout, `gh pr view ${pr}`).headRefOid ?? "");
    if (!/^[0-9a-f]{40}$/.test(head)) throw new ReviewClientError(`gh pr view ${pr} returned no full head SHA`);
    const result = run(["api", `repos/${repo}/commits/${head}/check-runs?per_page=100&filter=latest`]);
    assertOk(result, `check-runs for ${head}`);
    const parsed = parseJson<{ check_runs?: unknown }>(result.stdout, `check-runs for ${head}`);
    if (!Array.isArray(parsed.check_runs)) throw new ReviewClientError(`check-runs for ${head} returned no check_runs array`);
    const latest = new Map<string, { id: number; started: number; check: CheckInfo }>();
    for (const raw of parsed.check_runs) {
      if (typeof raw !== "object" || raw === null) continue;
      const check = raw as Record<string, unknown>;
      const name = String(check.name ?? "").trim();
      if (name.length === 0) continue;
      const id = Number(check.id ?? 0);
      const started = Date.parse(String(check.started_at ?? ""));
      const candidate: CheckInfo = {
        name,
        status: String(check.status ?? ""),
        conclusion: check.conclusion === null || check.conclusion === undefined ? "" : String(check.conclusion),
      };
      const previous = latest.get(name);
      if (previous === undefined || id > previous.id || (id === previous.id && Number.isFinite(started) && started > previous.started)) {
        latest.set(name, { id: Number.isFinite(id) ? id : 0, started: Number.isFinite(started) ? started : 0, check: candidate });
      }
    }
    return [...latest.values()].map((entry) => entry.check);
  },
  async updateBody(repo, pr, body) {
    const dir = mkdtempSync(join(tmpdir(), "ratchet-review-"));
    try {
      const path = join(dir, "body.md");
      writeFileSync(path, body);
      const result = run(["pr", "edit", String(pr), "--repo", repo, "--body-file", path]);
      assertOk(result, `gh pr edit ${pr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  async merge(repo, pr, head) {
    const result = run(["pr", "merge", String(pr), "--repo", repo, "--squash", "--match-head-commit", head]);
    assertOk(result, `gh pr merge ${pr}`);
    return result.stdout.trim();
  },
  };
}

export const defaultReviewClient: ReviewClient = createReviewClient();
