import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { ConfigError, loadConfig, type RatchetConfig } from "../config";
import { parseBreakGlass, type Report } from "../ledger/docs";
import { analyzeLedger, type LedgerSettings, type LedgerSnapshot, type SnapshotFile } from "../ledger/lint";
import type { Analysis } from "../ledger/lint";
import { parseYamlText } from "../ledger/yaml";
import { envelopeOf, outcome as result, outcome, problem as error, problem, type Outcome } from "../result";
import { resolveGitHubToken } from "../gate/github";
import { GitHubTickReader, TickApiError } from "../tick/github";
import {
  guardTests,
  ledgerSize,
  promotionRate,
  reviewBasisCounts,
  redOnMain,
  releaseSatisfaction,
  tickCoverage,
  type AuditMetric,
  type EntryFact,
  type GuardFact,
  type PullFact,
  type ReleaseFact,
  type RuleFact,
  type RunFact,
  type TickFact,
} from "./metrics";

export interface AuditRunOptions {
  root: string;
  configPath?: string | null;
  repoOverride?: string | null;
  period: string | null;
  since: string | null;
  until: string | null;
  offline: boolean;
  strict: boolean;
  out: string | null;
  releaseLimit: number | null;
  now: Date;
  reader?: AuditReader;
}

export interface AuditReader {
  releases(limit: number): Promise<ReleaseFact[]>;
  green(sha: string): Promise<boolean | null>;
  mergedPulls(from: string, to: string): Promise<PullFact[]>;
  mainRuns(from: string, to: string): Promise<RunFact[]>;
  calls(): number;
}

function readNullable(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function yamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".yaml")).sort();
}

function loadSnapshot(root: string, config: RatchetConfig, now: Date): { snapshot: LedgerSnapshot; analysis: Analysis; ledgerAbsolute: string } {
  const ledgerDir = config.ledger.dir;
  const ledgerAbsolute = join(root, ledgerDir);
  const shardFiles: SnapshotFile[] = yamlFiles(join(ledgerAbsolute, "shards")).map((name) => ({
    path: `${ledgerDir}/shards/${name}`,
    text: readFileSync(join(ledgerAbsolute, "shards", name), "utf8"),
  }));
  const archiveFiles: SnapshotFile[] = yamlFiles(join(ledgerAbsolute, "archive")).map((name) => ({
    path: `${ledgerDir}/archive/${name}`,
    text: readFileSync(join(ledgerAbsolute, "archive", name), "utf8"),
  }));
  const snapshot: LedgerSnapshot = {
    repoRoot: root,
    ledgerDir,
    indexText: readNullable(join(ledgerAbsolute, "index.yaml")),
    shardFiles,
    archiveFiles,
    rulesText: readNullable(join(ledgerAbsolute, "rules.yaml")),
    guardsText: readNullable(join(ledgerAbsolute, "guards.yaml")),
    watermarksText: readNullable(join(ledgerAbsolute, "state/watermarks.yaml")),
    breakGlassText: readNullable(join(ledgerAbsolute, "state/break-glass.yaml")),
    auditText: readNullable(join(ledgerAbsolute, "state/audit.jsonl")) ?? "",
    agentsText: readNullable(join(root, "AGENTS.md")),
    agentRegistryText: readNullable(join(ledgerAbsolute, "agents.yaml")),
  };
  const settings: LedgerSettings = {
    repo: config.repo,
    budget: config.ledger.budget,
    sunset_days: config.ledger.sunset_days,
    review: config.review,
    promotion: config.ledger.promotion,
    pathExists: (relativePath: string) => existsSync(join(root, relativePath)),
  };
  return { snapshot, analysis: analyzeLedger(snapshot, settings, now), ledgerAbsolute };
}

function startOfQuarter(year: number, quarter: number): number {
  return Date.UTC(year, (quarter - 1) * 3, 1);
}

function endOfQuarter(year: number, quarter: number): number {
  return Date.UTC(year, quarter * 3, 0, 23, 59, 59, 999);
}

