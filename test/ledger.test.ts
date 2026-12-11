import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFailureContract } from "../src/ledger/messages";
import { verifyPromotionReview, type GitHubTransport } from "../src/ledger/github";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-ledger-test-"));
  tempDirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: dir });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: dir });
  return dir;
}

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, RATCHET_USER: "alice", NO_COLOR: "1", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function commit(repo: string, message = "checkpoint"): void {
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", message], cwd: repo });
}

function initRepo(): string {
  const repo = tempRepo();
  const init = run(
    ["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", "--shards", "release,process"],
    repo,
  );
  expect(init.exitCode).toBe(0);
  const indexPath = join(repo, "docs/ledger/index.yaml");
  writeFileSync(indexPath, readFileSync(indexPath, "utf8").replaceAll('handle: "alice"', 'handle: "alice"\n    backup: bob'));
    writeFileSync(
      join(repo, "docs/ledger/agents.yaml"),
      `agents:
  - key: capy-ai
    kind: agent
    owner: "alice"
    github_handles: ["capy-ai"]
    scopes: ["docs/ledger/**"]
    added_at: "2026-12-11T00:00:00Z"
`,
    );
  commit(repo, "init");
  return repo;
}

function read(repo: string, path: string): string {
  return readFileSync(join(repo, path), "utf8");
}

function write(repo: string, path: string, text: string): void {
  writeFileSync(join(repo, path), text, "utf8");
}

function template(overrides: {
  statement?: string;
  why?: string;
  classKey?: string;
  severity?: string;
  dates?: string[];
  evidence?: string;
} = {}): string {
  const dates = overrides.dates ?? [daysAgo(40), daysAgo(20), daysAgo(2)];
  const evidence =
    overrides.evidence ??
    dates
      .map((date, index) => `  - {type: pr, repo: acme/app, number: ${100 + index}, observed_at: "${date}T12:00:00Z"}`)
      .join("\n");
  return `statement: ${overrides.statement ?? "Tag only exact green SHAs."}
why: ${overrides.why ?? "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes."}
kind: seen
class_key: ${overrides.classKey ?? "release-exact-sha"}
severity: ${overrides.severity ?? "S2"}
evidence:
${evidence}
`;
}

const addCounters = new Map<string, number>();

function nextTestId(repo: string, shard: string): string {
  const prefix = shard.split("/")[0] ?? shard;
  const key = `${repo}:${prefix}`;
  const next = (addCounters.get(key) ?? 0) + 1;
  addCounters.set(key, next);
  return `L-${prefix}-${String(next).padStart(4, "0")}`;
}

function shardOf(extra: string[]): string {
  const index = extra.indexOf("--shard");
  return index >= 0 && extra[index + 1] !== undefined ? (extra[index + 1] as string) : "release";
}

function addFrom(repo: string, body: string, extra: string[] = []): ReturnType<typeof run> {
  write(repo, "entry.yaml", body);
  const withShard = extra.includes("--shard") ? extra : [...extra, "--shard", "release"];
  const withId = withShard.includes("--id") ? withShard : [...withShard, "--id", nextTestId(repo, shardOf(withShard))];
  return run(["ledger", "add", "--from", "entry.yaml", ...withId], repo);
}

function flagAdd(repo: string, evidence: string | null, extra: string[] = []): ReturnType<typeof run> {
  const args = [
    "ledger",
    "add",
    "--statement",
    "Tag only exact green SHAs.",
    "--why",
    "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
    "--kind",
    "seen",
    "--class-key",
    "release-exact-sha",
    "--severity",
    "S2",
    "--shard",
    "release",
  ];
  if (evidence !== null) args.push("--evidence", evidence, "--observed-at", `${daysAgo(5)}T12:00:00Z`);
  const withId = extra.includes("--id") ? extra : [...extra, "--id", nextTestId(repo, shardOf([...args, ...extra]))];
  return run([...args, ...withId], repo);
}

