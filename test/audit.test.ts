import { describe, expect, test } from "bun:test";
import {
  guardTests,
  ledgerSize,
  promotionRate,
  redOnMain,
  reviewBasisCounts,
  releaseSatisfaction,
  tickCoverage,
  type EntryFact,
  type GuardFact,
  type ReleaseFact,
  type RuleFact,
  type RunFact,
} from "../src/audit/metrics";
import { resolvePeriod } from "../src/audit/run";

const NOW = new Date("2026-12-10T00:00:00Z");

function release(tag: string, sha: string, overrides: Partial<ReleaseFact> = {}): ReleaseFact {
  return { tag, sha, at: "2026-12-01T00:00:00Z", draft: false, prerelease: false, breakGlass: false, ...overrides };
}

describe("release satisfaction", () => {
  test("counts only completions on the exact tag SHA and warns below target", () => {
    const releases = [release("v1.0.2", "c".repeat(40)), release("v1.0.1", "b".repeat(40)), release("v1.0.0", "a".repeat(40))];
    const green = new Map<string, boolean | null>([
      ["c".repeat(40), true],
      ["b".repeat(40), true],
      ["a".repeat(40), false],
    ]);
    const metric = releaseSatisfaction(releases, green, 1, 10);
    expect(metric.numerator).toBe(2);
    expect(metric.denominator).toBe(3);
    expect(metric.value).toBeCloseTo(2 / 3, 6);
    expect(metric.status).toBe("warn");
    expect(metric.detail.missing).toEqual(["v1.0.0"]);
  });

  test("break-glass releases are listed but excluded from the denominator", () => {
    const releases = [release("v1.0.1", "b".repeat(40), { breakGlass: true }), release("v1.0.0", "a".repeat(40))];
    const metric = releaseSatisfaction(releases, new Map([["b".repeat(40), false], ["a".repeat(40), true]]), 1, 10);
    expect(metric.numerator).toBe(1);
    expect(metric.denominator).toBe(1);
    expect(metric.detail.break_glass).toBe(1);
    expect(metric.status).toBe("ok");
  });

  test("a missing green lookup is unknown, never 0%", () => {
    const metric = releaseSatisfaction([release("v1.0.0", "a".repeat(40))], new Map(), 1, 10);
    expect(metric.value).toBeNull();
    expect(metric.status).toBe("unknown");
  });

  test("no releases is n/a, not 0%", () => {
    const metric = releaseSatisfaction([], new Map(), 1, 10);
    expect(metric.status).toBe("n/a");
    expect(metric.value).toBeNull();
  });
});

describe("red on main", () => {
  test("open stock and median resolution time come from the same run list", () => {
    const runs: RunFact[] = [
      { name: "ci", conclusion: "failure", at: "2026-12-01T00:00:00Z", branch: "main", event: "push" },
      { name: "ci", conclusion: "success", at: "2026-12-01T02:00:00Z", branch: "main", event: "push" },
      { name: "release-gate", conclusion: "failure", at: "2026-12-09T00:00:00Z", branch: "main", event: "workflow_dispatch" },
    ];
    const metric = redOnMain(runs, "main");
    expect(metric.value).toBe(1);
    expect(metric.detail.open).toBe(1);
    expect(metric.detail.half_life_hours).toBe(2);
    expect(metric.detail.per_workflow).toEqual([
      expect.objectContaining({ workflow: "ci", status: "green" }),
      expect.objectContaining({ workflow: "release-gate", status: "open" }),
    ]);
  });

  test("cancelled runs are part of red stock, and other branches are ignored", () => {
    const runs: RunFact[] = [
      { name: "ci", conclusion: "cancelled", at: "2026-12-09T00:00:00Z", branch: "main", event: "push" },
      { name: "ci", conclusion: "failure", at: "2026-12-09T01:00:00Z", branch: "feat/x", event: "pull_request" },
    ];
    const metric = redOnMain(runs, "main");
    expect(metric.value).toBe(1);
    expect(metric.detail.resolved_episodes).toBe(0);
    expect(metric.detail.half_life_hours).toBeNull();
  });

  test("a run that is green at the end of the window is not open", () => {
    const runs: RunFact[] = [
      { name: "ci", conclusion: "success", at: "2026-12-09T00:00:00Z", branch: "main", event: "push" },
    ];
    expect(redOnMain(runs, "main").value).toBe(0);
  });
});

describe("tick coverage", () => {
  test("coverage and p95 lag use the first tick that classified each PR", () => {
    const pulls = [
      { number: 1, mergedAt: "2026-12-01T00:00:00Z" },
      { number: 2, mergedAt: "2026-12-02T00:00:00Z" },
      { number: 3, mergedAt: "2026-12-03T00:00:00Z" },
    ];
    const ticks = [
      { tickId: "T-1", windowTo: "2026-12-01T10:00:00Z", classifications: [1] },
      { tickId: "T-2", windowTo: "2026-12-02T20:00:00Z", classifications: [2] },
    ];
    const metric = tickCoverage(pulls, ticks, 1);
    expect(metric.numerator).toBe(2);
    expect(metric.denominator).toBe(3);
    expect(metric.status).toBe("warn");
    expect(metric.detail.lag_p95_hours).toBe(20);
    expect(metric.detail.uncovered).toEqual([3]);
  });

  test("a tick whose window ends before the merge cannot claim the PR", () => {
    const metric = tickCoverage(
      [{ number: 1, mergedAt: "2026-12-05T00:00:00Z" }],
      [{ tickId: "T-old", windowTo: "2026-12-04T00:00:00Z", classifications: [1] }],
      1,
    );
    expect(metric.numerator).toBe(0);
  });

  test("no merged PRs is n/a", () => {
    expect(tickCoverage([], [], 1).status).toBe("n/a");
  });
});