export function resolvePeriod(
  period: string | null,
  since: string | null,
  until: string | null,
  now: Date,
): { label: string; fromMs: number; toMs: number } {
  if (period !== null) {
    const match = /^(\d{4})-Q([1-4])$/.exec(period);
    if (!match) throw new Error(`bad period: ${period}`);
    const year = Number(match[1]);
    const quarter = Number(match[2]);
    const start = startOfQuarter(year, quarter);
    const end = endOfQuarter(year, quarter);
    return { label: period, fromMs: start, toMs: Math.min(end, now.getTime()) };
  }
  if (since !== null && until !== null) {
    const from = Date.parse(since);
    const to = Date.parse(until);
    if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error("--since/--until must be ISO-8601 dates");
    return { label: `${since.slice(0, 10)}..${until.slice(0, 10)}`, fromMs: from, toMs: to };
  }
  const year = now.getUTCFullYear();
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1;
  return {
    label: `${year}-Q${quarter}`,
    fromMs: startOfQuarter(year, quarter),
    toMs: now.getTime(),
  };
}

interface BreakGlassSummary {
  open: number;
  expired: number;
  closed: number;
  records: Array<{ id: string; scope: string; target: string; expires_at: string; status: string }>;
}

function breakGlassFor(ledgerAbsolute: string, now: Date): BreakGlassSummary {
  const path = join(ledgerAbsolute, "state/break-glass.yaml");
  const empty: BreakGlassSummary = { open: 0, expired: 0, closed: 0, records: [] };
  if (!existsSync(path)) return empty;
  const violations: string[] = [];
  const report: Report = (code, message) => violations.push(`${code}: ${message}`);
  const doc = parseBreakGlass(parseYamlText(readFileSync(path, "utf8")), path, report);
  if (doc === null) return empty;
  const today = now.toISOString().slice(0, 10);
  let open = 0;
  let expired = 0;
  let closed = 0;
  for (const record of doc.records) {
    const isExpired = record.status === "open" && record.expires_at < today;
    if (isExpired) expired += 1;
    else if (record.status === "open") open += 1;
    else closed += 1;
    empty.records.push({
      id: record.id,
      scope: record.scope,
      target: record.target,
      expires_at: record.expires_at,
      status: isExpired ? "expired" : record.status,
    });
  }
  return { open, expired, closed, records: empty.records };
}

function breakGlassTags(summary: BreakGlassSummary): Set<string> {
  const tags = new Set<string>();
  for (const record of summary.records) if (record.scope === "tag") tags.add(record.target);
  return tags;
}

class RestAuditReader implements AuditReader {
  private readonly reader: GitHubTickReader;
  private readonly workflows: string[];
  private readonly branch: string;
  constructor(config: RatchetConfig, maxCalls: number) {
    const token = resolveGitHubToken();
    if (token === null) {
      throw new TickApiError("audit.api_error", "no GitHub token: set RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN, or log in with `gh auth token` (RATCHET_NO_KEYRING=1 disables the fallback)", false);
    }
    this.reader = new GitHubTickReader({ repo: config.repo, token: token.token, maxApiCalls: maxCalls });
    this.workflows = config.gate.required_workflows;
    this.branch = config.default_branch;
  }

  calls(): number {
    return this.reader.calls();
  }

  async releases(limit: number): Promise<ReleaseFact[]> {
    const items = await this.reader.releases("1970-01-01T00:00:00Z");
    return items
      .filter((release) => !release.draft && !release.prerelease)
      .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
      .slice(0, limit)
      .map((release) => ({
        tag: release.tag,
        sha: release.sha,
        at: release.at,
        draft: release.draft,
        prerelease: release.prerelease,
        breakGlass: false,
      }));
  }

  async green(sha: string): Promise<boolean | null> {
    try {
      const runs = await this.reader.runsForSha(sha);
      return runs.some(
        (run) =>
          this.workflows.includes(run.name) &&
          run.event === "push" &&
          run.branch === this.branch &&
          run.status === "completed" &&
          run.conclusion === "success",
      );
    } catch (caught) {
      if (caught instanceof TickApiError) return null;
      throw caught;
    }
  }

  async mergedPulls(from: string, to: string): Promise<PullFact[]> {
    const pulls = await this.reader.pulls(from);
    return pulls
      .filter((pull) => pull.baseRef === this.branch && Date.parse(pull.mergedAt) >= Date.parse(from) && Date.parse(pull.mergedAt) <= Date.parse(to))
      .map((pull) => ({ number: pull.number, mergedAt: pull.mergedAt }));
  }

