import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultConfig, serializeConfig, type TickConfig } from "../src/config";
import type {
  CheckEvent,
  CommitEvent,
  CompareEvent,
  IssueEvent,
  PullEvent,
  ReleaseEvent,
  RunEvent,
  ScannerInput,
} from "../src/tick/model";
import { classifyPulls, scanFixReleases, scanRedOnMain, scanRepeatFixes, scanReverts } from "../src/tick/scan";
import { applyProposals, applyProposalsIsolated, chooseShard, planProposals } from "../src/tick/plan";
import { contentEntryId, evidenceIdentity } from "../src/ledger/ids";
import { emptyEntry } from "../src/ledger/model";
import { violation } from "../src/ledger/messages";
import { hasCostMarker } from "../src/ledger/evidence";
import { runTick } from "../src/tick/run";
import { TickApiError, type TickReader } from "../src/tick/github";
import type { CandidateIssue, IssueTracker } from "../src/tick/issues";

const FROM = Date.parse("2026-12-01T00:00:00Z");
const TO = Date.parse("2026-12-10T00:00:00Z");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function tickConfig(overrides: Partial<TickConfig> = {}): TickConfig {
  return { ...defaultConfig("acme/app").tick, ...overrides };
}

function input(overrides: Partial<ScannerInput> = {}): ScannerInput {
  return {
    repo: "acme/app",
    window: { from: FROM, to: TO },
    config: tickConfig(),
    defaultBranch: "main",
    requiredWorkflows: ["ci"],
    commits: [],
    pulls: [],
    lookbackPulls: [],
    issues: [],
    releases: [],
    runs: [],
    checks: [],
    filesByPr: new Map(),
    compares: [],
    issuesReadable: true,
    ...overrides,
  };
}

function pull(overrides: Partial<PullEvent> = {}): PullEvent {
  return {
    number: 1,
    title: "feat: add a queue",
    body: "",
    mergedAt: "2026-12-05T00:00:00Z",
    mergeCommitSha: SHA_A,
    headSha: SHA_B,
    headRef: "feat/queue",
    baseRef: "main",
    author: "alice",
    labels: [],
    url: "https://github.com/acme/app/pull/1",
    ...overrides,
  };
}

function issue(overrides: Partial<IssueEvent> = {}): IssueEvent {
  return {
    number: 42,
    title: "queue drops messages",
    body: "",
    state: "open",
    updatedAt: "2026-12-06T00:00:00Z",
    labels: ["bug"],
    url: "https://github.com/acme/app/issues/42",
    ...overrides,
  };
}

function run(overrides: Partial<RunEvent> = {}): RunEvent {
  return {
    id: "100",
    name: "ci",
    event: "push",
    branch: "main",
    sha: SHA_A,
    status: "completed",
    conclusion: "failure",
    at: "2026-12-09T00:00:00Z",
    url: "https://github.com/acme/app/actions/runs/100",
    failedJob: null,
    failedStep: null,
    ...overrides,
  };
}

function release(overrides: Partial<ReleaseEvent> = {}): ReleaseEvent {
  return {
    id: "1",
    tag: "v1.0.0",
    at: "2026-12-05T00:00:00Z",
    sha: SHA_A,
    draft: false,
    prerelease: false,
    body: "",
    url: "https://github.com/acme/app/releases/tag/v1.0.0",
    ...overrides,
  };
}

function commit(overrides: Partial<CommitEvent> = {}): CommitEvent {
  return { sha: SHA_A, at: "2026-12-05T00:00:00Z", message: "feat: add queue", author: "alice", ...overrides };
}