function promote(repo: string, id: string, extra: string[] = []): ReturnType<typeof run> {
  return run(
    ["ledger", "promote", id, "--reviewed-by", "capy-ai", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve exact SHAs?", "--manual-where", "src/ledger/**", "--pr", "acme/app#123", ...extra],
    repo,
  );
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("lint passes the skeleton, is read-only, and returns 0 twice", () => {
  const repo = initRepo();
  const first = run(["ledger", "lint"], repo);
  expect(first.exitCode).toBe(0);
  expect(first.stdout.toString()).toContain("0 errors · 0 warnings · exit 0");
  const status = Bun.spawnSync({ cmd: ["git", "status", "--porcelain"], cwd: repo, stdout: "pipe" });
  expect(status.stdout.toString().trim()).toBe("");
  const second = run(["--json", "ledger", "lint"], repo);
  expect(second.exitCode).toBe(0);
  const envelope = JSON.parse(second.stdout.toString()) as { ok: boolean; data: { entries: number; session: { bytes: number } } };
  expect(envelope.ok).toBe(true);
  expect(envelope.data.entries).toBe(0);
  expect(envelope.data.session.bytes).toBeGreaterThan(0);
});

test("lint fails the shard budget with exit 4 and a pasteable four-part message", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  write(repo, "ratchet.yaml", read(repo, "ratchet.yaml").replace("shard_max_lines: 150", "shard_max_lines: 10"));
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  const stderr = result.stderr.toString();
  const start = stderr.indexOf("[ratchet:shard.over_budget]");
  expect(start).toBeGreaterThan(-1);
  expect(checkFailureContract(stderr.slice(start))).toEqual([]);
  expect(result.stdout.toString()).toContain("shard.over_budget");
});

test("lint rejects seen dates on an open_since entry", () => {
  const repo = initRepo();
  const add = run(
    [
      "ledger", "add",
      "--statement", "Windows race is still open.",
      "--why", "3 releases carried a cancelled Windows job; users hit a startup crash.",
      "--kind", "open_since",
      "--class-key", "windows-race-open",
      "--severity", "S2",
      "--shard", "release",
      "--id", "L-release-0001",
      "--id", "L-release-0001",
      "--evidence", "issue:acme/app#777",
      "--observed-at", `${daysAgo(90)}T10:00:00Z`,
      "--since", daysAgo(90),
    ],
    repo,
  );
  expect(add.exitCode).toBe(0);
  commit(repo, "add");
  const shardPath = join(repo, "docs/ledger/shards/release.yaml");
  const original = readFileSync(shardPath, "utf8");
  writeFileSync(shardPath, original.replace("dates: []", `dates: ["${daysAgo(90)}"]`));
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:kind.dates_on_open_since]");
});

test("lint rejects a short sha and a non-GitHub evidence URL", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const shardPath = join(repo, "docs/ledger/shards/release.yaml");
  const text = readFileSync(shardPath, "utf8")
    .replace("- {type: pr, repo: acme/app, number: 123,", "- {type: commit, repo: acme/app, sha: abc123, url: \"https://example.com/x\",");
  writeFileSync(shardPath, text);
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  const stderr = result.stderr.toString();
  expect(stderr).toContain("[ratchet:evidence.sha_short]");
  expect(stderr).toContain("[ratchet:evidence.url_invalid]");
});

test("lint rejects a schema version above 1", () => {
  const repo = initRepo();
  const shardPath = join(repo, "docs/ledger/shards/release.yaml");
  writeFileSync(shardPath, readFileSync(shardPath, "utf8").replace("schema_version: 1", "schema_version: 2"));
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:schema.version_unsupported]");
});

test("lint fails the session worst-case budget, not just a shard budget", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  write(repo, "AGENTS.md", `${"x".repeat(9000)}\n`);
  write(
    repo,
    "ratchet.yaml",
    read(repo, "ratchet.yaml")
      .replace("shard_max_bytes: 8192", "shard_max_bytes: 8000")
      .replace("session_max_bytes: 24576", "session_max_bytes: 9000"),
  );
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:session.over_budget]");
});

test("lint rejects a tombstone without a retired reason", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const retire = run(
    ["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"],
    repo,
  );
  expect(retire.exitCode).toBe(0);
  commit(repo, "retire");
  const tombstone = join(repo, "docs/ledger/archive/L-release-0001.yaml");
  const text = readFileSync(tombstone, "utf8").replace(/\n  retired:\n(?:    .*\n)+/, "\n  retired: null\n");
  writeFileSync(tombstone, text);
  const result = run(["ledger", "lint"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:retire.incomplete]");
});

test("add creates a candidate from flags with evidence, audit, and an ID", () => {
  const repo = initRepo();
  const result = flagAdd(repo, "pr:acme/app#123");
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("created L-release-0001");
  const shard = read(repo, "docs/ledger/shards/release.yaml");
  expect(shard).toContain("id: L-release-0001");
  expect(shard).toContain("class_key: release-exact-sha");
  expect(shard).toContain("dates: [");
  const audit = read(repo, "docs/ledger/state/audit.jsonl");
  expect(audit).toContain('"action":"add"');
  expect(audit).toContain('"target":"L-release-0001"');
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("add rejects an entry with no incident link and explains the cost", () => {
  const repo = initRepo();
  const result = flagAdd(repo, null);
  expect(result.exitCode).toBe(4);
  const stderr = result.stderr.toString();
  expect(stderr).toContain("[ratchet:evidence.empty]");
  expect(stderr).toContain("Why it is expensive:");
  expect(stderr).toContain("Where to fix: --evidence");
  expect(checkFailureContract(stderr)).toEqual([]);
  expect(read(repo, "docs/ledger/shards/release.yaml")).toContain("entries: []");
});

test("add rejects a commit sha that is not 40 hex", () => {
  const repo = initRepo();
  const result = flagAdd(repo, "commit:acme/app@abcdef");
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:evidence.sha_short]");
});

test("add rejects evidence observed in the future", () => {
  const repo = initRepo();
  const result = flagAdd(repo, "pr:acme/app#123", ["--observed-at", "2099-01-01T00:00:00Z"]);
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:evidence.future]");
});

test("add is idempotent for the same incident and never duplicates a class_key", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const again = run(
    [
      "ledger", "add",
      "--statement", "Tag only exact green SHAs.",
      "--why", "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
      "--kind", "seen",
      "--class-key", "release-exact-sha",
      "--severity", "S2",
      "--shard", "release",
      "--evidence", "pr:acme/app#123",
      "--observed-at", `${daysAgo(5)}T12:00:00Z`,
    ],
    repo,
  );
  expect(again.exitCode).toBe(0);
  expect(again.stdout.toString()).toContain("unchanged L-release-0001");
  expect(read(repo, "docs/ledger/shards/release.yaml").match(/id: L-release-/g)?.length).toBe(1);

  const conflicting = run(
    [
      "ledger", "add",
      "--statement", "A different statement.",
      "--why", "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
      "--kind", "seen",
      "--class-key", "release-exact-sha",
      "--severity", "S3",
      "--shard", "release",
      "--evidence", "pr:acme/app#999",
      "--observed-at", `${daysAgo(4)}T12:00:00Z`,
    ],
    repo,
  );
  expect(conflicting.exitCode).toBe(6);
  expect(conflicting.stderr.toString()).toContain("[ratchet:class.duplicate]");
  expect(conflicting.stderr.toString()).toContain("do not create a second entry");
});

test("add --dry-run writes nothing", () => {
  const repo = initRepo();
  const result = flagAdd(repo, "pr:acme/app#123", ["--dry-run"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("would create L-release-0001");
  expect(read(repo, "docs/ledger/shards/release.yaml")).toContain("entries: []");
  expect(read(repo, "docs/ledger/state/audit.jsonl").trim()).toBe("");
});

test("add --from fills the template, derives dates, and checks the shard budget", () => {
  const repo = initRepo();
  const result = addFrom(repo, template());
  expect(result.exitCode).toBe(0);
  const shard = read(repo, "docs/ledger/shards/release.yaml");
  expect(shard).toContain("id: L-release-0001");
  expect(shard).toContain("owner: role:release-owner");
  expect(shard).toContain("created_by: alice");
  expect(shard).toContain(`dates: ["${daysAgo(40)}", "${daysAgo(20)}", "${daysAgo(2)}"]`);
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
  commit(repo, "add");

  write(repo, "ratchet.yaml", read(repo, "ratchet.yaml").replace("shard_max_lines: 150", "shard_max_lines: 5"));
  const second = addFrom(repo, template({ classKey: "second-class", statement: "A second rule for the budget test." }));
  expect(second.exitCode).toBe(4);
  expect(second.stderr.toString()).toContain("[ratchet:shard.over_budget]");
});

test("promote writes a rule with reviewer, waiver, and a guard placeholder", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    [
      "ledger", "promote", "L-release-0001",
      "--reviewed-by", "capy-ai",
      "--scope", "src/ledger/**",
      "--mechanizable", "true",
      "--waiver-days", "30",
      "--waiver-reason", "guard lands in the next PR",
      "--pr", "acme/app#123",
    ],
    repo,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("promoted L-release-0001 → R-release-0001");
  expect(result.stdout.toString()).toContain("G-release-0001");
  const rules = read(repo, "docs/ledger/rules.yaml");
  expect(rules).toContain("id: R-release-0001");
  expect(rules).toContain("review_basis: agent");
  expect(rules).toContain("verified_by: \"capy-ai: offline");
  expect(rules).toContain("guard_ids: []");
  expect(rules).toContain("guard_waiver:");
  const shard = read(repo, "docs/ledger/shards/release.yaml");
  expect(shard).toContain("state: promoted");
  expect(shard).toContain("rule_id: R-release-0001");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("promote records self when the reviewer is the operator", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "alice", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("review_basis: self");
  const rules = read(repo, "docs/ledger/rules.yaml");
  expect(rules).toContain("review_basis: self");
  expect(rules).toContain("reviewed_by: null");
  expect(rules).not.toContain("reviewed_by: alice");
  const lint = run(["ledger", "lint"], repo);
  expect(lint.exitCode).toBe(0);
  expect(lint.stdout.toString()).toContain("self");
  expect(run(["ledger", "lint", "--strict"], repo).exitCode).toBe(4);
});

test("promote rejects an ineligible entry and a missing scope", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const ineligible = promote(repo, "L-release-0001");
  expect(ineligible.exitCode).toBe(4);
  expect(ineligible.stderr.toString()).toContain("[ratchet:promotion.not_eligible]");

  expect(addFrom(repo, template({ classKey: "scope-test", statement: "A second eligible entry." })).exitCode).toBe(0);
  commit(repo, "add2");
  const noScope = run(
    ["ledger", "promote", "L-release-0002", "--reviewed-by", "capy-ai", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(noScope.exitCode).toBe(4);
  expect(noScope.stderr.toString()).toContain("[ratchet:promotion.no_scope]");
});

test("promote is a state change: a second run exits 6 and adds no rule", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  commit(repo, "promote");
  const before = read(repo, "docs/ledger/rules.yaml");
  const again = promote(repo, "L-release-0001");
  expect(again.exitCode).toBe(6);
  expect(again.stderr.toString()).toContain("[ratchet:promotion.already_promoted]");
  expect(read(repo, "docs/ledger/rules.yaml")).toBe(before);
});

test("promote mechanizable=true without a waiver is rejected", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "capy-ai", "--scope", "src/**", "--mechanizable", "true", "--pr", "acme/app#123"],
    repo,
  );
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:rule.no_guard]");
});

test("promote mechanizable=false records a manual check", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = promote(repo, "L-release-0001", ["--manual-where", "docs/ledger/**"]);
  expect(result.exitCode).toBe(0);
  const rules = read(repo, "docs/ledger/rules.yaml");
  expect(rules).toContain("manual_check: {reason_code: JUDGMENT");
  expect(rules).toContain("guard_waiver: null");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("retire moves a candidate to a tombstone and keeps the evidence", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"],
    repo,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("tombstone: docs/ledger/archive/L-release-0001.yaml");
  expect(read(repo, "docs/ledger/shards/release.yaml")).toContain("entries: []");
  const tombstone = read(repo, "docs/ledger/archive/L-release-0001.yaml");
  expect(tombstone).toContain("state: retired");
  expect(tombstone).toContain("reason: rejected");
  expect(tombstone).toContain(`at: "${today()}T00:00:00Z"`);
  expect(tombstone).toContain("number: 123");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("retire by rule id retires the rule and its source entry", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  commit(repo, "promote");
  const result = run(
    ["ledger", "retire", "R-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"],
    repo,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("rule R-release-0001 → retired");
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("status: retired");
  expect(read(repo, "docs/ledger/archive/L-release-0001.yaml")).toContain("state: retired");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("retire requires a reason and enforces the sunset date", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const missing = run(["ledger", "retire", "L-release-0001", "--by", "alice"], repo);
  expect(missing.exitCode).toBe(2);
  expect(missing.stderr.toString()).toContain("[ratchet:retire.incomplete]");

  const early = run(
    ["ledger", "retire", "L-release-0001", "--reason", "sunset", "--by", "alice"],
    repo,
  );
  expect(early.exitCode).toBe(4);
  expect(early.stderr.toString()).toContain("[ratchet:retire.not_due]");
});

test("retire reason=sunset works once the entry is past its sunset", () => {
  const repo = initRepo();
  const result = run(
    [
      "ledger", "add",
      "--statement", "Windows race is still open.",
      "--why", "3 releases carried a cancelled Windows job; users hit a startup crash.",
      "--kind", "open_since",
      "--class-key", "windows-race-open",
      "--severity", "S2",
      "--shard", "release",
      "--id", "L-release-0001",
      "--evidence", "issue:acme/app#777",
      "--observed-at", `${daysAgo(400)}T10:00:00Z`,
      "--since", daysAgo(400),
    ],
    repo,
  );
  expect(result.exitCode).toBe(0);
  commit(repo, "add");
  const retired = run(["ledger", "retire", "L-release-0001", "--reason", "sunset", "--by", "alice"], repo);
  expect(retired.exitCode).toBe(0);
  expect(retired.stdout.toString()).toContain("reason=sunset");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("retire twice exits 6 and leaves the first tombstone unchanged", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  expect(run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"], repo).exitCode).toBe(0);
  commit(repo, "retire");
  const before = read(repo, "docs/ledger/archive/L-release-0001.yaml");
  const again = run(["ledger", "retire", "L-release-0001", "--reason", "duplicate", "--by", "alice", "--note", "a duplicate of another entry in this shard", "--reviewed-by", "bob"], repo);
  expect(again.exitCode).toBe(6);
  expect(again.stderr.toString()).toContain("[ratchet:retire.already_retired]");
  expect(read(repo, "docs/ledger/archive/L-release-0001.yaml")).toBe(before);
});

test("list filters by shard, state, and owner, and its JSON keeps seen and open exclusive", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  expect(addFrom(repo, template({ classKey: "opens", statement: "An open issue." }), ["--shard", "process"]).exitCode).toBe(0);
  commit(repo, "add2");
  const list = run(["--json", "ledger", "list"], repo);
  expect(list.exitCode).toBe(0);
  const envelope = JSON.parse(list.stdout.toString()) as { data: { count: number; entries: Array<{ id: string; seen: unknown; open: unknown }> } };
  expect(envelope.data.count).toBe(2);
  for (const entry of envelope.data.entries) {
    expect((entry.seen === null) !== (entry.open === null)).toBe(true);
  }
  const filtered = run(["--json", "ledger", "list", "--shard", "release", "--state", "candidate", "--owner", "role:release-owner"], repo);
  const filteredEnvelope = JSON.parse(filtered.stdout.toString()) as { data: { count: number; entries: Array<{ shard: string }> } };
  expect(filteredEnvelope.data.count).toBe(1);
  expect(filteredEnvelope.data.entries[0]?.shard).toBe("release");
  const empty = run(["--json", "ledger", "list", "--class-key", "no-such-class"], repo);
  expect(empty.exitCode).toBe(0);
  expect((JSON.parse(empty.stdout.toString()) as { data: { count: number } }).data.count).toBe(0);
});

test("list --short is one line per entry and retired appears only with --state retired", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const short = run(["ledger", "list", "--short"], repo);
  expect(short.exitCode).toBe(0);
  const shortLines = short.stdout.toString().trim().split("\n").filter((line) => line.includes("L-release-"));
  expect(shortLines).toHaveLength(1);
  expect(shortLines[0]).toContain("L-release-0001  S2  candidate");

  expect(run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"], repo).exitCode).toBe(0);
  commit(repo, "retire");
  const active = run(["--json", "ledger", "list"], repo);
  expect((JSON.parse(active.stdout.toString()) as { data: { count: number } }).data.count).toBe(0);
  const retired = run(["--json", "ledger", "list", "--state", "retired"], repo);
  const envelope = JSON.parse(retired.stdout.toString()) as { data: { count: number; entries: Array<{ id: string; state: string }> } };
  expect(envelope.data.count).toBe(1);
  expect(envelope.data.entries[0]?.id).toBe("L-release-0001");
  expect(envelope.data.entries[0]?.state).toBe("retired");
});

test("list --json exposes rule and guard status for promoted entries", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  const list = run(["--json", "ledger", "list", "--state", "promoted"], repo);
  const envelope = JSON.parse(list.stdout.toString()) as {
    data: { entries: Array<{ rule_id: string | null; guard_ids: string[]; seen: { count: number } }> };
  };
  expect(envelope.data.entries[0]?.rule_id).toBe("R-release-0001");
  expect(envelope.data.entries[0]?.guard_ids).toEqual([]);
  expect(envelope.data.entries[0]?.seen.count).toBe(3);
});

test("lint rejects an invalid watermark and returns 3 when index.yaml is missing", () => {
  const repo = initRepo();
  const watermark = join(repo, "docs/ledger/state/watermarks.yaml");
  writeFileSync(
    watermark,
    readFileSync(watermark, "utf8").replace(
      "reviewed_through: {}",
      `reviewed_through:\n  commits:\n    at: "2026-12-10T10:00:00Z"\n    id: "abc"\n    overlap_hours: 999\n    lag_minutes: 5\n    untrusted: false`,
    ),
  );
  const invalid = run(["ledger", "lint"], repo);
  expect(invalid.exitCode).toBe(4);
  expect(invalid.stderr.toString()).toContain("[ratchet:watermark.invalid]");

  commit(repo, "watermark");
  rmSync(join(repo, "docs/ledger/index.yaml"));
  const missing = run(["ledger", "lint"], repo);
  expect(missing.exitCode).toBe(3);
  expect(missing.stderr.toString()).toContain("[ratchet:ledger.missing]");
});

test("lint warnings stay exit 0 until --strict", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  commit(repo, "promote");
  const shardPath = join(repo, "docs/ledger/shards/release.yaml");
  const text = readFileSync(shardPath, "utf8").replace(/at: "[0-9T:.Z-]+"\n      by: alice/, `at: "${daysAgo(20)}T00:00:00Z"\n      by: alice`).replace("pr: acme/app#123", "pr: null");
  writeFileSync(shardPath, text);
  const normal = run(["ledger", "lint"], repo);
  expect(normal.exitCode).toBe(0);
  expect(normal.stdout.toString()).toContain("promoted.no_pr");
  const strict = run(["ledger", "lint", "--strict"], repo);
  expect(strict.exitCode).toBe(4);
});

test("lint rejects a second-party review whose reviewer is the operator", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  const rulesPath = join(repo, "docs/ledger/rules.yaml");
  const forged = readFileSync(rulesPath, "utf8")
    .replace("review_basis: agent", "review_basis: second-party")
    .replace(/reviewed_by: null/, 'reviewed_by: "alice"')
    .replace(/verified_by: .*\n/, "verified_by: null\n");
  writeFileSync(rulesPath, forged);
  const lint = run(["ledger", "lint"], repo);
  expect(lint.exitCode).toBe(4);
  expect(lint.stdout.toString()).toContain("promotion.self_review");
});

test("legacy promotions load as self with a warning, not an error", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  for (const relative of ["docs/ledger/shards/release.yaml", "docs/ledger/rules.yaml"]) {
    const path = join(repo, relative);
    const legacy = readFileSync(path, "utf8")
      .replace(/^\s*review_basis: agent\n/m, "")
      .replace(/^\s*verified_by: .*\n/m, "")
      .replace(/^(\s*)reviewed_by: null$/m, '$1reviewed_by: "capy-ai"');
    writeFileSync(path, legacy);
  }
  const lint = run(["ledger", "lint"], repo);
  expect(lint.exitCode).toBe(0);
  expect(lint.stdout.toString()).toContain("promotion.review_basis_legacy");
  expect(lint.stdout.toString()).toContain("0 errors · 1 warning");
  expect(run(["ledger", "list"], repo).stdout.toString()).toContain("self-recorded");
  expect(run(["ledger", "lint", "--strict"], repo).exitCode).toBe(4);
});

test("promote records self when the reviewer is the shard owner", () => {
  const repo = initRepo();
  expect(addFrom(repo, template(), ["--by", "bob"]).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "alice", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(result.exitCode).toBe(0);
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("review_basis: self");

  const rulesPath = join(repo, "docs/ledger/rules.yaml");
  writeFileSync(rulesPath, readFileSync(rulesPath, "utf8").replace(/verified_by: .*\n/, 'verified_by: "capy-ai: claimed without a review"\n'));
  const lint = run(["ledger", "lint"], repo);
  expect(lint.exitCode).toBe(4);
  expect(lint.stdout.toString()).toContain("a self review must not carry verified_by");
});

test("self-signed review mode refuses a human second party but keeps agent verification", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  write(repo, "ratchet.yaml", read(repo, "ratchet.yaml").replace("mode: approval", "mode: self-signed"));

  const human = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "carol", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(human.exitCode).toBe(4);
  expect(human.stderr.toString()).toContain("[ratchet:promotion.second_party_unproven]");

  expect(promote(repo, "L-release-0001").exitCode).toBe(0);
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("review_basis: agent");

  const forged = read(repo, "docs/ledger/rules.yaml")
    .replace("review_basis: agent", "review_basis: second-party")
    .replace(/reviewed_by: null/, 'reviewed_by: "bob"')
    .replace(/verified_by: .*\n/, "verified_by: null\n");
  write(repo, "docs/ledger/rules.yaml", forged);
  const lint = run(["ledger", "lint"], repo);
  expect(lint.exitCode).toBe(4);
  expect(lint.stdout.toString()).toContain("promotion.second_party_unproven");
});

test("add accepts a canonical GitHub URL as evidence and stores it", () => {
  const repo = initRepo();
  const result = flagAdd(repo, "https://github.com/acme/app/pull/123");
  expect(result.exitCode).toBe(0);
  const shard = read(repo, "docs/ledger/shards/release.yaml");
  expect(shard).toContain("type: pr");
  expect(shard).toContain("number: 123");
  expect(shard).toContain("url: https://github.com/acme/app/pull/123");
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("promote requires a review PR and an independently registered reviewer", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");

  const noPr = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "bob", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**"],
    repo,
  );
  expect(noPr.exitCode).toBe(2);
  expect(noPr.stderr.toString()).toContain("[ratchet:promotion.pr_required]");

  const forged = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "mallory", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(forged.exitCode).toBe(4);
  expect(forged.stderr.toString()).toContain("[ratchet:promotion.second_party_unproven]");
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("rules: []");

  const wrongRepo = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "bob", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "other/app#123"],
    repo,
  );
  expect(wrongRepo.exitCode).toBe(2);
  expect(wrongRepo.stderr.toString()).toContain("[ratchet:promotion.pr_repo]");
});

test("promote rejects an offline human reviewer even when backups list them", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "bob", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123"],
    repo,
  );
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:promotion.second_party_unproven]");
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("rules: []");
});

test("promote --online fails closed without a token and never touches the network", () => {
  const repo = initRepo();
  expect(addFrom(repo, template()).exitCode).toBe(0);
  commit(repo, "add");
  const result = run(
    ["ledger", "promote", "L-release-0001", "--reviewed-by", "bob", "--scope", "src/**", "--mechanizable", "false", "--reason-code", "JUDGMENT", "--manual-question", "Does the diff preserve SHAs?", "--manual-where", "src/**", "--pr", "acme/app#123", "--online"],
    repo,
    { RATCHET_GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_TOKEN: "", RATCHET_NO_KEYRING: "1" },
  );
  expect(result.exitCode).toBe(5);
  expect(result.stderr.toString()).toContain("[ratchet:promotion.online_auth]");
  expect(read(repo, "docs/ledger/rules.yaml")).toContain("rules: []");
});

test("online review verification uses a fake transport and fails closed", async () => {
  const routes = (overrides: { pr?: { status: number; body: unknown }; reviews?: { status: number; body: unknown }; permission?: { status: number; body: unknown } } = {}): GitHubTransport => ({
    async get(path: string) {
      if (path.includes("/reviews")) return overrides.reviews ?? { status: 200, body: [{ user: { login: "bob" }, state: "APPROVED" }] };
      if (path.includes("/permission")) return overrides.permission ?? { status: 200, body: { permission: "read" } };
      return overrides.pr ?? { status: 200, body: { user: { login: "alice" } } };
    },
  });

  const ok = await verifyPromotionReview(routes(), { repo: "acme/app", pr: 1, reviewer: "bob" });
  expect(ok.ok).toBe(true);

  const authorIsReviewer = await verifyPromotionReview(routes({ pr: { status: 200, body: { user: { login: "bob" } } } }), { repo: "acme/app", pr: 1, reviewer: "bob" });
  expect(authorIsReviewer.ok).toBe(false);
  if (!authorIsReviewer.ok) expect(authorIsReviewer.code).toBe("promotion.self_review");

  const unprivileged = await verifyPromotionReview(
    routes({ reviews: { status: 200, body: [] }, permission: { status: 200, body: { permission: "read" } } }),
    { repo: "acme/app", pr: 1, reviewer: "bob" },
  );
  expect(unprivileged.ok).toBe(false);
  if (!unprivileged.ok) expect(unprivileged.code).toBe("promotion.reviewer_unprivileged");

  const writePermission = await verifyPromotionReview(
    routes({ reviews: { status: 200, body: [] }, permission: { status: 200, body: { permission: "write" } } }),
    { repo: "acme/app", pr: 1, reviewer: "bob" },
  );
  expect(writePermission.ok).toBe(true);

  const authFailure = await verifyPromotionReview(routes({ pr: { status: 401, body: null } }), { repo: "acme/app", pr: 1, reviewer: "bob" });
  expect(authFailure.ok).toBe(false);
  if (!authFailure.ok) expect(authFailure.code).toBe("promotion.online_auth");

  const network = await verifyPromotionReview(
    { async get() { throw new Error("network down"); } },
    { repo: "acme/app", pr: 1, reviewer: "bob" },
  );
  expect(network.ok).toBe(false);
  if (!network.ok) expect(network.code).toBe("promotion.online_error");
});

test("retire rejected and duplicate need a registered, independent reviewer", () => {
  const repo = initRepo();
  expect(flagAdd(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");

  const missing = run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong"], repo);
  expect(missing.exitCode).toBe(2);
  expect(missing.stderr.toString()).toContain("[ratchet:retire.review_required]");

  const forged = run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "mallory"], repo);
  expect(forged.exitCode).toBe(4);
  expect(forged.stderr.toString()).toContain("[ratchet:retire.reviewer_unverified]");

  const self = run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "alice"], repo);
  expect(self.exitCode).toBe(4);
  expect(self.stderr.toString()).toContain("[ratchet:retire.review_self]");

  const ok = run(["ledger", "retire", "L-release-0001", "--reason", "rejected", "--by", "alice", "--note", "counter-evidence in acme/app#999 made the rule wrong", "--reviewed-by", "bob"], repo);
  expect(ok.exitCode).toBe(0);
  expect(read(repo, "docs/ledger/archive/L-release-0001.yaml")).toContain("reviewed_by: bob");
});