  async mainRuns(from: string, to: string): Promise<RunFact[]> {
    const runs = await this.reader.runs(from);
    return runs
      .filter((run) => run.branch === this.branch && Date.parse(run.at) >= Date.parse(from) && Date.parse(run.at) <= Date.parse(to))
      .map((run) => ({ name: run.name, conclusion: run.conclusion, at: run.at, branch: run.branch, event: run.event }));
  }
}

function readTicks(ledgerAbsolute: string, fromMs: number, toMs: number): TickFact[] {
  const dir = join(ledgerAbsolute, "ticks");
  if (!existsSync(dir)) return [];
  const ticks: TickFact[] = [];
  for (const name of readdirSync(dir).filter((item) => item.endsWith(".json")).sort()) {
    try {
      const value = JSON.parse(readFileSync(join(dir, name), "utf8")) as unknown;
      if (typeof value !== "object" || value === null) continue;
      const record = value as Record<string, unknown>;
      const window = record.window;
      const to = typeof window === "object" && window !== null ? (window as Record<string, unknown>).to : undefined;
      if (typeof to !== "string") continue;
      const time = Date.parse(to);
      if (!Number.isFinite(time) || time < fromMs || time > toMs) continue;
      const classifications = Array.isArray(record.classifications) ? record.classifications : [];
      const prs: number[] = [];
      for (const item of classifications) {
        if (typeof item !== "object" || item === null) continue;
        const pr = (item as Record<string, unknown>).pr;
        if (typeof pr === "number") prs.push(pr);
      }
      ticks.push({ tickId: String(record.tick_id ?? name), windowTo: to, classifications: prs });
    } catch {
      continue;
    }
  }
  return ticks;
}

function formatValue(metric: AuditMetric): string {
  if (metric.value === null) return "n/a";
  switch (metric.unit) {
    case "ratio":
      return `${(metric.value * 100).toFixed(1)}%`;
    case "bytes":
      return `${(metric.value / 1024).toFixed(1)}KB`;
    case "hours":
      return `${metric.value.toFixed(1)}h`;
    default:
      return String(metric.value);
  }
}

function metricLine(metric: AuditMetric): string {
  const numerator = metric.numerator === null ? "" : String(metric.numerator);
  const denominator = metric.denominator === null ? "" : `/${metric.denominator}`;
  let extra = "";
  if (metric.id === "red_on_main") {
    extra = ` open; half-life ${metric.detail.half_life_hours === null || metric.detail.half_life_hours === undefined ? "n/a" : `${String(metric.detail.half_life_hours)}h`}`;
  } else if (metric.id === "tick_coverage") {
    extra = `; lag p95 ${metric.detail.lag_p95_hours === null || metric.detail.lag_p95_hours === undefined ? "n/a" : `${String(metric.detail.lag_p95_hours)}h`}`;
  } else if (metric.id === "ledger_size") {
    extra = `; max shard ${String(metric.detail.max_shard_lines ?? "n/a")} lines; session ${String(metric.detail.session_lines ?? "n/a")} lines`;
  } else if (metric.id === "guard_tests") {
    extra = `; active guards ${String(metric.detail.active_guards ?? "n/a")}, mechanizable rules ${String(metric.detail.mechanizable_rules ?? "n/a")}`;
  } else if (metric.id === "release_satisfaction") {
    extra = `; break-glass ${String(metric.detail.break_glass ?? "n/a")}`;
  } else if (metric.id === "review_basis") {
    extra = `; second-party ${String(metric.detail.second_party ?? 0)}, agent ${String(metric.detail.agent ?? 0)}, self ${String(metric.detail.self ?? 0)}`;
  }
  return `  ${metric.id.padEnd(22)} ${formatValue(metric).padEnd(8)} (${numerator}${denominator}${extra}) ${metric.status}`;
}

