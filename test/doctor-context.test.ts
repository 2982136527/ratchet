import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src/cli/commands/doctor";
import type { GlobalOptions } from "../src/cli/types";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const dirs: string[] = [];
const realFetch = globalThis.fetch;
const realCwd = process.cwd();

const global: GlobalOptions = { json: true, quiet: false, config: null, repo: null };

afterEach(() => {
  globalThis.fetch = realFetch;
  process.chdir(realCwd);
  delete process.env.GH_TOKEN;
  delete process.env.RATCHET_NO_KEYRING;
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-doctor-context-"));
  dirs.push(dir);
  const git = (args: string[]) => Bun.spawnSync({ cmd: ["git", ...args], cwd: dir });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "tester"]);
  const init = Bun.spawnSync({
    cmd: [process.execPath, cli, "init", "--github", "--repo", "acme/app", "--owner-handle", "alice"],
    cwd: dir,
    env: { ...process.env, RATCHET_NO_KEYRING: "1" },
  });
  if (init.exitCode !== 0) throw new Error(init.stderr.toString());
  git(["add", "-A"]);
  const commit = git(["commit", "-q", "-m", "init"]);
  if (commit.exitCode !== 0) throw new Error(commit.stderr.toString());
  return dir;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function mockGitHub(required: string[], observed: string[], writers = 2, scopes?: string): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/collaborators")) {
      return json(
        Array.from({ length: writers }, (_, index) => ({
          login: index === 0 ? "alice" : `writer${index}`,
          permissions: { admin: index === 0, maintain: false, push: true, triage: false, pull: true },
        })),
      );
    }
    if (url.includes("/rules/branches/")) {
      return json([
        {
          type: "required_status_checks",
          parameters: { required_status_checks: required.map((context) => ({ context })) },
        },
      ]);
    }
    if (url.includes("/commits/main/check-runs")) return json({ check_runs: observed.map((name) => ({ name })) });
    if (url.includes("/commits/main/status")) return json({ statuses: [] });
    if (url.includes("/pulls?")) return json([{ head: { sha: "pr-head" } }]);
    if (url.includes("/commits/pr-head/check-runs")) return json({ check_runs: observed.map((name) => ({ name })) });
    if (url.includes("/commits/pr-head/status")) return json({ statuses: [] });
    if (url.includes("/actions/runs")) return json({ workflow_runs: [] });
    if (url.includes("/repos/acme/app")) return json({ full_name: "acme/app" }, 200, scopes === undefined ? {} : { "x-oauth-scopes": scopes });
    return json({}, 404);
  }) as typeof fetch;
}

async function doctor(repo: string) {
  process.chdir(repo);
  process.env.GH_TOKEN = "test-token";
  return runDoctor({ kind: "doctor", offline: false, strict: false }, global);
}

test("doctor errors when a required context never appears in recent check runs", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci-old"], ["ci", "ratchet-reviewed-head"]);
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "branch.required_checks");
  expect(check?.status).toBe("error");
  expect(check?.detail).toContain("ci-old");
  expect(check?.detail).toContain("ci, ratchet-reviewed-head");
  expect(result.exitCode).toBe(4);
});

test("doctor stays ok when every required context was reported", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"]);
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "branch.required_checks");
  expect(check?.status).toBe("ok");
  expect(check?.detail).toContain("ratchet-reviewed-head, ci");
  expect(result.exitCode).toBe(0);
});

test("doctor warns when only one collaborator has write access", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"], 1);
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "review.writers");
  expect(check?.status).toBe("warn");
  expect(check?.detail).toContain("1 collaborator with write access");
  expect((result.human ?? []).join("\n")).toContain("review.writers");
  expect(result.exitCode).toBe(0);
});

test("doctor is ok when two collaborators can write", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"], 2);
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "review.writers");
  expect(check?.status).toBe("ok");
  expect(check?.detail).toContain("2 collaborators with write access");
});

test("doctor reports issues:write from classic token scopes", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"], 2, "repo");
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "token.issues");
  expect(check?.status).toBe("ok");
  expect(check?.detail).toContain("issues:write implied");
});

test("doctor warns when a classic token lacks repo scope", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"], 2, "read:org");
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "token.issues");
  expect(check?.status).toBe("warn");
  expect(check?.detail).toContain("do not include repo/public_repo");
});

test("doctor warns that a fine-grained token cannot prove issues:write from headers", async () => {
  const repo = fixture();
  mockGitHub(["ratchet-reviewed-head", "ci"], ["ci", "ratchet-reviewed-head"], 2);
  const result = await doctor(repo);
  const checks = result.data.checks as Array<{ id: string; status: string; detail: string }>;
  const check = checks.find((entry) => entry.id === "token.issues");
  expect(check?.status).toBe("warn");
  expect(check?.detail).toContain("fine-grained token");
});

test("missingRequiredContexts keeps order and ignores reported names", async () => {
  const { missingRequiredContexts } = await import("../src/cli/commands/doctor");
  expect(missingRequiredContexts(["a", "b", "c"], ["b", "d"])).toEqual(["a", "c"]);
  expect(missingRequiredContexts(["a"], new Set(["a"]))).toEqual([]);
});
