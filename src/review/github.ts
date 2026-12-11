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

export const defaultReviewClient: ReviewClient = {
  async pull(repo, pr) {
    const result = gh(["pr", "view", String(pr), "--repo", repo, "--json", "number,headRefOid,baseRefName,body,state"]);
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
    const result = gh(["pr", "checks", String(pr), "--repo", repo, "--json", "name,state,bucket"]);
    if (result.stdout.trim().length === 0) {
      if (result.code !== 0) assertOk(result, `gh pr checks ${pr}`);
      return [];
    }
    const parsed = parseJson<Array<{ name?: unknown; state?: unknown; bucket?: unknown }>>(result.stdout, `gh pr checks ${pr}`);
    return parsed.map((check) => {
      const bucket = String(check.bucket ?? "").toLowerCase();
      return {
        name: String(check.name ?? "unknown"),
        status: bucket === "pending" ? "pending" : "completed",
        conclusion: bucket,
      };
    });
  },
  async updateBody(repo, pr, body) {
    const dir = mkdtempSync(join(tmpdir(), "ratchet-review-"));
    try {
      const path = join(dir, "body.md");
      writeFileSync(path, body);
      const result = gh(["pr", "edit", String(pr), "--repo", repo, "--body-file", path]);
      assertOk(result, `gh pr edit ${pr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  async merge(repo, pr, head) {
    const result = gh(["pr", "merge", String(pr), "--repo", repo, "--squash", "--match-head-commit", head]);
    assertOk(result, `gh pr merge ${pr}`);
    return result.stdout.trim();
  },
};
