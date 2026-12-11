import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentEntryId, entryIdForm, evidenceIdentity } from "../src/ledger/ids";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-ids-"));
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

function add(repo: string, evidence: string, extra: { classKey?: string; id?: string } = {}) {
  return run(
    [
      "ledger", "add",
      "--statement", "Tag only exact green SHAs.",
      "--why", "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes.",
      "--kind", "seen",
      "--class-key", extra.classKey ?? "release-exact-sha",
      "--severity", "S2",
      "--shard", "release",
      "--evidence", evidence,
      "--observed-at", "2026-12-01T12:00:00Z",
      ...(extra.id === undefined ? [] : ["--id", extra.id]),
    ],
    repo,
  );
}

function lint(repo: string, extra: string[] = []) {
  return run(["ledger", "lint", "--json", ...extra], repo);
}

function shardEntries(repo: string): Array<{ id: string; class_key: string }> {
  const envelope = JSON.parse(lint(repo).stdout.toString()) as {
    data: { entries: number; legacy_ids: number };
  };
  expect(envelope.data).toBeDefined();
  const text = readFileSync(join(repo, "docs/ledger/shards/release.yaml"), "utf8");
  const ids = [...text.matchAll(/^ {2}- id: (.+)$/gm)].map((match) => match[1] as string);
  const keys = [...text.matchAll(/^ {4}class_key: (.+)$/gm)].map((match) => match[1] as string);
  return ids.map((id, index) => ({ id, class_key: keys[index] ?? "" }));
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("the id is content-addressed: same class_key and event give the same id on any machine", () => {
  const event = evidenceIdentity({ type: "pr", repo: "acme/app", number: 123 });
  const id = contentEntryId("release", "release-exact-sha", event);
  expect(id).toMatch(/^L-release-[0-9a-f]{12}$/);
  expect(contentEntryId("release", "release-exact-sha", event)).toBe(id);
  expect(contentEntryId("release", "other-class", event)).not.toBe(id);
  expect(contentEntryId("release", "release-exact-sha", evidenceIdentity({ type: "pr", repo: "acme/app", number: 124 }))).not.toBe(id);
});

test("lint accepts legacy, content, and human slug ids, and counts the legacy ones", () => {
  expect(entryIdForm("L-release-0001", "release")).toBe("legacy");
  expect(entryIdForm("L-release-7ee76a90e4df", "release")).toBe("content");
  expect(entryIdForm("L-release-7ee76a90e4df-hotfix-shadowing", "release")).toBe("content");
  expect(entryIdForm("L-release-0001", "process")).toBeNull();
  expect(entryIdForm("L-release-12", "release")).toBeNull();
  expect(entryIdForm("L-release-not-a-hash", "release")).toBeNull();

  const repo = tempRepo();
  expect(add(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "first");
  expect(add(repo, "pr:acme/app#124", { classKey: "second-class", id: "L-release-0001" }).exitCode).toBe(0);
  const envelope = JSON.parse(lint(repo).stdout.toString()) as { data: { legacy_ids: number; entries: number } };
  expect(envelope.data.entries).toBe(2);
  expect(envelope.data.legacy_ids).toBe(1);
  expect(lint(repo).exitCode).toBe(0);
});

test("adding the same event twice is a no-op, not a conflict", () => {
  const repo = tempRepo();
  expect(add(repo, "pr:acme/app#123").exitCode).toBe(0);
  commit(repo, "add");
  const before = readFileSync(join(repo, "docs/ledger/shards/release.yaml"), "utf8");
  const again = add(repo, "pr:acme/app#123");
  expect(again.exitCode).toBe(0);
  expect(again.stdout.toString()).toContain("unchanged");
  expect(readFileSync(join(repo, "docs/ledger/shards/release.yaml"), "utf8")).toBe(before);
});

test("two writers adding different events keep distinct ids after a merge", () => {
  const left = tempRepo();
  const right = tempRepo();
  expect(add(left, "pr:acme/app#123").exitCode).toBe(0);
  expect(add(right, "pr:acme/app#124", { classKey: "release-exact-sha-2" }).exitCode).toBe(0);
  commit(left, "left");
  commit(right, "right");
  const leftEntries = shardEntries(left);
  const rightEntries = shardEntries(right);
  expect(leftEntries).toHaveLength(1);
  expect(rightEntries).toHaveLength(1);
  expect(leftEntries[0]?.id).not.toBe(rightEntries[0]?.id);

  // Merging the two branches keeps both entries; before content addressing both sides
  // minted L-release-0001 and the merge produced a duplicate id.
  const merged = readFileSync(join(left, "docs/ledger/shards/release.yaml"), "utf8");
  const mergedText = merged.replace(
    /(\nentries:\n)/,
    `$1  - id: ${rightEntries[0]?.id}\n    statement: Tag only exact green SHAs.\n    why: "170 tags on 2026-10-05 shipped unverified trees; rollback took 40 minutes."\n    kind: seen\n    class_key: release-exact-sha-2\n    severity: S2\n    evidence:\n      - {type: pr, repo: acme/app, number: 124, observed_at: "2026-12-01T12:00:00Z"}\n    dates: ["2026-12-01"]\n    last_evidence_at: "2026-12-01T12:00:00Z"\n    state: candidate\n    owner: role:release-owner\n    shard: release\n    created_by: alice\n    version: 1\n    created_at: "2026-12-01T12:00:00Z"\n    updated_at: "2026-12-01T12:00:00Z"\n`,
  );
  writeFileSync(join(left, "docs/ledger/shards/release.yaml"), mergedText);
  const result = lint(left);
  expect(result.exitCode).toBe(0);
  expect(shardEntries(left).map((entry) => entry.id)).toEqual([rightEntries[0]?.id ?? "", leftEntries[0]?.id ?? ""]);
});