describe("promotion and ledger size", () => {
  const entries: EntryFact[] = [
    { id: "L-1", state: "promoted", createdAt: "2026-12-01T00:00:00Z", promotedAt: "2026-12-02T00:00:00Z" },
    { id: "L-2", state: "candidate", createdAt: "2026-12-03T00:00:00Z", promotedAt: null },
    { id: "L-3", state: "candidate", createdAt: "2026-11-01T00:00:00Z", promotedAt: null },
  ];

  test("promotion rate is promoted / created inside the period", () => {
    const metric = promotionRate(entries, Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-10T00:00:00Z"));
    expect(metric.numerator).toBe(1);
    expect(metric.denominator).toBe(2);
    expect(metric.value).toBe(0.5);
  });

  test("no new candidates is n/a", () => {
    const metric = promotionRate(entries, Date.parse("2026-10-01T00:00:00Z"), Date.parse("2026-10-10T00:00:00Z"));
    expect(metric.status).toBe("n/a");
    expect(metric.value).toBeNull();
  });

  test("ledger size compares the worst-case session and the largest shard to budget", () => {
    const under = ledgerSize({
      sessionBytes: 12_000,
      sessionLines: 300,
      budgetBytes: 24_576,
      budgetLines: 450,
      shardStats: [{ path: "docs/ledger/shards/a.yaml", shard: "a", lines: 100, bytes: 4000, entries: 10 }],
      rulesLines: 50,
      rulesBudget: 200,
    });
    expect(under.status).toBe("ok");
    const over = ledgerSize({
      sessionBytes: 30_000,
      sessionLines: 500,
      budgetBytes: 24_576,
      budgetLines: 450,
      shardStats: [{ path: "docs/ledger/shards/a.yaml", shard: "a", lines: 160, bytes: 9000, entries: 40 }],
      rulesLines: 250,
      rulesBudget: 200,
    });
    expect(over.status).toBe("warn");
  });
});

describe("review basis counts", () => {
  const rules: RuleFact[] = [
    { id: "R-1", status: "active", mechanizable: true, guardIds: [], reviewBasis: "second-party" },
    { id: "R-2", status: "active", mechanizable: false, guardIds: [], reviewBasis: "agent" },
    { id: "R-3", status: "active", mechanizable: false, guardIds: [], reviewBasis: "self" },
    { id: "R-4", status: "retired", mechanizable: false, guardIds: [], reviewBasis: "self" },
  ];

  test("counts active rules by basis and ignores retired ones", () => {
    const metric = reviewBasisCounts(rules);
    expect(metric.value).toBe(3);
    expect(metric.numerator).toBe(1);
    expect(metric.denominator).toBe(3);
    expect(metric.detail).toMatchObject({ active_rules: 3, second_party: 1, agent: 1, self: 1 });
  });

  test("no active rules is n/a", () => {
    expect(reviewBasisCounts([]).status).toBe("n/a");
  });
});

describe("guard tests", () => {
  const rules: RuleFact[] = [
    { id: "R-1", status: "active", mechanizable: true, guardIds: ["G-1"], reviewBasis: "second-party" },
    { id: "R-2", status: "active", mechanizable: true, guardIds: [], reviewBasis: "agent" },
    { id: "R-3", status: "active", mechanizable: false, guardIds: [], reviewBasis: "self" },
  ];
  const guards: GuardFact[] = [
    { id: "G-1", status: "active" },
    { id: "G-2", status: "retired" },
  ];

  test("counts active guards and coverage of mechanizable rules", () => {
    const metric = guardTests(rules, guards, 0.3);
    expect(metric.value).toBe(1);
    expect(metric.detail.mechanizable_rules).toBe(2);
    expect(metric.detail.coverage_ratio).toBe(0.5);
    expect(metric.status).toBe("ok");
  });

  test("a quarantined guard does not count", () => {
    const metric = guardTests(rules, [{ id: "G-1", status: "quarantined" }], 0.3);
    expect(metric.value).toBe(0);
    expect(metric.status).toBe("warn");
  });

  test("no mechanizable rules is n/a", () => {
    expect(guardTests([], [], 0.3).status).toBe("n/a");
  });
});

describe("audit period", () => {
  test("a quarter starts on its first day and ends at today", () => {
    const period = resolvePeriod("2026-Q4", null, null, NOW);
    expect(period.fromMs).toBe(Date.parse("2026-10-01T00:00:00Z"));
    expect(period.toMs).toBe(NOW.getTime());
  });

  test("a past quarter ends on its last day", () => {
    const period = resolvePeriod("2026-Q1", null, null, NOW);
    expect(period.fromMs).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(period.toMs).toBe(Date.parse("2026-03-31T23:59:59.999Z"));
  });
});
