import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardIdForm, promotedId, ruleIdForm } from "../src/ledger/ids";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-promote-"));
  tempDirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: dir });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: dir });
  expect(run(["init", "--dir", dir, "--repo", "acme/app", "--owner-handle", "alice", "--shards", "release,process"], dir).exitCode).toBe(0);
  const index = join(dir, "docs/ledger/index.yaml");
  writeFileSync(index, readFileSync(index, "utf8").replace('handle: "alice"', 'handle: "alice"\n    backup: bob'));
    writeFileSync(
      join(dir, "docs/ledger/agents.yaml"),
      `agents:
  - key: capy-ai
    kind: agent
    owner: "alice"
    github_handles: ["capy-ai"]
    scopes: ["docs/ledger/**"]
    added_at: "2026-12-11T00:00:00Z"
`,
    );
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

function addS1(repo: string, number: number, classKey: string): string {
  const added = run(
    [
      "ledger", "add",
      "--statement", "Tag only exact green SHAs.",
      "--why", "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
      "--kind", "seen",
      "--class-key", classKey,
      "--severity", "S1",
      "--shard", "release",
      "--evidence", `pr:acme/app#${number}`,
      "--observed-at", "2026-12-01T12:00:00Z",
    ],
    repo,
  );
  expect(added.exitCode).toBe(0);
  const shard = readFileSync(join(repo, "docs/ledger/shards/release.yaml"), "utf8");
  const ids = [...shard.matchAll(/^ {2}- id: (.+)$/gm)].map((match) => match[1] as string);
  const id = ids.at(-1);
  expect(id).toBeDefined();
  commit(repo, `add ${classKey}`);
  return id as string;
}

function promote(repo: string, entryId: string, extra: string[] = []) {
  return run(
    [
      "ledger", "promote", entryId,
      "--reviewed-by", "capy-ai",
      "--scope", "src/**",
      "--mechanizable", "false",
      "--reason-code", "JUDGMENT",
      "--manual-question", "Does the diff preserve exact SHAs?",
      "--manual-where", "src/ledger/**",
      "--pr", "acme/app#125",
      ...extra,
    ],
    repo,
  );
}

function lint(repo: string) {
  return run(["ledger", "lint", "--json"], repo);
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("rule and guard ids accept legacy, content, and slug forms", () => {
  expect(ruleIdForm("R-release-0001")).toBe("legacy");
  expect(ruleIdForm("R-release-861e989ce6ca")).toBe("content");
  expect(ruleIdForm("R-release-861e989ce6ca-tag-shadowing")).toBe("content");
  expect(ruleIdForm("R-release-abc")).toBeNull();
  expect(ruleIdForm("G-release-0001")).toBeNull();
  expect(guardIdForm("G-release-861e989ce6ca")).toBe("content");
  expect(guardIdForm("G-release-0001")).toBe("legacy");
  expect(promotedId("L-release-861e989ce6ca", "R")).toBe("R-release-861e989ce6ca");
  expect(promotedId("L-verification/ci-861e989ce6ca", "G")).toBe("G-verification/ci-861e989ce6ca");
});

test("promote without --rule-id derives one legal, distinct id per entry", () => {
  const repo = tempRepo();
  const first = addS1(repo, 123, "release-sha-a");
  const second = addS1(repo, 124, "release-sha-b");
  expect(first).not.toBe(second);

  const firstPromotion = promote(repo, first);
  expect(firstPromotion.exitCode).toBe(0);
  expect(firstPromotion.stdout.toString()).toContain(`promoted ${first} → R-release-${first.split("-").at(-1)}`);
  commit(repo, "promote first");

  const secondPromotion = promote(repo, second);
  expect(secondPromotion.exitCode).toBe(0);
  commit(repo, "promote second");

  const rules = readFileSync(join(repo, "docs/ledger/rules.yaml"), "utf8");
  const ids = [...rules.matchAll(/^ {2}- id: (.+)$/gm)].map((match) => match[1] as string);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  for (const id of ids) expect(id).toMatch(/^R-release-[0-9a-f]{12}$/);
  expect(ids).toEqual([`R-release-${first.split("-").at(-1)}`, `R-release-${second.split("-").at(-1)}`]);
  expect(lint(repo).exitCode).toBe(0);
});

test("an explicit --rule-id still wins and legacy ids stay legal", () => {
  const repo = tempRepo();
  const entry = addS1(repo, 126, "release-sha-c");
  const promoted = promote(repo, entry, ["--rule-id", "R-release-0001"]);
  expect(promoted.exitCode).toBe(0);
  expect(promoted.stdout.toString()).toContain("R-release-0001");
  expect(readFileSync(join(repo, "docs/ledger/rules.yaml"), "utf8")).toContain("id: R-release-0001");
  expect(lint(repo).exitCode).toBe(0);
});

test("an explicit malformed --rule-id is still rejected", () => {
  const repo = tempRepo();
  const entry = addS1(repo, 127, "release-sha-d");
  const promoted = promote(repo, entry, ["--rule-id", "R-release-abc"]);
  expect(promoted.exitCode).toBe(3);
  expect(promoted.stderr.toString()).toContain("[ratchet:id.invalid]");
});
