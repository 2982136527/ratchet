import type { ShardStat } from "../ledger/lint";

export type MetricStatus = "ok" | "warn" | "unknown" | "n/a";

export interface AuditMetric {
  id: string;
  value: number | null;
  unit: "ratio" | "count" | "bytes" | "hours";
  numerator: number | null;
  denominator: number | null;
  status: MetricStatus;
  detail: Record<string, unknown>;
  sources: string[];
}

export interface ReleaseFact {
  tag: string;
  sha: string;
  at: string;
  draft: boolean;
  prerelease: boolean;
  breakGlass: boolean;
}

export interface PullFact {
  number: number;
  mergedAt: string;
}

export interface TickFact {
  tickId: string;
  windowTo: string;
  classifications: number[];
}

export interface RunFact {
  name: string;
  conclusion: string;
  at: string;
  branch: string;
  event: string;
}

export interface EntryFact {
  id: string;
  state: string;
  createdAt: string;
  promotedAt: string | null;
}

export interface RuleFact {
  id: string;
  status: string;
  mechanizable: boolean;
  guardIds: string[];
  reviewBasis: string;
}

export interface GuardFact {
  id: string;
  status: string;
}

export interface LedgerFact {
  sessionBytes: number;
  sessionLines: number;
  budgetBytes: number;
  budgetLines: number;
  shardStats: ShardStat[];
  rulesLines: number;
  rulesBudget: number;
}

const RED = new Set(["failure", "timed_out", "cancelled"]);

function ratio(value: number | null, numerator: number, denominator: number): number | null {
  return value === null ? null : numerator / denominator;
}

export function releaseSatisfaction(
  releases: ReleaseFact[],
  green: Map<string, boolean | null>,
  target: number,
  limit: number,
): AuditMetric {
  const recent = releases.filter((release) => !release.draft && !release.prerelease).slice(0, limit);
  const counted = recent.filter((release) => !release.breakGlass);
  if (counted.length === 0) {
    return {
      id: "release_satisfaction",
      value: null,
      unit: "ratio",
      numerator: 0,
      denominator: 0,
      status: "n/a",
      detail: { releases: recent.length, break_glass: recent.length - counted.length },
      sources: ["github.releases", "github.actions", "ledger.break_glass"],
    };
  }
  const unknown = counted.filter((release) => green.get(release.sha) === null || green.get(release.sha) === undefined);
  if (unknown.length > 0) {
    return {
      id: "release_satisfaction",
      value: null,
      unit: "ratio",
      numerator: null,
      denominator: counted.length,
      status: "unknown",
      detail: {
        releases: recent.length,
        break_glass: recent.length - counted.length,
        unknown_tags: unknown.map((release) => release.tag),
      },
      sources: ["github.releases", "github.actions", "ledger.break_glass"],
    };
  }
  const numerator = counted.filter((release) => green.get(release.sha) === true).length;
  const value = ratio(numerator / counted.length, numerator, counted.length);
  return {
    id: "release_satisfaction",
    value,
    unit: "ratio",
    numerator,
    denominator: counted.length,
    status: numerator / counted.length >= target ? "ok" : "warn",
    detail: {
      releases: recent.length,
      break_glass: recent.length - counted.length,
      missing: counted.filter((release) => green.get(release.sha) !== true).map((release) => release.tag),
      target,
    },
    sources: ["github.releases", "github.actions", "ledger.break_glass"],
  };
}

