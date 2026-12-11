import { expect, test } from "bun:test";
import { parseYaml } from "../src/config/yaml";
import { parseEntry, serializeEntry } from "../src/ledger/docs";
import { validateEntry, type ValidateContext } from "../src/ledger/lint";
import type { Entry, Evidence } from "../src/ledger/model";
import { verifyPromotedEntries } from "../src/ledger/verify";
import type { GitHubTransport } from "../src/ledger/github";

const REPO = "acme/app";
const SHA = "a".repeat(40);

function ctx(): ValidateContext {
  return {
    path: "docs/ledger/shards/core.yaml",
    shardName: "core",
    index: null,
    settings: {
      repo: REPO,
      budget: { shard_max_lines: 150, shard_max_entries: 40, shard_max_bytes: 8192, session_max_bytes: 24576, session_max_lines: 450, rules_max_lines: 200, evidence_max: 5 },
      sunset_days: 180,
      review: { mode: "approval" },
      promotion: { min_distinct_dates: 3, allow_s1_single_event: true, agent_handles: [] },
      pathExists: (path) => path === "src.ts",
    },
    today: new Date("2026-12-11T00:00:00Z"),
    rules: [],
    activeEntries: [],
    archivedEntries: [],
    guardIds: new Set(),
    agents: null,
    archived: false,
  };
}

function entry(evidence: Evidence | Evidence[], overrides: Partial<Entry> = {}): Entry {
  return {
    id: "L-core-aaaaaaaaaaaa",
    statement: "Pin the exact command that failed before changing it",
    why: "1 wrong command cost 40 minutes of reruns.",
    kind: "seen",
    class_key: "pin-exact-command",
    severity: "S2",
    evidence: Array.isArray(evidence) ? evidence : [evidence],
    dates: ["2026-12-01"],
    since: null,
    last_verified: null,
    last_evidence_at: "2026-12-01T00:00:00Z",
    state: "candidate",
    owner: "role:core-owner",
    shard: "core",
    cross_refs: [],
    created_by: "alice",
    author_agent: null,
    source: null,
    attested_at_commit: null,
    promoted: null,
    retired: null,
    supersedes: [],
    legacy: null,
    version: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

const fileEvidence: Evidence = { type: "file", repo: REPO, path: "src.ts", line: 1, observed_at: "2026-12-01T00:00:00Z" };
const commandEvidence: Evidence = { type: "command", repo: REPO, command: "bun test", exit_code: 1, observed_at: "2026-12-01T00:00:00Z" };

test("file evidence needs an existing repository-relative path and a non-negative line", () => {
  const missing = validateEntry(entry({ ...fileEvidence, path: "nope.ts" }), ctx());
  expect(missing.some((item) => item.code === "evidence.ref_missing")).toBe(true);
  const noLine = validateEntry(entry({ ...fileEvidence, line: null }), ctx());
  expect(noLine.some((item) => item.code === "evidence.ref_missing")).toBe(true);
  const outside = validateEntry(entry({ ...fileEvidence, path: "../src.ts" }), ctx());
  expect(outside.some((item) => item.code === "evidence.ref_missing")).toBe(true);
  expect(validateEntry(entry(fileEvidence), ctx())).toEqual([]);
});

test("command evidence is self-reported and must be pinned by commit, file, check, or PR", () => {
  const unpinned = validateEntry(entry(commandEvidence), ctx());
  expect(unpinned.some((item) => item.code === "evidence.unpinned")).toBe(true);
  const pinned = validateEntry(entry(commandEvidence, { evidence: [commandEvidence, fileEvidence] }), ctx());
  expect(pinned.some((item) => item.code === "evidence.unpinned")).toBe(false);
});

test("source is session:<id> only", () => {
  const invalid = validateEntry(entry(fileEvidence, { source: "agent:alice" }), ctx());
  expect(invalid.some((item) => item.code === "source.invalid")).toBe(true);
  const upper = validateEntry(entry(fileEvidence, { source: "session:2026T-Z" }), ctx());
  expect(upper.some((item) => item.code === "source.invalid")).toBe(true);
  expect(validateEntry(entry(fileEvidence, { source: "session:20261211t000000z-0ec4" }), ctx())).toEqual([]);
});

test("source and file/command evidence survive parse and serialize", () => {
  const raw = {
    id: "L-core-aaaaaaaaaaaa",
    statement: "Pin the exact command that failed before changing it",
    why: "1 wrong command cost 40 minutes of reruns.",
    kind: "seen",
    class_key: "pin-exact-command",
    severity: "S2",
    evidence: [
      { type: "file", repo: REPO, path: "src.ts", line: 3, observed_at: "2026-12-01T00:00:00Z" },
      { type: "command", repo: REPO, command: "bun test", exit_code: 1, observed_at: "2026-12-01T00:00:00Z" },
    ],
    dates: ["2026-12-01"],
    last_evidence_at: "2026-12-01T00:00:00Z",
    state: "candidate",
    owner: "role:core-owner",
    shard: "core",
    created_by: "alice",
    source: "session:20261211t000000z-0ec4",
    version: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
  const parsed = parseEntry(raw, "test", () => {});
  expect(parsed).not.toBeNull();
  const lines = serializeEntry(parsed as Entry);
  const list = parseYaml(lines.join("\n")) as Record<string, unknown>[];
  const roundtrip = parseEntry(list[0], "roundtrip", () => {});
  expect(roundtrip?.source).toBe("session:20261211t000000z-0ec4");
  expect(roundtrip?.evidence[0]?.path).toBe("src.ts");
  expect(roundtrip?.evidence[0]?.line).toBe(3);
  expect(roundtrip?.evidence[1]?.command).toBe("bun test");
  expect(roundtrip?.evidence[1]?.exit_code).toBe(1);
});

test("verify counts command evidence as self-reported and never calls the network for it", async () => {
  const calls: string[] = [];
  const transport: GitHubTransport = {
    get: async (path: string) => {
      calls.push(path);
      return { status: 404, body: null };
    },
  };
  const promoted = entry([commandEvidence, fileEvidence], {
    state: "promoted",
    promoted: {
      rule_id: "R-core-0101",
      at: "2026-12-02T00:00:00Z",
      by: "alice",
      review_basis: "second-party",
      reviewed_by: "bob",
      verified_by: null,
      pr: null,
    },
  });
  const report = await verifyPromotedEntries([promoted], { repo: REPO, defaultBranch: "main", transport });
  expect(report.checked).toBe(1);
  expect(report.self_reported).toBe(1);
  expect(calls.some((path) => path.includes("/commits/"))).toBe(false);
  expect(report.failures.length).toBe(0);
});