describe("S1 revert", () => {
  test("a revert PR that names the original commit is one S2 candidate", () => {
    const finding = scanReverts(
      input({
        pulls: [pull({ number: 9, title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.` })],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key).toBe(`revert-${SHA_A}`);
    expect(finding[0]?.severity).toBe("S2");
    expect(finding[0]?.why).toMatch(/\d/);
    expect(finding[0]?.evidence.some((item) => item.type === "pr" && item.number === 9)).toBe(true);
  });

  test("a revert of a released commit is S1", () => {
    const finding = scanReverts(
      input({
        pulls: [pull({ title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.` })],
        releases: [release({ sha: SHA_A })],
      }),
    );
    expect(finding[0]?.severity).toBe("S1");
    expect(finding[0]?.evidence.some((item) => item.type === "release")).toBe(true);
  });

  test("a normal PR is not a finding", () => {
    expect(scanReverts(input({ pulls: [pull()] }))).toHaveLength(0);
  });

  test("the window boundary is inclusive at from and exclusive after to", () => {
    const atFrom = scanReverts(
      input({ pulls: [pull({ title: 'Revert "x"', body: `This reverts commit ${SHA_A}.`, mergedAt: new Date(FROM).toISOString() })] }),
    );
    const afterTo = scanReverts(
      input({ pulls: [pull({ title: 'Revert "y"', body: `This reverts commit ${SHA_B}.`, mergedAt: new Date(TO + 1).toISOString() })] }),
    );
    expect(atFrom).toHaveLength(1);
    expect(afterTo).toHaveLength(0);
  });

  test("two reverts of the same commit collapse into one class_key", () => {
    const finding = scanReverts(
      input({
        pulls: [
          pull({ number: 9, title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.` }),
          pull({ number: 10, title: 'Revert "add queue again"', body: `This reverts commit ${SHA_A}.` }),
        ],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.evidence.filter((item) => item.type === "pr")).toHaveLength(2);
  });
});

describe("S2 repeat-fix", () => {
  test("an issue fixed by two PRs is one S2 candidate", () => {
    const finding = scanRepeatFixes(
      input({
        pulls: [pull({ number: 10, body: "Fixes #42" })],
        lookbackPulls: [
          pull({ number: 8, body: "Closes #42", mergedAt: "2026-11-20T00:00:00Z" }),
          pull({ number: 10, body: "Fixes #42" }),
        ],
        issues: [issue()],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key).toBe("repeat-issue-42");
    expect(finding[0]?.severity).toBe("S2");
    expect(finding[0]?.evidence.some((item) => item.type === "issue" && item.number === 42)).toBe(true);
  });

  test("three fixes inside seven days escalate to S1", () => {
    const finding = scanRepeatFixes(
      input({
        pulls: [pull({ number: 10, body: "Fixes #42", mergedAt: "2026-12-08T00:00:00Z" })],
        lookbackPulls: [
          pull({ number: 8, body: "Closes #42", mergedAt: "2026-12-04T00:00:00Z" }),
          pull({ number: 9, body: "Fixes #42", mergedAt: "2026-12-06T00:00:00Z" }),
          pull({ number: 10, body: "Fixes #42", mergedAt: "2026-12-08T00:00:00Z" }),
        ],
        issues: [issue()],
      }),
    );
    expect(finding[0]?.severity).toBe("S1");
  });

  test("one closing PR is not a repeat", () => {
    const finding = scanRepeatFixes(
      input({
        pulls: [pull({ number: 10, body: "Fixes #42" })],
        lookbackPulls: [pull({ number: 10, body: "Fixes #42" })],
        issues: [issue()],
      }),
    );
    expect(finding).toHaveLength(0);
  });

  test("the repeat lookback boundary includes exactly repeat_window_days and excludes older PRs", () => {
    const inside = scanRepeatFixes(
      input({
        pulls: [pull({ number: 10, body: "Fixes #42" })],
        lookbackPulls: [
          pull({ number: 9, body: "Closes #42", mergedAt: new Date(TO - 30 * 86_400_000).toISOString() }),
          pull({ number: 10, body: "Fixes #42" }),
        ],
        issues: [issue()],
      }),
    );
    const outside = scanRepeatFixes(
      input({
        pulls: [pull({ number: 10, body: "Fixes #42" })],
        lookbackPulls: [
          pull({ number: 9, body: "Closes #42", mergedAt: new Date(TO - 30 * 86_400_000 - 1).toISOString() }),
          pull({ number: 10, body: "Fixes #42" }),
        ],
        issues: [issue()],
      }),
    );
    expect(inside).toHaveLength(1);
    expect(outside).toHaveLength(0);
  });
});

describe("S3 red-on-main", () => {
  test("a failed run on main is an S2 candidate", () => {
    const finding = scanRedOnMain(input({ runs: [run()] }));
    expect(finding).toHaveLength(1);
    expect(finding[0]?.severity).toBe("S2");
    expect(finding[0]?.class_key.startsWith("red-ci-")).toBe(true);
    expect(finding[0]?.detail.on_main).toBe(true);
  });

  test("a cancelled run with no later green on the same SHA is unverified, not red", () => {
    const finding = scanRedOnMain(input({ runs: [run({ conclusion: "cancelled" })] }));
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key.startsWith("unverified-ci-")).toBe(true);
    expect(finding[0]?.statement).toContain("never verified");
    expect(finding[0]?.severity).toBe("S3");
    expect(finding[0]?.detail.kind).toBe("unverified");
  });

  test("a cancelled run followed by a green run on the same SHA produces no candidate", () => {
    const finding = scanRedOnMain(
      input({
        runs: [
          run({ id: "200", conclusion: "cancelled", at: "2026-12-09T00:00:00Z" }),
          run({ id: "201", conclusion: "success", at: "2026-12-09T00:10:00Z" }),
        ],
      }),
    );
    expect(finding).toHaveLength(0);
  });

  test("a cancelled run followed by a green run on a different SHA is still unverified", () => {
    const finding = scanRedOnMain(
      input({
        runs: [
          run({ id: "200", conclusion: "cancelled", sha: SHA_A, at: "2026-12-09T00:00:00Z" }),
          run({ id: "201", conclusion: "success", sha: SHA_B, at: "2026-12-09T00:10:00Z" }),
        ],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key.startsWith("unverified-")).toBe(true);
  });

  test("a failure is red, not unverified", () => {
    const finding = scanRedOnMain(input({ runs: [run({ conclusion: "failure" })] }));
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key.startsWith("red-")).toBe(true);
    expect(finding[0]?.detail.kind).toBe("red");
  });

  test("an issue that names the run claims the red and suppresses the candidate", () => {
    const finding = scanRedOnMain(
      input({
        runs: [run()],
        issues: [issue({ title: "ci is red", body: "see https://github.com/acme/app/actions/runs/100" })],
      }),
    );
    expect(finding).toHaveLength(0);
  });

  test("a failed PR check on a merged PR is included; an unmerged branch is not", () => {
    const merged = pull({ number: 7, headRef: "feat/queue" });
    const finding = scanRedOnMain(
      input({
        pulls: [merged],
        runs: [run({ event: "pull_request", branch: "feat/queue", url: "https://github.com/acme/app/actions/runs/200", id: "200" })],
      }),
    );
    const ignored = scanRedOnMain(
      input({
        pulls: [merged],
        runs: [run({ event: "pull_request", branch: "feat/abandoned", url: "https://github.com/acme/app/actions/runs/201", id: "201" })],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.severity).toBe("S3");
    expect(ignored).toHaveLength(0);
  });

  test("red older than 24h on main escalates to S1", () => {
    const finding = scanRedOnMain(input({ runs: [run({ at: "2026-12-08T00:00:00Z" })] }));
    expect(finding[0]?.severity).toBe("S1");
  });

  test("when issues are unreadable the scanner fails closed by suppressing candidates", () => {
    expect(scanRedOnMain(input({ runs: [run()], issuesReadable: false }))).toHaveLength(0);
  });
});

describe("S4 fix release", () => {
  test("a fix release inside the window that touches the same file is a candidate", () => {
    const finding = scanFixReleases(
      input({
        releases: [
          release({ id: "1", tag: "v1.0.0", at: "2026-12-05T00:00:00Z", sha: SHA_A }),
          release({ id: "2", tag: "v1.0.1", at: "2026-12-05T12:00:00Z", sha: SHA_B }),
        ],
        compares: [
          { baseSha: SHA_B, headSha: SHA_A, files: ["src/queue.ts"], commits: [] },
          {
            baseSha: SHA_A,
            headSha: SHA_B,
            files: ["src/queue.ts"],
            commits: [commit({ sha: SHA_B, at: "2026-12-05T10:00:00Z", message: "fix: queue crash" })],
          } satisfies CompareEvent,
        ],
      }),
    );
    expect(finding).toHaveLength(1);
    expect(finding[0]?.class_key).toBe("hotfix-v1-0-0-v1-0-1");
    expect(finding[0]?.class_key).toMatch(/^[a-z][a-z0-9-]{2,63}$/);
    expect(finding[0]?.severity).toBe("S2");
  });

  test("a release gap equal to the hotfix window is not a fix release", () => {
    const finding = scanFixReleases(
      input({
        releases: [
          release({ id: "1", tag: "v1.0.0", at: "2026-12-05T00:00:00Z", sha: SHA_A }),
          release({ id: "2", tag: "v1.0.1", at: "2026-12-06T00:00:00Z", sha: SHA_B }),
        ],
        compares: [{ baseSha: SHA_A, headSha: SHA_B, files: ["src/queue.ts"], commits: [] }],
      }),
    );
    expect(finding).toHaveLength(0);
  });

  test("a fix release that touches no shared file is not a candidate", () => {
    const finding = scanFixReleases(
      input({
        releases: [
          release({ id: "1", tag: "v1.0.0", at: "2026-12-05T00:00:00Z", sha: SHA_A }),
          release({ id: "2", tag: "v1.0.1", at: "2026-12-05T12:00:00Z", sha: SHA_B }),
        ],
        compares: [
          { baseSha: SHA_A, headSha: SHA_B, files: ["src/queue.ts"], commits: [commit({ sha: SHA_B, message: "fix: queue" })] },
        ],
      }),
    );
    expect(finding).toHaveLength(0);
  });

  test("a bug-labelled issue escalates the fix release to S1", () => {
    const finding = scanFixReleases(
      input({
        releases: [
          release({ id: "1", tag: "v1.0.0", at: "2026-12-05T00:00:00Z", sha: SHA_A }),
          release({ id: "2", tag: "v1.0.1", at: "2026-12-05T12:00:00Z", sha: SHA_B }),
        ],
        compares: [
          { baseSha: SHA_B, headSha: SHA_A, files: ["src/queue.ts"], commits: [] },
          { baseSha: SHA_A, headSha: SHA_B, files: ["src/queue.ts"], commits: [commit({ sha: SHA_B, message: "fix: queue" })] },
        ],
        pulls: [pull({ number: 11, title: "fix: queue crash", body: "Fixes #42", mergedAt: "2026-12-05T10:00:00Z" })],
        issues: [issue({ labels: ["bug"] })],
      }),
    );
    expect(finding[0]?.severity).toBe("S1");
  });
});

describe("coverage classification", () => {
  test("bot, dependency, docs-only, and reviewed PRs each get exactly one verdict", () => {
    const classifications = classifyPulls(
      input({
        pulls: [
          pull({ number: 1, author: "dependabot[bot]" }),
          pull({ number: 2, labels: ["dependencies"] }),
          pull({ number: 3 }),
          pull({ number: 4 }),
        ],
        filesByPr: new Map([
          [2, ["package.json"]],
          [3, ["docs/readme.md"]],
          [4, ["src/queue.ts"]],
        ]),
      }),
    );
    expect(classifications.map((item) => [item.pr, item.verdict, item.reason])).toEqual([
      [1, "excluded", "bot"],
      [2, "excluded", "dependency"],
      [3, "excluded", "docs_only"],
      [4, "reviewed", null],
    ]);
  });
});

describe("tick idempotency", () => {
  function skeleton(): string {
    const root = mkdtempSync(join(tmpdir(), "ratchet-tick-"));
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

  function fakeReader(): TickReader {
    const calls = { value: 0 };
    return {
      calls: () => calls.value,
      commits: async () => [commit({})],
      pulls: async () => [pull({})],
      issues: async () => [],
      releases: async () => [],
      runs: async () => [run()],
      checks: async () => [] as CheckEvent[],
      compare: async () => ({ baseSha: SHA_A, headSha: SHA_B, files: [], commits: [] }),
      pullFiles: async () => ["src/queue.ts"],
      runsForSha: async () => [run()],
    };
  }

  function snapshotTree(root: string, relative: string): Record<string, string> {
    const dir = join(root, relative);
    if (!existsSync(dir)) return {};
    const files = readdirSync(dir, { recursive: true }) as string[];
    return Object.fromEntries(
      files
        .filter((file) => statSync(join(dir, file)).isFile())
        .map((file) => [file, readFileSync(join(dir, file), "utf8")]),
    );
  }

  function setSessionBudget(root: string, lines: number): void {
    const config = defaultConfig("acme/app");
    config.ledger.budget.session_max_lines = lines;
    writeFileSync(join(root, "ratchet.yaml"), serializeConfig(config));
  }

  function setShardBudget(root: string, lines: number): void {
    const config = defaultConfig("acme/app");
    config.ledger.budget.shard_max_lines = lines;
    writeFileSync(join(root, "ratchet.yaml"), serializeConfig(config));
  }

  function revertReader(): TickReader {
    return {
      ...fakeReader(),
      pulls: async () => [
        pull({ number: 9, title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.` }),
      ],
    };
  }

  function twoRevertReader(): TickReader {
    return {
      ...fakeReader(),
      pulls: async () => [
        pull({ number: 9, title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.`, url: "https://github.com/acme/app/pull/9" }),
        pull({
          number: 10,
          title: 'Revert "add worker"',
          body: `This reverts commit ${SHA_B}.`,
          mergeCommitSha: SHA_B,
          url: "https://github.com/acme/app/pull/10",
        }),
      ],
    };
  }

  test("an unreadable source marks the run partial, names the source, and suppresses dependent signals", async () => {
    const root = skeleton();
    const now = new Date("2026-12-10T01:00:00Z");
    const reader = fakeReader();
    const broken: TickReader = {
      ...reader,
      issues: async () => {
        throw new TickApiError("tick.api_error", "issues endpoint returned 502", true, 502);
      },
    };
    const result = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: true,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now,
      reader: broken,
    });
    expect(result.exitCode).toBe(0);
    expect(result.data.status).toBe("partial");
    expect(result.data.errors).toEqual([
      expect.objectContaining({ source: "issues", code: "tick.api_error", message: expect.stringContaining("502") }),
    ]);
    expect(result.data.findings).toEqual([]);
    const strict = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: true,
      strict: true,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now,
      reader: broken,
    });
    expect(strict.exitCode).toBe(4);
  });

  test("a missing watermark without --since is a data error, not an empty scan", async () => {
    const root = skeleton();
    const result = await runTick({
      root,
      since: null,
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs"],
      dryRun: true,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now: new Date("2026-12-10T01:00:00Z"),
      reader: fakeReader(),
    });
    expect(result.exitCode).toBe(3);
    expect(result.problems[0]?.code).toBe("tick.watermark_missing");
  });

  test("the same window rerun rewrites identical ledger and report bytes", async () => {
    const root = skeleton();
    const now = new Date("2026-12-10T01:00:00Z");
    const options = {
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"] as const,
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: true,
      now,
    };
    const first = await runTick({ ...options, sources: [...options.sources], reader: fakeReader() });
    const shardFirst = readFileSync(join(root, "docs/ledger/shards/verification.yaml"), "utf8");
    const auditFirst = readFileSync(join(root, "docs/ledger/state/audit.jsonl"), "utf8");
    const seenFirst = readFileSync(join(root, "docs/ledger/state/seen-events.jsonl"), "utf8");
    const reportFirst = readFileSync(join(root, "docs/ledger/ticks", `${String(first.data.tick_id)}.json`), "utf8");

    const second = await runTick({ ...options, sources: [...options.sources], reader: fakeReader() });
    const reportSecond = readFileSync(join(root, "docs/ledger/ticks", `${String(second.data.tick_id)}.json`), "utf8");
    expect(reportSecond).toBe(reportFirst);
    expect(readFileSync(join(root, "docs/ledger/shards/verification.yaml"), "utf8")).toBe(shardFirst);
    expect(readFileSync(join(root, "docs/ledger/state/audit.jsonl"), "utf8")).toBe(auditFirst);
    expect(readFileSync(join(root, "docs/ledger/state/seen-events.jsonl"), "utf8")).toBe(seenFirst);
    expect(second.exitCode).toBe(0);
    expect(first.data.stats).toMatchObject({ merged_prs: 1, findings: 1, new_candidates: 1 });
  });

  test("a rejected candidate is skipped while the rest are written", async () => {
    const root = skeleton();
    setSessionBudget(root, 60);
    const result = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now: new Date("2026-12-10T01:00:00Z"),
      reader: revertReader(),
    });
    // A candidate that failed validation is not a success: the loop lost an event.
    expect(result.exitCode).toBe(4);
    expect(result.summary).toContain("warning");
    expect(result.data.stats).toMatchObject({ findings: 2, new_candidates: 2, skipped_candidates: 1 });
    const skipped = result.data.skipped as Array<{ class_key: string; violations: Array<{ code: string }> }>;
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.violations.length).toBeGreaterThan(0);
    const release = readFileSync(join(root, "docs/ledger/shards/release.yaml"), "utf8");
    const verification = readFileSync(join(root, "docs/ledger/shards/verification.yaml"), "utf8");
    expect(release).toContain("entries: []");
    expect(verification).toContain(contentEntryId("verification", "red-ci-failure", evidenceIdentity({ type: "check_run", repo: "acme/app", run_id: "100" })));
    expect(skipped[0]?.class_key).toContain("revert-");
    expect(skipped[0]?.violations[0]?.code).toBe("evidence.url_mismatch");
    const markdown = readFileSync(join(root, "docs/ticks", `${String(result.data.tick_id)}.md`), "utf8");
    expect(markdown).toContain("Warnings");
    expect(markdown).toContain(skipped[0]!.class_key);
  });

  test("when every candidate fails validation the tick writes nothing and exits 4", async () => {
    const root = skeleton();
    // 20 lines fits the empty ledger and nothing else, so every candidate fails.
    setSessionBudget(root, 20);
    const before = snapshotTree(root, "docs");
    const result = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now: new Date("2026-12-10T01:00:00Z"),
      reader: revertReader(),
    });
    expect(result.exitCode).toBe(4);
    expect(result.summary).toContain("all 2 candidates failed validation");
    expect(snapshotTree(root, "docs")).toEqual(before);
  });

  test("a namespaced shard writes into the file index.yaml names", async () => {
    const root = skeleton();
    unlinkSync(join(root, "docs/ledger/shards/verification.yaml"));
    writeFileSync(
      join(root, "docs/ledger/shards/verification-ci.yaml"),
      'schema_version: 1\nshard: verification/ci\nupdated_at: "2026-12-01T00:00:00Z"\nentries: []\n',
    );
    writeFileSync(
      join(root, "docs/ledger/index.yaml"),
      'schema_version: 1\nrepo: acme/app\nupdated_at: "2026-12-01T00:00:00Z"\nshards:\n  - name: release\n    path: shards/release.yaml\n    owner: role:release-owner\n  - name: verification/ci\n    path: shards/verification-ci.yaml\n    owner: role:verification-owner\nowners:\n  - role: role:release-owner\n    handle: alice\n  - role: role:verification-owner\n    handle: alice\n',
    );
    const result = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now: new Date("2026-12-10T01:00:00Z"),
      reader: fakeReader(),
    });
    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(root, "docs/ledger/shards/verification-ci.yaml"), "utf8")).toMatch(/id: L-verification-[0-9a-f]{12}/);
    expect(existsSync(join(root, "docs/ledger/shards/verification.yaml"))).toBe(false);
  });

  test("a shard over budget is a warning and exit 4, not a silent complete", async () => {
    const root = skeleton();
    // One entry fits, two do not: the first is written, the second is dropped by
    // the shard budget.
    setShardBudget(root, 30);
    const result = await runTick({
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"],
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: false,
      now: new Date("2026-12-10T01:00:00Z"),
      reader: twoRevertReader(),
    });
    expect(result.exitCode).toBe(4);
    expect(result.summary).toContain("warning");
    expect(result.data.skipped).toEqual([
      expect.objectContaining({ violations: [expect.objectContaining({ code: "shard.over_budget" })] }),
    ]);
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: "shard.over_budget", codes: ["shard.over_budget"] }),
    ]);
    expect(result.problems.some((problem) => problem.code === "shard.over_budget")).toBe(true);
    const markdown = readFileSync(join(root, "docs/ticks", `${String(result.data.tick_id)}.md`), "utf8");
    expect(markdown).toContain("Warnings");
    expect(markdown).toContain("shard.over_budget");
  });
  test("--issues creates one issue per candidate and does not duplicate on rerun", async () => {
    const root = skeleton();
    const now = new Date("2026-12-10T01:00:00Z");
    const issues: CandidateIssue[] = [];
    let nextNumber = 100;
    const tracker: IssueTracker = {
      calls: () => 0,
      list: async () => issues.map((issue) => ({ ...issue })),
      labels: async () => ["ratchet:candidate", "P0", "P1", "P2"],
      create: async (input) => {
        const issue = { number: nextNumber++, state: "open", title: input.title, body: input.body, labels: input.labels, url: "" };
        issues.push(issue);
        return { number: issue.number, url: issue.url };
      },
      comment: async (number, body) => {
        const issue = issues.find((item) => item.number === number);
        if (issue !== undefined) issue.body += `\n${body}`;
      },
      close: async (number) => {
        const issue = issues.find((item) => item.number === number);
        if (issue !== undefined) issue.state = "closed";
      },
    };
    const options = {
      root,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-10T00:00:00Z",
      sources: ["commits", "prs", "issues", "releases", "checks"] as const,
      dryRun: false,
      strict: false,
      reportDir: "docs/ticks",
      maxApiCalls: 100,
      allowDirty: true,
      now,
      issues: true,
      issueTracker: tracker,
    };
    const reader = { ...twoRevertReader(), runs: async () => [] };
    const dry = await runTick({ ...options, sources: [...options.sources], reader, dryRun: true });
    expect(dry.exitCode).toBe(0);
    expect(dry.data.issues).toEqual({ status: "skipped" });
    expect(issues).toHaveLength(0);

    const first = await runTick({ ...options, sources: [...options.sources], reader });
    expect(first.exitCode).toBe(0);
    expect(first.data.issues).toMatchObject({ status: "synced", created: 2, closed: 0 });
    expect(issues).toHaveLength(2);
    expect(issues.every((issue) => issue.body.includes("<!-- ratchet:candidate:"))).toBe(true);

    const second = await runTick({ ...options, sources: [...options.sources], reader });
    expect(second.exitCode).toBe(0);
    expect(second.data.issues).toMatchObject({ status: "synced", created: 0, closed: 0 });
    expect(issues).toHaveLength(2);
  });
});

describe("proposal planning", () => {
  test("a second event adds evidence instead of creating a duplicate entry", () => {
    const first = scanReverts(input({ pulls: [pull({ title: 'Revert "x"', body: `This reverts commit ${SHA_A}.` })] }));
    const proposals = planProposals(
      first,
      [{ entry: {
        id: "L-release-0001", statement: "s", why: "w", kind: "seen", class_key: first[0]!.class_key,
        severity: "S2", evidence: [], dates: [], since: null, last_verified: null, last_evidence_at: "",
        state: "candidate", owner: "role:release-owner", shard: "release", cross_refs: [], created_by: "alice",
        author_agent: null, source: null, attested_at_commit: null, promoted: null, retired: null, supersedes: [], legacy: null, version: 1, created_at: "", updated_at: "",
      }, shard: "release" }],
      new Set(),
      "T-acme_app-20261210T0000Z",
      { min_distinct_dates: 3, allow_s1_single_event: true },
    );
    expect(proposals[0]?.action).toBe("add_evidence");
    expect(proposals[0]?.entry_id).toBe("L-release-0001");
  });

  test("a new class allocates the next id and writes state=candidate", () => {
    const finding = scanRedOnMain(input({ runs: [run()] }));
    const proposals = planProposals(finding, [], new Set(), "T-acme_app-20261210T0000Z", {
      min_distinct_dates: 3,
      allow_s1_single_event: true,
    });
    const applied = applyProposals(
      proposals,
      new Map([["verification", { schema_version: 1, shard: "verification", updated_at: "", entries: [] }]]),
      [{ name: "verification", owner: "role:verification-owner", handle: "alice" }],
      new Set(),
      "T-acme_app-20261210T0000Z",
      "2026-12-10T00:00:00Z",
      defaultConfig("acme/app").ledger.budget,
    );
    const entry = applied.shardDocs.get("verification")?.entries[0];
    const first = finding[0]?.evidence[0];
    const expected = contentEntryId("verification", finding[0]?.class_key ?? "", first === undefined ? "" : evidenceIdentity(first));
    expect(entry?.id).toBe(expected);
    expect(entry?.id).toMatch(/^L-verification-[0-9a-f]{12}$/);
    expect(entry?.state).toBe("candidate");
    expect(entry?.created_by).toBe("alice");
    expect(applied.events[0]?.action).toBe("add");
  });
});

describe("scanner contracts", () => {
  test("every scanner emits a why the ledger accepts", () => {
    const findings = [
      ...scanReverts(input({ pulls: [pull({ number: 9, title: "Revert \"x\"", body: `This reverts commit ${SHA_A}.` })] })),
      ...scanRepeatFixes(
        input({
          pulls: [pull({ number: 11, body: "Fixes #42" }), pull({ number: 12, body: "Fixes #42", mergeCommitSha: SHA_B })],
          lookbackPulls: [pull({ number: 10, body: "Fixes #42", mergedAt: "2026-11-20T00:00:00Z" })],
        }),
      ),
      ...scanRedOnMain(input({ runs: [run({ conclusion: "cancelled" })] })),
      ...scanRedOnMain(input({ runs: [run()] })),
      ...scanFixReleases(input({ releases: [release({ id: "1", tag: "v1.0.0" }), release({ id: "2", tag: "v1.0.1", at: "2026-12-06T00:00:00Z" })] })),
    ];
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) expect({ key: finding.class_key, cost: hasCostMarker(finding.why) }).toEqual({ key: finding.class_key, cost: true });
  });
});

describe("namespaced shards", () => {
  const shards = [
    { name: "verification/ci", owner: "role:verification-owner", handle: "alice" },
    { name: "verification/release", owner: "role:verification-owner", handle: "alice" },
  ];

  test("a red check lands in the shard that owns its pipeline", () => {
    const red = (check: string) => scanRedOnMain(input({ runs: [run({ name: check })] }))[0]!;
    expect(chooseShard(red("reviewed-head"), shards)?.name).toBe("verification/ci");
    expect(chooseShard(red("publish @acme/cli"), shards)?.name).toBe("verification/release");
    expect(chooseShard(red("verify exact SHA"), shards)?.name).toBe("verification/release");
  });

  test("candidates fill sibling shards by remaining bytes", () => {
    const findings = scanRedOnMain(input({ runs: [run({ name: "ci" }), run({ id: "101", name: "test", url: "https://github.com/acme/app/actions/runs/101" })] }));
    expect(findings).toHaveLength(2);
    const proposals = planProposals(findings, [], new Set(), "T-acme_app-20261210T0000Z", {
      min_distinct_dates: 3,
      allow_s1_single_event: true,
    });
    const siblingShards = [
      { name: "verification/ci", owner: "role:verification-owner", handle: "alice" },
      { name: "verification/ci-2", owner: "role:verification-owner", handle: "alice" },
    ];
    const history = emptyEntry("L-verification-0001", "verification/ci-2", "role:verification-owner");
    const docs = new Map([
      ["verification/ci", { schema_version: 1 as const, shard: "verification/ci", updated_at: "", entries: [] }],
      ["verification/ci-2", { schema_version: 1 as const, shard: "verification/ci-2", updated_at: "", entries: [history] }],
    ]);
    const applied = applyProposals(
      proposals,
      docs,
      siblingShards,
      new Set([history.id]),
      "T-acme_app-20261210T0000Z",
      "2026-12-10T00:00:00Z",
      defaultConfig("acme/app").ledger.budget,
    );
    expect(applied.applied).toHaveLength(2);
    expect(applied.shardDocs.get("verification/ci")?.entries).toHaveLength(1);
    expect(applied.shardDocs.get("verification/ci-2")?.entries).toHaveLength(2);
  });

  test("a namespaced shard keeps the entry id prefix of its first segment", () => {
    const firstEvent = evidenceIdentity({ type: "pr", repo: "acme/app", number: 9 });
    const id = contentEntryId("verification/ci", "revert", firstEvent);
    expect(id).toMatch(/^L-verification-[0-9a-f]{12}$/);
    // The id prefix is the first shard segment, so namespaced shards share it by design.
    expect(contentEntryId("verification/release", "revert", firstEvent)).toBe(id);
    // A different event or class_key is a different id, so two writers cannot collide.
    expect(contentEntryId("verification/ci", "revert", evidenceIdentity({ type: "pr", repo: "acme/app", number: 10 }))).not.toBe(id);
    expect(contentEntryId("verification/ci", "hotfix", firstEvent)).not.toBe(id);
  });
});

describe("candidate isolation", () => {
  test("a rejected proposal is skipped while the others are kept", () => {
    const s1 = scanReverts(
      input({ pulls: [pull({ number: 9, title: 'Revert "add queue"', body: `This reverts commit ${SHA_A}.` })] }),
    );
    const s3 = scanRedOnMain(input({ runs: [run()] }));
    const proposals = planProposals([...s1, ...s3], [], new Set(), "T-acme_app-20261210T0000Z", {
      min_distinct_dates: 3,
      allow_s1_single_event: true,
    });
    const docs = new Map([
      ["release", { schema_version: 1 as const, shard: "release", updated_at: "", entries: [] }],
      ["verification", { schema_version: 1 as const, shard: "verification", updated_at: "", entries: [] }],
    ]);
    const shards = [
      { name: "release", owner: "role:release-owner", handle: "alice" },
      { name: "verification", owner: "role:verification-owner", handle: "alice" },
    ];
    const rejectedFirst = s1[0]?.evidence[0];
    const rejectedReleaseId = contentEntryId("release", s1[0]?.class_key ?? "", rejectedFirst === undefined ? "" : evidenceIdentity(rejectedFirst));
    const isolated = applyProposalsIsolated(
      proposals,
      docs,
      shards,
      new Set(),
      "T-acme_app-20261210T0000Z",
      "2026-12-10T00:00:00Z",
      defaultConfig("acme/app").ledger.budget,
      (candidate) =>
        (candidate.shardDocs.get("release")?.entries.length ?? 0) > 0
          ? [
              violation("schema.invalid", "release candidate rejected", {
                path: "docs/ledger/shards/release.yaml",
                entryId: rejectedReleaseId,
              }),
            ]
          : [],
    );
    expect(isolated.skipped).toHaveLength(1);
    expect(isolated.skipped[0]?.proposal.finding.class_key).toBe(s1[0]?.class_key);
    expect(isolated.skipped[0]?.entry_id).toBe(rejectedReleaseId);
    expect(isolated.result.shardDocs.get("release")?.entries).toHaveLength(0);
    expect(isolated.result.shardDocs.get("verification")?.entries).toHaveLength(1);
    expect(isolated.result.events.map((event) => event.action)).toEqual(["add"]);
  });

  test("kept proposals share one audit sequence without duplicate ids", () => {
    const findings = scanRedOnMain(
      input({
        runs: [
          run(),
          run({
            id: "101",
            name: "release",
            sha: SHA_B,
            url: "https://github.com/acme/app/actions/runs/101",
          }),
        ],
      }),
    );
    expect(findings).toHaveLength(2);
    const proposals = planProposals(findings, [], new Set(), "T-acme_app-20261210T0000Z", {
      min_distinct_dates: 3,
      allow_s1_single_event: true,
    });
    const docs = new Map([
      ["verification", { schema_version: 1 as const, shard: "verification", updated_at: "", entries: [] }],
    ]);
    const isolated = applyProposalsIsolated(
      proposals,
      docs,
      [{ name: "verification", owner: "role:verification-owner", handle: "alice" }],
      new Set(),
      "T-acme_app-20261210T0000Z",
      "2026-12-10T00:00:00Z",
      defaultConfig("acme/app").ledger.budget,
      () => [],
    );
    expect(isolated.skipped).toHaveLength(0);
    const ids = isolated.result.events.map((event) => event.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id.endsWith("-01") || id.endsWith("-02"))).toBe(true);
    expect(isolated.result.shardDocs.get("verification")?.entries).toHaveLength(2);
  });
});