export function redOnMain(runs: RunFact[], branch: string): AuditMetric {
  const byName = new Map<string, RunFact[]>();
  for (const run of runs) {
    if (run.branch !== branch) continue;
    const list = byName.get(run.name) ?? [];
    list.push(run);
    byName.set(run.name, list);
  }
  let open = 0;
  const resolved: number[] = [];
  const workflows: Array<Record<string, unknown>> = [];
  for (const [name, list] of [...byName.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const ordered = list.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    let redStart: number | null = null;
    let last: RunFact | undefined;
    for (const run of ordered) {
      last = run;
      if (RED.has(run.conclusion)) {
        if (redStart === null) redStart = Date.parse(run.at);
      } else if (run.conclusion === "success" && redStart !== null) {
        resolved.push(Date.parse(run.at) - redStart);
        redStart = null;
      }
    }
    const isOpen = last !== undefined && RED.has(last.conclusion);
    if (isOpen) open += 1;
    workflows.push({
      workflow: name,
      status: isOpen ? "open" : "green",
      last_conclusion: last?.conclusion ?? null,
      last_at: last?.at ?? null,
      red_since: isOpen && redStart !== null ? new Date(redStart).toISOString() : null,
    });
  }
  resolved.sort((left, right) => left - right);
  const median = resolved.length === 0 ? null : resolved[Math.floor(resolved.length / 2)] ?? null;
  return {
    id: "red_on_main",
    value: open,
    unit: "count",
    numerator: open,
    denominator: byName.size,
    status: "ok",
    detail: {
      open,
      workflows: byName.size,
      resolved_episodes: resolved.length,
      half_life_hours: median === null ? null : Number((median / 3_600_000).toFixed(2)),
      per_workflow: workflows,
    },
    sources: ["github.actions"],
  };
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

export function tickCoverage(pulls: PullFact[], ticks: TickFact[], target: number): AuditMetric {
  if (pulls.length === 0) {
    return {
      id: "tick_coverage",
      value: null,
      unit: "ratio",
      numerator: 0,
      denominator: 0,
      status: "n/a",
      detail: { lag_p95_hours: null, uncovered: [] },
      sources: ["ledger.ticks", "github.pulls"],
    };
  }
  const lags: number[] = [];
  const uncovered: number[] = [];
  for (const pull of pulls) {
    const merged = Date.parse(pull.mergedAt);
    let first: number | null = null;
    for (const tick of ticks) {
      if (!tick.classifications.includes(pull.number)) continue;
      const to = Date.parse(tick.windowTo);
      if (!Number.isFinite(to) || to < merged) continue;
      if (first === null || to < first) first = to;
    }
    if (first === null) uncovered.push(pull.number);
    else lags.push((first - merged) / 3_600_000);
  }
  const covered = pulls.length - uncovered.length;
  const value = covered / pulls.length;
  return {
    id: "tick_coverage",
    value,
    unit: "ratio",
    numerator: covered,
    denominator: pulls.length,
    status: value >= target ? "ok" : "warn",
    detail: {
      lag_p95_hours: percentile(lags, 95) === null ? null : Number(percentile(lags, 95)?.toFixed(2)),
      uncovered,
      target,
    },
    sources: ["ledger.ticks", "github.pulls"],
  };
}

export function promotionRate(entries: EntryFact[], fromMs: number, toMs: number): AuditMetric {
  const created = entries.filter((entry) => {
    const at = Date.parse(entry.createdAt);
    return Number.isFinite(at) && at >= fromMs && at <= toMs;
  });
  if (created.length === 0) {
    return {
      id: "promotion_rate",
      value: null,
      unit: "ratio",
      numerator: 0,
      denominator: 0,
      status: "n/a",
      detail: { created: 0, promoted: 0 },
      sources: ["ledger.shards", "ledger.audit"],
    };
  }
  const promoted = created.filter((entry) => {
    if (entry.promotedAt === null) return false;
    const at = Date.parse(entry.promotedAt);
    return Number.isFinite(at) && at >= fromMs && at <= toMs;
  }).length;
  return {
    id: "promotion_rate",
    value: promoted / created.length,
    unit: "ratio",
    numerator: promoted,
    denominator: created.length,
    status: "ok",
    detail: { created: created.length, promoted },
    sources: ["ledger.shards", "ledger.audit"],
  };
}

export function reviewBasisCounts(ruleFacts: RuleFact[]): AuditMetric {
  const active = ruleFacts.filter((rule) => rule.status === "active");
  const counts: Record<string, number> = { "second-party": 0, agent: 0, self: 0 };
  for (const rule of active) counts[rule.reviewBasis] = (counts[rule.reviewBasis] ?? 0) + 1;
  return {
    id: "review_basis",
    value: active.length,
    unit: "count",
    numerator: counts["second-party"] ?? 0,
    denominator: active.length,
    status: active.length === 0 ? "n/a" : "ok",
    detail: {
      active_rules: active.length,
      second_party: counts["second-party"] ?? 0,
      agent: counts.agent ?? 0,
      self: counts.self ?? 0,
    },
    sources: ["ledger.rules"],
  };
}

export function ledgerSize(fact: LedgerFact): AuditMetric {
  const maxShard = fact.shardStats.slice().sort((left, right) => right.lines - left.lines)[0] ?? null;
  const over =
    fact.sessionBytes > fact.budgetBytes ||
    fact.sessionLines > fact.budgetLines ||
    (maxShard !== null && maxShard.lines > 150) ||
    fact.rulesLines > fact.rulesBudget;
  return {
    id: "ledger_size",
    value: fact.sessionBytes,
    unit: "bytes",
    numerator: fact.sessionBytes,
    denominator: fact.budgetBytes,
    status: over ? "warn" : "ok",
    detail: {
      session_lines: fact.sessionLines,
      session_budget_bytes: fact.budgetBytes,
      session_budget_lines: fact.budgetLines,
      max_shard: maxShard?.shard ?? null,
      max_shard_lines: maxShard?.lines ?? 0,
      max_shard_bytes: maxShard?.bytes ?? 0,
      shards: fact.shardStats.length,
      rules_lines: fact.rulesLines,
      rules_budget: fact.rulesBudget,
    },
    sources: ["ledger.shards", "ledger.rules", "AGENTS.md"],
  };
}

export function guardTests(rules: RuleFact[], guards: GuardFact[], target: number): AuditMetric {
  const activeRules = rules.filter((rule) => rule.status === "active");
  const mechanizable = activeRules.filter((rule) => rule.mechanizable);
  const activeGuards = new Set(guards.filter((guard) => guard.status === "active").map((guard) => guard.id));
  let covered = 0;
  for (const rule of mechanizable) {
    if (rule.guardIds.some((id) => activeGuards.has(id))) covered += 1;
  }
  if (mechanizable.length === 0) {
    return {
      id: "guard_tests",
      value: activeGuards.size,
      unit: "count",
      numerator: 0,
      denominator: 0,
      status: "n/a",
      detail: { active_guards: activeGuards.size, total_guards: guards.length, mechanizable_rules: 0, coverage_ratio: null, target },
      sources: ["ledger.rules", "ledger.guards"],
    };
  }
  const coverage = covered / mechanizable.length;
  return {
    id: "guard_tests",
    value: activeGuards.size,
    unit: "count",
    numerator: covered,
    denominator: mechanizable.length,
    status: coverage >= target ? "ok" : "warn",
    detail: {
      active_guards: activeGuards.size,
      total_guards: guards.length,
      mechanizable_rules: mechanizable.length,
      coverage_ratio: Number(coverage.toFixed(4)),
      target,
    },
    sources: ["ledger.rules", "ledger.guards"],
  };
}