export async function runAudit(options: AuditRunOptions): Promise<Outcome> {
  let config: RatchetConfig;
  try {
    config = loadConfig(options.root, options.configPath ?? undefined);
  } catch (caught) {
    if (caught instanceof ConfigError) {
      return {
        ...outcome("audit", 3, caught.message, {}, [
          problem(
            "audit.config",
            caught.message,
            "an unreadable config makes every metric denominator a guess.",
            `${options.root}/ratchet.yaml`,
            "fix the reported key or run `ratchet init`.",
            "ratchet audit --offline --json",
          ),
        ]),
      };
    }
    throw caught;
  }
  if (options.repoOverride !== null && options.repoOverride !== undefined) {
    config = { ...config, repo: options.repoOverride };
  }

  let period: { label: string; fromMs: number; toMs: number };
  try {
    period = resolvePeriod(options.period, options.since, options.until, options.now);
  } catch (caught) {
    return {
      ...outcome("audit", 2, caught instanceof Error ? caught.message : String(caught), {}, [
        problem("usage", caught instanceof Error ? caught.message : String(caught), "a bad period changes every denominator.", "--period/--since/--until", "use --period 2026-Q4 or a matching --since/--until pair.", "ratchet audit --help"),
      ]),
    };
  }

  let snapshot: LedgerSnapshot;
  let analysis: Analysis;
  let ledgerAbsolute: string;
  try {
    const loaded = loadSnapshot(options.root, config, options.now);
    snapshot = loaded.snapshot;
    analysis = loaded.analysis;
    ledgerAbsolute = loaded.ledgerAbsolute;
  } catch (caught) {
    return {
      ...outcome("audit", 3, caught instanceof Error ? caught.message : String(caught), {}, [
        problem("audit.ledger", caught instanceof Error ? caught.message : String(caught), "audit cannot compute file metrics without a readable ledger.", `${config.ledger.dir}/`, "fix the ledger with `ratchet ledger lint`.", "ratchet ledger lint"),
      ]),
    };
  }
  if (analysis.index === null) {
    return {
      ...outcome("audit", 3, `${config.ledger.dir}/index.yaml is missing or invalid`, {}, [
        problem("audit.ledger", `${config.ledger.dir}/index.yaml is missing or invalid`, "audit cannot compute ledger size without the index.", `${config.ledger.dir}/index.yaml`, "restore the index or run `ratchet init`.", "ratchet ledger lint"),
      ]),
    };
  }

  const breakGlass = breakGlassFor(ledgerAbsolute, options.now);
  const ticks = readTicks(ledgerAbsolute, period.fromMs, period.toMs);

  const entries: EntryFact[] = [...analysis.entries, ...analysis.archived].map((record) => ({
    id: record.entry.id,
    state: record.entry.state,
    createdAt: record.entry.created_at,
    promotedAt: record.entry.promoted?.at ?? null,
  }));
  const ruleFacts: RuleFact[] = analysis.rules.map((record) => ({
    id: record.rule.id,
    status: record.rule.status,
    mechanizable: record.rule.mechanizable,
    guardIds: record.rule.guard_ids,
    reviewBasis: record.rule.promotion.review_basis,
  }));
  const guardFacts: GuardFact[] = analysis.guards.map((record) => ({ id: record.guard.id, status: record.guard.status }));

  const metrics: AuditMetric[] = [];
  const gaps: Array<{ metric: string; reason: string }> = [];
  let apiBroken = false;
  const sources: Array<{ name: string; as_of: string; status: string }> = [
    { name: "ledger.shards", as_of: options.now.toISOString(), status: "ok" },
    { name: "ledger.rules", as_of: options.now.toISOString(), status: "ok" },
    { name: "ledger.guards", as_of: options.now.toISOString(), status: "ok" },
    { name: "ledger.ticks", as_of: options.now.toISOString(), status: "ok" },
    { name: "ledger.break_glass", as_of: options.now.toISOString(), status: "ok" },
  ];

  let reader: AuditReader | null = null;
  let readerError: string | null = null;
  if (!options.offline) {
    try {
      reader = options.reader ?? new RestAuditReader(config, config.tick.max_api_calls);
    } catch (caught) {
      readerError = caught instanceof Error ? caught.message : String(caught);
    }
  }

  const apiUnknown = (metric: string, reason: string): AuditMetric => ({
    id: metric,
    value: null,
    unit: "ratio",
    numerator: null,
    denominator: null,
    status: "unknown",
    detail: {},
    sources: ["github.releases", "github.actions", "github.pulls"],
  });

  const limit = options.releaseLimit ?? 10;
  let releaseMetric: AuditMetric;
  if (reader === null) {
    releaseMetric = apiUnknown("release_satisfaction", options.offline ? "offline" : (readerError ?? "api_unavailable"));
    releaseMetric.unit = "ratio";
    gaps.push({ metric: "release_satisfaction", reason: options.offline ? "offline" : (readerError ?? "api_unavailable") });
  } else {
    try {
      const releases = await reader.releases(limit);
      const tags = breakGlassTags(breakGlass);
      const facts = releases.map((release) => ({ ...release, breakGlass: tags.has(release.tag) }));
      const green = new Map<string, boolean | null>();
      for (const release of facts) green.set(release.sha, await reader.green(release.sha));
      releaseMetric = releaseSatisfaction(facts, green, config.audit.targets.release_satisfaction, limit);
      releaseMetric.detail.break_glass_records = breakGlass.records.filter((record) => record.scope === "tag").length;
      if (releaseMetric.status === "unknown") {
        apiBroken = true;
        gaps.push({ metric: "release_satisfaction", reason: "github_actions_unreadable" });
      }
    } catch (caught) {
      releaseMetric = apiUnknown("release_satisfaction", caught instanceof Error ? caught.message : String(caught));
      apiBroken = true;
      gaps.push({ metric: "release_satisfaction", reason: releaseMetric.status });
    }
  }
  metrics.push(releaseMetric);

  let redMetric: AuditMetric;
  if (reader === null) {
    redMetric = { ...apiUnknown("red_on_main", "api_unavailable"), unit: "count" };
    gaps.push({ metric: "red_on_main", reason: options.offline ? "offline" : (readerError ?? "api_unavailable") });
  } else {
    try {
      const runs = await reader.mainRuns(new Date(period.fromMs).toISOString(), new Date(period.toMs).toISOString());
      redMetric = redOnMain(runs, config.default_branch);
    } catch (caught) {
      redMetric = { ...apiUnknown("red_on_main", caught instanceof Error ? caught.message : String(caught)), unit: "count" };
      apiBroken = true;
      gaps.push({ metric: "red_on_main", reason: "github_actions_unreadable" });
    }
  }
  metrics.push(redMetric);

  let coverageMetric: AuditMetric;
  if (reader === null) {
    coverageMetric = apiUnknown("tick_coverage", "api_unavailable");
    gaps.push({ metric: "tick_coverage", reason: options.offline ? "offline" : (readerError ?? "api_unavailable") });
  } else {
    try {
      const pulls = await reader.mergedPulls(new Date(period.fromMs).toISOString(), new Date(period.toMs).toISOString());
      coverageMetric = tickCoverage(pulls, ticks, config.audit.targets.tick_coverage);
      if (coverageMetric.status === "warn") gaps.push({ metric: "tick_coverage", reason: "coverage_below_target" });
    } catch (caught) {
      coverageMetric = apiUnknown("tick_coverage", caught instanceof Error ? caught.message : String(caught));
      apiBroken = true;
      gaps.push({ metric: "tick_coverage", reason: "github_pulls_unreadable" });
    }
  }
  metrics.push(coverageMetric);

  metrics.push(promotionRate(entries, period.fromMs, period.toMs));
  metrics.push(reviewBasisCounts(ruleFacts));
  metrics.push(
    ledgerSize({
      sessionBytes: analysis.session.bytes,
      sessionLines: analysis.session.lines,
      budgetBytes: analysis.session.budget_bytes,
      budgetLines: analysis.session.budget_lines,
      shardStats: analysis.shardStats,
      rulesLines: (snapshot.rulesText ?? "").replace(/\n$/, "").split("\n").length,
      rulesBudget: config.ledger.budget.rules_max_lines,
    }),
  );
  metrics.push(guardTests(ruleFacts, guardFacts, config.audit.targets.guard_conversion));

  if (!reader) {
    sources.push({ name: "github.releases", as_of: options.now.toISOString(), status: "unavailable" });
    sources.push({ name: "github.actions", as_of: options.now.toISOString(), status: "unavailable" });
    sources.push({ name: "github.pulls", as_of: options.now.toISOString(), status: "unavailable" });
  } else {
    const status = metrics.some((metric) => metric.status === "unknown") ? "partial" : "ok";
    sources.push({ name: "github.releases", as_of: options.now.toISOString(), status });
    sources.push({ name: "github.actions", as_of: options.now.toISOString(), status });
    sources.push({ name: "github.pulls", as_of: options.now.toISOString(), status });
  }

  const strictFailure =
    options.strict && (metrics.some((metric) => metric.status === "warn" || metric.status === "unknown") || breakGlass.expired > 0);
  const apiFailure = !options.offline && (reader === null || apiBroken);
  const exitCode: number = apiFailure ? 5 : strictFailure ? 4 : 0;
  const summary =
    metrics.filter((metric) => metric.status === "ok").length === metrics.length
      ? `6 metrics: all ok`
      : `6 metrics: ${metrics.filter((metric) => metric.status === "ok").length} ok, ${metrics.filter((metric) => metric.status === "warn").length} warn, ${metrics.filter((metric) => metric.status === "unknown").length} unknown, ${metrics.filter((metric) => metric.status === "n/a").length} n/a`;

  const human: string[] = [];
  human.push(`ratchet audit · ${config.repo} · ${period.label} (${new Date(period.fromMs).toISOString().slice(0, 10)} → ${new Date(period.toMs).toISOString().slice(0, 10)})`);
  human.push("");
  human.push("METRICS");
  for (const metric of metrics) human.push(metricLine(metric));
  human.push("");
  human.push("BREAK-GLASS");
  if (breakGlass.records.length === 0) human.push("  none");
  for (const record of breakGlass.records) {
    human.push(`  ${record.id}  ${record.scope}  ${record.target}  expires ${record.expires_at}  ${record.status}`);
  }
  human.push("");
  human.push("LEDGER");
  const shards = analysis.shardStats.slice().sort((left, right) => right.lines - left.lines);
  human.push(`  shards: ${shards.length === 0 ? "none" : shards.map((shard) => `${shard.shard} ${shard.lines}`).join(", ")}`);
  human.push(`  session worst case: ${(analysis.session.bytes / 1024).toFixed(1)}KB / ${analysis.session.lines} lines (budget ${(analysis.session.budget_bytes / 1024).toFixed(0)}KB / ${analysis.session.budget_lines} lines)`);
  human.push(`  rules: ${analysis.rules.length} · guards: ${analysis.guards.length} · ticks in period: ${ticks.length}`);
  human.push("");
  human.push("DATA GAPS");
  if (gaps.length === 0) human.push("  none");
  for (const gap of gaps) human.push(`  ${gap.metric}: ${gap.reason}`);
  human.push("");
  human.push("SOURCES");
  for (const source of sources) human.push(`  ${source.name.padEnd(20)} ${source.status}  as of ${source.as_of}`);

  const data = {
    period: {
      label: period.label,
      from: new Date(period.fromMs).toISOString().slice(0, 10),
      to: new Date(period.toMs).toISOString().slice(0, 10),
    },
    metrics,
    break_glass: breakGlass.records,
    ledger: {
      shards: analysis.shardStats,
      session: analysis.session,
      entries: analysis.counts.entries,
      archived: analysis.counts.archived,
      rules: analysis.counts.rules,
      guards: analysis.counts.guards,
      ticks: ticks.length,
    },
    gaps,
    sources,
  };

  if (options.out !== null) {
    const absolute = isAbsolute(options.out) ? options.out : join(options.root, options.out);
    mkdirSync(dirname(absolute), { recursive: true });
    const text = options.out.endsWith(".json")
      ? `${JSON.stringify(envelopeOf(outcome("audit", exitCode, summary, data, [], [], human)), null, 2)}\n`
      : `${human.join("\n")}\n`;
    writeFileSync(absolute, text);
  }

  return result(
    "audit",
    exitCode,
    summary,
    data,
    [],
    options.out === null ? [] : [`open ${options.out}`],
    human,
  );
}
