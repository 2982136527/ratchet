import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];

function run(args: string[], cwd: string) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, RATCHET_USER: "alice", NO_COLOR: "1", RATCHET_NO_KEYRING: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function tempRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "ratchet-crew-init-"));
  tempDirs.push(repo);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: repo });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: repo });
  return repo;
}

function commit(repo: string, message = "checkpoint"): void {
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", message], cwd: repo });
}

function initCrew(repo: string) {
  return run(["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", "--crew", "--json"], repo);
}

function doctor(repo: string): { exitCode: number; codes: string[]; checks: Array<{ id: string; status: string }> } {
  const result = run(["doctor", "--offline", "--json"], repo);
  const envelope = JSON.parse(result.stdout.toString()) as {
    errors: Array<{ code: string }>;
    data: { checks: Array<{ id: string; status: string }> };
  };
  return { exitCode: result.exitCode, codes: envelope.errors.map((item) => item.code), checks: envelope.data.checks };
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("init --crew writes the registry, CODEOWNERS, and the post-merge budget workflow", () => {
  const repo = tempRepo();
  const result = initCrew(repo);
  expect(result.exitCode).toBe(0);
  const envelope = JSON.parse(result.stdout.toString()) as { data: { crew: boolean; github: boolean } };
  expect(envelope.data.crew).toBe(true);
  expect(envelope.data.github).toBe(true);

  const agents = readFileSync(join(repo, "docs/ledger/agents.yaml"), "utf8");
  expect(agents).toContain("key: capy-ai");
  expect(agents).toContain('owner: "alice"');
  expect(agents).toContain("github_handles:");
  expect(agents).toContain('- "capy-ai"');
  expect(agents).toContain('- "docs/ledger/**"');

  const codeowners = readFileSync(join(repo, ".github/CODEOWNERS"), "utf8");
  expect(codeowners).toContain("docs/ledger/shards/release.yaml @alice");
  expect(codeowners).toContain("docs/ledger/shards/verification.yaml @alice");
  expect(codeowners).toContain("docs/ledger/shards/process.yaml @alice");

  const budget = readFileSync(join(repo, ".github/workflows/ratchet-budget.yml"), "utf8");
  expect(budget).toMatch(/RATCHET_REF: [0-9a-f]{40}/);
  expect(budget).toContain("ledger lint --budget --strict");
  const adopt = readFileSync(join(import.meta.dir, "..", "docs/adopt/workflows/ratchet-gate.yml"), "utf8");
  const adoptPin = /RATCHET_REF: ([0-9a-f]{40})/.exec(adopt)?.[1];
  expect(adoptPin).toBeDefined();
  expect(budget).toContain(`RATCHET_REF: ${adoptPin}`);
  expect(budget).toContain("github.event.repository.default_branch");
});

test("a second init --crew is idempotent", () => {
  const repo = tempRepo();
  expect(initCrew(repo).exitCode).toBe(0);
  commit(repo, "crew init");
  const before = readFileSync(join(repo, "docs/ledger/agents.yaml"), "utf8");
  const second = initCrew(repo);
  expect(second.exitCode).toBe(0);
  const envelope = JSON.parse(second.stdout.toString()) as { data: { counts: { create: number; conflict: number; overwrite: number } } };
  expect(envelope.data.counts.create).toBe(0);
  expect(envelope.data.counts.conflict).toBe(0);
  expect(envelope.data.counts.overwrite).toBe(0);
  expect(readFileSync(join(repo, "docs/ledger/agents.yaml"), "utf8")).toBe(before);
});

test("init --crew appends shard lines to an existing CODEOWNERS and leaves other rules alone", () => {
  const repo = tempRepo();
  Bun.spawnSync({ cmd: ["mkdir", "-p", join(repo, ".github")], cwd: repo });
  writeFileSync(join(repo, ".github/CODEOWNERS"), "src/** @alice\n");
  expect(initCrew(repo).exitCode).toBe(0);
  const codeowners = readFileSync(join(repo, ".github/CODEOWNERS"), "utf8");
  expect(codeowners).toContain("src/** @alice");
  expect(codeowners).toContain("docs/ledger/shards/release.yaml @alice");
});

test("doctor reports a CODEOWNERS that disagrees with the index owners", () => {
  const repo = tempRepo();
  expect(initCrew(repo).exitCode).toBe(0);
  const path = join(repo, ".github/CODEOWNERS");
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("@alice", "@bob"));
  commit(repo, "wrong owners");
  const result = doctor(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("doctor.crew_codeowners_mismatch");
});

test("doctor reports a missing crew budget workflow", () => {
  const repo = tempRepo();
  expect(initCrew(repo).exitCode).toBe(0);
  commit(repo, "crew init");
  const path = join(repo, ".github/workflows/ratchet-budget.yml");
  expect(existsSync(path)).toBe(true);
  unlinkSync(path);
  const result = doctor(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("doctor.crew_budget_missing");
});

test("doctor passes the crew checks after init --crew", () => {
  const repo = tempRepo();
  expect(initCrew(repo).exitCode).toBe(0);
  commit(repo, "crew init");
  const result = doctor(repo);
  expect(result.exitCode).toBe(0);
  expect(result.checks.filter((item) => item.id.startsWith("crew.")).map((item) => item.status)).toEqual(["ok", "ok", "ok"]);
});
