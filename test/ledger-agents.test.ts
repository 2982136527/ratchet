import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, RATCHET_USER: "alice", NO_COLOR: "1", RATCHET_NO_KEYRING: "1", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function commit(repo: string, message = "checkpoint"): void {
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", message], cwd: repo });
}

function initCrew(): string {
  const repo = mkdtempSync(join(tmpdir(), "ratchet-agents-"));
  tempDirs.push(repo);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: repo });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: repo });
  const boot = run(["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", "--crew"], repo);
  expect(boot.exitCode).toBe(0);
  const configPath = join(repo, "ratchet.yaml");
  const config = readFileSync(configPath, "utf8");
  expect(config).toContain("agent_handles: []");
  writeFileSync(configPath, config.replace("agent_handles: []", 'agent_handles: ["capy-ai"]'));
  commit(repo, "init crew");
  return repo;
}

function add(repo: string, classKey: string, author: string | null = "capy-ai") {
  return run(
    [
      "ledger", "add",
      "--statement", "Agents must name themselves.",
      "--why", "An unregistered writer made 3 ledger edits nobody could attribute; rollback took 20 minutes.",
      "--kind", "seen",
      "--class-key", classKey,
      "--severity", "S2",
      "--shard", "release",
      "--evidence", "pr:acme/app#123",
      "--observed-at", "2026-12-01T12:00:00Z",
      "--by", "alice",
      ...(author === null ? [] : ["--author-agent", author]),
    ],
    repo,
  );
}

function lint(repo: string): { exitCode: number; codes: string[] } {
  const result = run(["ledger", "lint", "--json"], repo);
  const envelope = JSON.parse(result.stdout.toString()) as { data: { violations: Array<{ code: string }> } };
  return { exitCode: result.exitCode, codes: envelope.data.violations.map((item) => item.code) };
}

function shardPath(repo: string): string {
  return join(repo, "docs/ledger/shards/release.yaml");
}

function promoteByHand(repo: string, basis: "agent" | "second-party"): void {
  const path = shardPath(repo);
  const text = readFileSync(path, "utf8");
  const block =
    basis === "agent"
      ? `    promoted:
      rule_id: R-release-0001
      at: "2026-12-01T12:00:00Z"
      by: alice
      review_basis: agent
      reviewed_by: null
      verified_by: "capy-ai: offline — checked acme/app#123"
      pr: acme/app#123
`
      : `    promoted:
      rule_id: R-release-0001
      at: "2026-12-01T12:00:00Z"
      by: alice
      review_basis: second-party
      reviewed_by: capy-ai
      verified_by: null
      pr: acme/app#123
`;
  const replaced = text.replace("    state: candidate\n", `    state: promoted\n${block}`);
  expect(replaced).not.toBe(text);
  writeFileSync(path, replaced);
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("a registered author_agent passes lint", () => {
  const repo = initCrew();
  expect(add(repo, "agent-attribution").exitCode).toBe(0);
  commit(repo, "registered entry");
  const result = lint(repo);
  expect(result.exitCode).toBe(0);
  expect(result.codes).toEqual([]);
});

test("an unregistered author_agent is rejected at add time and by lint", () => {
  const repo = initCrew();
  const added = add(repo, "agent-ghost", "ghost");
  expect(added.exitCode).toBe(4);
  expect(added.stderr.toString()).toContain("agent.unregistered");

  expect(add(repo, "agent-attribution").exitCode).toBe(0);
  commit(repo, "registered entry");
  writeFileSync(join(repo, "docs/ledger/agents.yaml"), "agents: []\n");
  const result = lint(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("agent.unregistered");
});

test("lint catches an agent that signed verified_by for its own entry", () => {
  const repo = initCrew();
  expect(add(repo, "agent-self-review").exitCode).toBe(0);
  promoteByHand(repo, "agent");
  const result = lint(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("agent.self_review");
});

test("lint catches author_agent and reviewed_by naming the same agent", () => {
  const repo = initCrew();
  expect(add(repo, "agent-dual-role").exitCode).toBe(0);
  promoteByHand(repo, "second-party");
  const result = lint(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("agent.dual_role");
});

test("ledger verify skips an empty ledger and fails closed without a token once an entry is promoted", () => {
  const repo = initCrew();
  const empty = run(["ledger", "verify"], repo);
  expect(empty.exitCode).toBe(0);
  expect(empty.stdout.toString()).toContain("no promoted entries to verify");

  expect(add(repo, "agent-verify").exitCode).toBe(0);
  promoteByHand(repo, "agent");
  const verify = run(["ledger", "verify"], repo, { RATCHET_GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_TOKEN: "" });
  expect(verify.exitCode).toBe(5);
  expect(verify.stderr.toString()).toContain("verify.token_missing");
});

test("lint rejects a malformed attested_at_commit", () => {
  const repo = initCrew();
  expect(add(repo, "agent-attestation").exitCode).toBe(0);
  const path = shardPath(repo);
  const text = readFileSync(path, "utf8");
  expect(text).toContain("    created_by: alice\n");
  writeFileSync(path, text.replace("    created_by: alice\n", '    created_by: alice\n    attested_at_commit: "deadbeef"\n'));
  const result = lint(repo);
  expect(result.exitCode).toBe(4);
  expect(result.codes).toContain("attestation.invalid");
});
