import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-budget-"));
  tempDirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: dir });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: dir });
  const boot = run(["init", "--dir", dir, "--repo", "acme/app", "--owner-handle", "alice", "--shards", "release,process"], dir);
  expect(boot.exitCode).toBe(0);
  commit(dir, "init");
  return dir;
}

function run(args: string[], cwd: string) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, RATCHET_USER: "alice", NO_COLOR: "1", RATCHET_NO_KEYRING: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function commit(repo: string, message = "checkpoint"): void {
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", message], cwd: repo });
}

function add(repo: string, evidence: string, classKey: string, id?: string) {
  return run(
    [
      "ledger", "add",
      "--statement", "Tag only exact green SHAs.",
      "--why", "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
      "--kind", "seen",
      "--class-key", classKey,
      "--severity", "S2",
      "--shard", "release",
      "--evidence", evidence,
      "--observed-at", "2026-12-01T12:00:00Z",
      ...(id === undefined ? [] : ["--id", id]),
    ],
    repo,
  );
}

function setShardBudget(repo: string, lines: number): void {
  const path = join(repo, "ratchet.yaml");
  const text = readFileSync(path, "utf8");
  expect(text).toContain("shard_max_lines:");
  writeFileSync(path, text.replace(/shard_max_lines: \d+/, `shard_max_lines: ${lines}`));
}

function json(repo: string, extra: string[]) {
  const result = run(["ledger", "lint", "--json", ...extra], repo);
  return { result, envelope: JSON.parse(result.stdout.toString()) as { ok: boolean; data: { violations: Array<{ code: string; message: string; what: string }>; budget_only: boolean } } };
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("--budget --strict is red on an over-budget shard and names the split", () => {
  const repo = tempRepo();
  setShardBudget(repo, 1000);
  expect(add(repo, "pr:acme/app#123", "release-exact-sha").exitCode).toBe(0);
  commit(repo, "first");
  expect(add(repo, "pr:acme/app#124", "second-class", "L-release-0001").exitCode).toBe(0);
  commit(repo, "second");
  // The merge is what pushes main over the budget: each PR was fine locally.
  setShardBudget(repo, 30);
  commit(repo, "lower the budget");

  const { result, envelope } = json(repo, ["--budget", "--strict"]);
  expect(result.exitCode).toBe(4);
  expect(envelope.data.budget_only).toBe(true);
  const over = envelope.data.violations.filter((item) => item.code === "shard.over_budget");
  expect(over).toHaveLength(1);
  expect(over[0]?.message).toContain("docs/ledger/shards/release.yaml");
  expect(over[0]?.what).toContain("shards/release-2.yaml");
  expect(over[0]?.what).toContain("shard_max_lines");
});

test("--budget ignores violations that are not about budgets", () => {
  const repo = tempRepo();
  setShardBudget(repo, 1000);
  const shard = join(repo, "docs/ledger/shards/release.yaml");
  writeFileSync(shard, readFileSync(shard, "utf8").replace('updated_at: "', 'updated_at: "not-a-time-'));
  commit(repo, "break the timestamp");

  const full = run(["ledger", "lint"], repo);
  expect(full.exitCode).toBe(4);
  const budget = json(repo, ["--budget", "--strict"]);
  expect(budget.result.exitCode).toBe(0);
  expect(budget.envelope.data.violations).toEqual([]);
});

test("a repository inside its budget passes --budget --strict", () => {
  const repo = tempRepo();
  expect(add(repo, "pr:acme/app#123", "release-exact-sha").exitCode).toBe(0);
  commit(repo, "first");
  const { result } = json(repo, ["--budget", "--strict"]);
  expect(result.exitCode).toBe(0);
});
