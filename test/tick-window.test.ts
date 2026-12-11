import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, serializeConfig } from "../src/config";
import type { TickReader } from "../src/tick/github";
import { runTick } from "../src/tick/run";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const tempDirs: string[] = [];

function skeleton(): string {
  const root = mkdtempSync(join(tmpdir(), "ratchet-window-"));
  tempDirs.push(root);
  mkdirSync(join(root, "docs/ledger/shards"), { recursive: true });
  mkdirSync(join(root, "docs/ledger/state"), { recursive: true });
  mkdirSync(join(root, "docs/ledger/ticks"), { recursive: true });
  writeFileSync(join(root, "ratchet.yaml"), serializeConfig(defaultConfig("acme/app")));
  writeFileSync(
    join(root, "docs/ledger/index.yaml"),
    `schema_version: 1\nrepo: acme/app\nupdated_at: "2026-12-01T00:00:00Z"\nshards:\n  - name: release\n    path: shards/release.yaml\n    owner: role:release-owner\nowners:\n  - role: role:release-owner\n    handle: alice\n`,
  );
  writeFileSync(join(root, "docs/ledger/shards/release.yaml"), `schema_version: 1\nshard: release\nupdated_at: "2026-12-01T00:00:00Z"\nentries: []\n`);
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

function emptyReader(): TickReader {
  return {
    calls: () => 0,
    commits: async () => [],
    pulls: async () => [],
    issues: async () => [],
    releases: async () => [],
    runs: async () => [],
    checks: async () => [],
    compare: async () => ({ baseSha: SHA_A, headSha: SHA_B, files: [], commits: [] }),
    pullFiles: async () => [],
    runsForSha: async () => [],
  };
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-10T01:00:00Z");
const UNTIL = "2026-12-10T00:00:00Z";

function options(root: string) {
  return {
    root,
    until: UNTIL,
    sources: ["commits", "prs"] as Array<"commits" | "prs">,
    dryRun: true,
    strict: false,
    reportDir: "docs/ticks",
    maxApiCalls: 100,
    allowDirty: false,
    now: NOW,
    reader: emptyReader(),
  };
}

test("a manual window reports the interval actually scanned, overlap and lag included", async () => {
  const result = await runTick({ ...options(skeleton()), since: "2026-12-01T00:00:00Z" });
  expect(result.exitCode).toBe(0);
  // commits/prs overlap is 48h and their lag is 5m: from = since - 48h, to = until - 5m.
  expect(result.data.window).toEqual({ from: "2026-11-29T00:00:00.000Z", to: "2026-12-09T23:55:00.000Z", manual: true });
  expect(result.human[1]).toBe("window 2026-11-29T00:00:00.000Z → 2026-12-09T23:55:00.000Z (manual=true)");
  // The tick id names the same instant the report shows, not the raw --until.
  expect(result.data.tick_id).toBe("T-acme_app-20261209T2355Z");
});

test("window_too_wide states the real span and suggests a --since that fits the budget", async () => {
  const root = skeleton();
  const tooWide = await runTick({ ...options(root), since: "2026-11-01T00:00:00Z", sources: ["commits"] });
  expect(tooWide.exitCode).toBe(4);
  expect(tooWide.problems[0]?.code).toBe("tick.window_too_wide");
  expect(tooWide.problems[0]?.message).toContain("41.0 days");
  expect(tooWide.problems[0]?.message).toContain("48h overlap");
  const suggestion = tooWide.problems[0]?.how.match(/--since (\S+)/)?.[1] ?? "";
  expect(suggestion).toBe("2026-11-11T23:55:00.000Z");
  // The upper bound is pinned too, so rerunning the printed command is reproducible
  // instead of drifting past the budget as the clock moves.
  expect(tooWide.problems[0]?.how).toContain("--until 2026-12-10T00:00:00.000Z");

  // Running the command the message prints must be inside the budget, not just smaller.
  const fits = await runTick({ ...options(root), since: suggestion, sources: ["commits"] });
  expect(fits.exitCode).toBe(0);
  expect(fits.data.window).toEqual({ from: "2026-11-09T23:55:00.000Z", to: "2026-12-09T23:55:00.000Z", manual: true });
});

test("the budget message uses tick.max_window_days instead of a hardcoded 30", async () => {
  const root = skeleton();
  const config = defaultConfig("acme/app");
  config.tick.max_window_days = 10;
  writeFileSync(join(root, "ratchet.yaml"), serializeConfig(config));
  const tooWide = await runTick({ ...options(root), since: "2026-12-01T00:00:00Z", sources: ["commits"] });
  expect(tooWide.exitCode).toBe(4);
  expect(tooWide.problems[0]?.message).toContain("(max 10)");
  expect(tooWide.problems[0]?.what).toContain("at most 10 days");
  expect(tooWide.problems[0]?.how).toContain("--since 2026-12-01T23:55:00.000Z");
});
