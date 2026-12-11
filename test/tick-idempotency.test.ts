import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, serializeConfig } from "../src/config";
import type { TickReader } from "../src/tick/github";
import { runTick } from "../src/tick/run";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const tempDirs: string[] = [];

function skeleton(): string {
  const root = mkdtempSync(join(tmpdir(), "ratchet-idem-"));
  tempDirs.push(root);
  mkdirSync(join(root, "docs/ledger/shards"), { recursive: true });
  mkdirSync(join(root, "docs/ledger/state"), { recursive: true });
  mkdirSync(join(root, "docs/ledger/ticks"), { recursive: true });
  writeFileSync(join(root, "ratchet.yaml"), serializeConfig(defaultConfig("acme/app")));
  writeFileSync(
    join(root, "docs/ledger/index.yaml"),
    `schema_version: 1\nrepo: acme/app\nupdated_at: "2026-12-01T00:00:00Z"\nshards:\n  - name: release\n    path: shards/release.yaml\n    owner: role:release-owner\n  - name: verification\n    path: shards/verification.yaml\n    owner: role:verification-owner\nowners:\n  - role: role:release-owner\n    handle: alice\n  - role: role:verification-owner\n    handle: alice\n`,
  );
  for (const shard of ["release", "verification"]) {
    writeFileSync(
      join(root, `docs/ledger/shards/${shard}.yaml`),
      `schema_version: 1\nshard: ${shard}\nupdated_at: "2026-12-01T00:00:00Z"\nentries: []\n`,
    );
  }
  writeFileSync(join(root, "docs/ledger/rules.yaml"), 'schema_version: 1\nupdated_at: "2026-12-01T00:00:00Z"\nrules: []\n');
  writeFileSync(join(root, "docs/ledger/guards.yaml"), 'schema_version: 1\nupdated_at: "2026-12-01T00:00:00Z"\nguards: []\n');
  writeFileSync(
    join(root, "docs/ledger/state/watermarks.yaml"),
    'schema_version: 1\nrepo: acme/app\nupdated_at: "2026-12-01T00:00:00Z"\nlast_tick_id: null\nreviewed_through: {}\nhistory_rewritten: []\n',
  );
  writeFileSync(join(root, "docs/ledger/state/seen-events.jsonl"), "");
  writeFileSync(join(root, "docs/ledger/state/audit.jsonl"), "");
  writeFileSync(join(root, "docs/ledger/state/break-glass.yaml"), 'schema_version: 1\nupdated_at: "2026-12-01T00:00:00Z"\nrecords: []\n');
  writeFileSync(join(root, "AGENTS.md"), "# agent router\n");
  return root;
}

function reader(): TickReader {
  return {
    calls: () => 0,
    commits: async () => [{ sha: SHA_A, at: "2026-12-05T00:00:00Z", message: "feat: add queue", author: "alice" }],
    pulls: async () => [
      {
        number: 9,
        title: 'Revert "add queue"',
        body: `This reverts commit ${SHA_A}.`,
        mergedAt: "2026-12-05T00:00:00Z",
        mergeCommitSha: SHA_B,
        headSha: SHA_B,
        headRef: "revert/queue",
        baseRef: "main",
        author: "alice",
        labels: [],
        url: "https://github.com/acme/app/pull/9",
      },
    ],
    issues: async () => [],
    releases: async () => [],
    runs: async () => [],
    checks: async () => [],
    compare: async () => ({ baseSha: SHA_A, headSha: SHA_B, files: [], commits: [] }),
    pullFiles: async () => ["src/queue.ts"],
    runsForSha: async () => [],
  };
}

function tick(root: string) {
  return runTick({
    root,
    since: "2026-12-01T00:00:00Z",
    until: "2026-12-10T00:00:00Z",
    sources: ["commits", "prs"],
    dryRun: false,
    strict: false,
    reportDir: "docs/ticks",
    maxApiCalls: 100,
    allowDirty: false,
    now: new Date("2026-12-10T01:00:00Z"),
    reader: reader(),
  });
}

function snapshot(root: string): Record<string, string> {
  const files = readdirSync(join(root, "docs"), { recursive: true }) as string[];
  const out: Record<string, string> = {};
  for (const file of files) {
    const path = join(root, "docs", file);
    if (statSync(path).isFile()) out[file] = readFileSync(path, "utf8");
  }
  return out;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("two machines ticking the same window write byte-identical files", async () => {
  const left = skeleton();
  const right = skeleton();
  const first = await tick(left);
  const second = await tick(right);
  expect(first.exitCode).toBe(0);
  expect(second.exitCode).toBe(0);
  expect(first.data.tick_id).toBe(second.data.tick_id);
  expect(snapshot(left)).toEqual(snapshot(right));
});

test("the same candidate on two machines is one entry, not two", async () => {
  const left = skeleton();
  const right = skeleton();
  expect((await tick(left)).exitCode).toBe(0);
  // The second machine starts from the first machine's ledger, as after a merge.
  for (const file of readdirSync(join(left, "docs"), { recursive: true }) as string[]) {
    const source = join(left, "docs", file);
    if (!statSync(source).isFile()) continue;
    const target = join(right, "docs", file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(source, "utf8"));
  }
  const second = await tick(right);
  expect(second.exitCode).toBe(0);
  const shard = readFileSync(join(right, "docs/ledger/shards/release.yaml"), "utf8");
  const ids = [...shard.matchAll(/^ {2}- id: (.+)$/gm)].map((match) => match[1]);
  expect(ids).toHaveLength(1);
  expect(existsSync(join(right, "docs/ledger/ticks"))).toBe(true);
});
