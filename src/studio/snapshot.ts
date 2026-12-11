import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runAudit } from "../audit/run";
import { loadConfig, type RatchetConfig } from "../config";
import {
  analyzeLedger,
  type Analysis,
  type LedgerSettings,
  type LedgerSnapshot,
  type SnapshotFile,
} from "../ledger/lint";
import type { Entry, Evidence, Rule } from "../ledger/model";
import type { TickReport } from "../tick/model";

export type StudioLang = "en" | "zh";

export interface StudioCommand {
  command: string;
  args: string;
}

export interface StudioEvidence {
  type: string;
  repo: string;
  sha: string | null;
  number: number | null;
  tag: string | null;
  run_id: string | null;
  path: string | null;
  line: number | null;
  command: string | null;
  exit_code: number | null;
  observed_at: string;
}

export interface StudioGuard {
  id: string;
  status: string;
}

export interface StudioEntry {
  id: string;
  statement: string;
  state: Entry["state"];
  shard: string;
  class_key: string;
  severity: string;
  review_basis: "second-party" | "agent" | "self" | null;
  reviewed_by: string | null;
  verified_by: string | null;
  created_by: string;
  author_agent: string | null;
  evidence: StudioEvidence[];
  sunset_at: string | null;
  guard: StudioGuard | null;
  dates: number;
  last_evidence_at: string;
}

export interface StudioCandidate {
  id: string;
  statement: string;
  class_key: string;
  severity: string;
  shard: string;
  dates: number;
  required_dates: number;
  s1_eligible: boolean;
  last_tick: string | null;
  created_at: string;
}

export interface StudioTick {
  tick_id: string;
  status: string;
  from: string;
  to: string;
  findings: number;
  new_candidates: number;
  skipped_candidates: number;
  coverage: number | null;
  api_calls: number;
  drift_hours: number | null;
  skipped: Array<{ signal: string; class_key: string; entry_id: string | null; codes: string[] }>;
  errors: Array<{ source: string; code: string }>;
}

export interface StudioShard {
  name: string;
  path: string;
  lines: number;
  bytes: number;
  entries: number;
  line_limit: number;
  byte_limit: number;
}

export interface StudioTileMetric {
  id: string;
  value: number | null;
  unit: string;
  numerator: number | null;
  denominator: number | null;
  status: string;
  sources: string[];
}

export interface StudioAudit {
  period: { label: string; from: string; to: string } | null;
  metrics: StudioTileMetric[];
  ledger: Record<string, unknown> | null;
  gaps: Array<{ metric: string; reason: string }>;
  exit_code: number;
  command: StudioCommand;
}

export interface StudioSnapshot {
  schema_version: 1;
  repo: string;
  generated_by: string;
  config: {
    review_mode: "approval" | "self-signed" | "agent-pair";
    default_branch: string;
    ledger_dir: string;
    budget: Record<string, number>;
  };
  state: {
    schema_version: number | null;
    owner_handles: string[];
    second_writer: boolean;
    last_tick: { tick_id: string; to: string } | null;
    shards: StudioShard[];
    session: { bytes: number; lines: number; budget_bytes: number; budget_lines: number };
  };
  counts: {
    entries: number;
    archived: number;
    shards: number;
    rules: number;
    guards: number;
    candidates: number;
    promoted: number;
    legacy_ids: number;
  };
  review: {
    second_party: number;
    agent: number;
    self: number;
    none: number;
  };
  entries: StudioEntry[];
  candidates: StudioCandidate[];
  ticks: StudioTick[];
  audit: StudioAudit;
  violations: Array<{ code: string; severity: string; message: string; path: string; entry_id: string | null }>;
  commands: {
    audit: StudioCommand;
    lint: StudioCommand;
  };
}

export interface StudioBuild {
  snapshot: StudioSnapshot;
  analysis: Analysis;
  config: RatchetConfig;
}

function readNullable(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function yamlFiles(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir).filter((name) => name.endsWith(".yaml")).sort()
    : [];
}

const ISO = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g;

export function deterministicNow(files: SnapshotFile[]): Date {
  let latest = 0;
  for (const file of files) {
    for (const match of file.text.matchAll(ISO)) {
      const value = Date.parse(match[0]);
      if (Number.isFinite(value) && value > latest) latest = value;
    }
  }
  return new Date(latest === 0 ? "1970-01-01T00:00:00.000Z" : new Date(latest).toISOString());
}

function ledgerSnapshot(root: string, ledgerDir: string): LedgerSnapshot {
  const absolute = join(root, ledgerDir);
  return {
    repoRoot: root,
    ledgerDir,
    indexText: readNullable(join(absolute, "index.yaml")),
    shardFiles: yamlFiles(join(absolute, "shards")).map((name) => ({
      path: `${ledgerDir}/shards/${name}`,
      text: readFileSync(join(absolute, "shards", name), "utf8"),
    })),
    archiveFiles: yamlFiles(join(absolute, "archive")).map((name) => ({
      path: `${ledgerDir}/archive/${name}`,
      text: readFileSync(join(absolute, "archive", name), "utf8"),
    })),
    rulesText: readNullable(join(absolute, "rules.yaml")),
    guardsText: readNullable(join(absolute, "guards.yaml")),
    watermarksText: readNullable(join(absolute, "state/watermarks.yaml")),
    breakGlassText: readNullable(join(absolute, "state/break-glass.yaml")),
    auditText: readNullable(join(absolute, "state/audit.jsonl")) ?? "",
    agentsText: readNullable(join(root, "AGENTS.md")),
    agentRegistryText: readNullable(join(absolute, "agents.yaml")),
  };
}

function ledgerSettings(config: RatchetConfig, root: string): LedgerSettings {
  return {
    repo: config.repo,
    budget: config.ledger.budget,
    sunset_days: config.ledger.sunset_days,
    review: config.review,
    promotion: config.ledger.promotion,
    pathExists: (relativePath: string) => existsSync(join(root, relativePath)),
  };
}

function studioEvidence(evidence: Evidence): StudioEvidence {
  return {
    type: evidence.type,
    repo: evidence.repo,
    sha: evidence.sha ?? null,
    number: evidence.number ?? null,
    tag: evidence.tag ?? null,
    run_id: evidence.run_id ?? null,
    path: evidence.path ?? null,
    line: evidence.line ?? null,
    command: evidence.command ?? null,
    exit_code: evidence.exit_code ?? null,
    observed_at: evidence.observed_at,
  };
}

export function readTicks(root: string, limit = 6): StudioTick[] {
  const dir = join(root, "docs/ticks");
  if (!existsSync(dir)) return [];
  const reports: TickReport[] = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort().slice(-limit)) {
    try {
      const value = JSON.parse(readFileSync(join(dir, name), "utf8")) as TickReport;
      if (typeof value.tick_id === "string" && value.window !== undefined) reports.push(value);
    } catch {
      // A tick report that is not JSON is not a tick report; the page shows what it can.
    }
  }
  const ticks: StudioTick[] = [];
  let previous: TickReport | null = null;
  for (const report of reports) {
    const drift =
      previous === null
        ? null
        : Math.round(((Date.parse(report.window.from) - Date.parse(previous.window.to)) / 3_600_000) * 10) / 10;
    ticks.push({
      tick_id: report.tick_id,
      status: report.status,
      from: report.window.from,
      to: report.window.to,
      findings: report.stats.findings,
      new_candidates: report.stats.new_candidates,
      skipped_candidates: report.stats.skipped_candidates,
      coverage: typeof report.coverage === "number" ? report.coverage : null,
      api_calls: report.stats.api_calls,
      drift_hours: Number.isFinite(drift as number) ? drift : null,
      skipped: report.skipped.map((item) => ({
        signal: item.signal,
        class_key: item.class_key,
        entry_id: item.entry_id,
        codes: item.violations.map((violation) => violation.code),
      })),
      errors: report.errors.map((item) => ({ source: item.source, code: item.code })),
    });
    previous = report;
  }
  return ticks;
}

function lastTickSeen(ticks: StudioTick[], entry: Entry): string | null {
  for (let index = ticks.length - 1; index >= 0; index -= 1) {
    const tick = ticks[index];
    if (tick === undefined) continue;
    const hit = tick.skipped.some((item) => item.entry_id === entry.id || item.class_key === entry.class_key);
    if (hit) return tick.tick_id;
  }
  return null;
}

export async function collectStudio(options: {
  root: string;
  configPath?: string | null;
  repoOverride?: string | null;
  version: string;
}): Promise<StudioBuild> {
  let config = loadConfig(options.root, options.configPath ?? undefined);
  if (options.repoOverride !== null && options.repoOverride !== undefined) {
    config = { ...config, repo: options.repoOverride };
  }
  const snapshot = ledgerSnapshot(options.root, config.ledger.dir);
  const sourceFiles: SnapshotFile[] = [
    ...snapshot.shardFiles,
    ...snapshot.archiveFiles,
    ...(snapshot.indexText === null ? [] : [{ path: `${config.ledger.dir}/index.yaml`, text: snapshot.indexText }]),
    ...(snapshot.rulesText === null ? [] : [{ path: `${config.ledger.dir}/rules.yaml`, text: snapshot.rulesText }]),
    ...(snapshot.guardsText === null ? [] : [{ path: `${config.ledger.dir}/guards.yaml`, text: snapshot.guardsText }]),
  ];
  const now = deterministicNow(sourceFiles);
  const analysis = analyzeLedger(snapshot, ledgerSettings(config, options.root), now);
  const ticks = readTicks(options.root);

  const ruleById = new Map<string, Rule>(analysis.rules.map((record) => [record.rule.id, record.rule]));
  const guardById = new Map(analysis.guards.map((record) => [record.guard.id, record.guard]));
  const entries: StudioEntry[] = analysis.entries.map((record) => {
    const entry = record.entry;
    const rule = entry.promoted === null ? undefined : ruleById.get(entry.promoted.rule_id);
    const guard = rule?.guard_ids.map((id) => guardById.get(id)).find((value) => value !== undefined) ?? null;
    return {
      id: entry.id,
      statement: entry.statement,
      state: entry.state,
      shard: entry.shard,
      class_key: entry.class_key,
      severity: entry.severity,
      review_basis: entry.promoted?.review_basis ?? null,
      reviewed_by: entry.promoted?.reviewed_by ?? null,
      verified_by: entry.promoted?.verified_by ?? null,
      created_by: entry.created_by,
      author_agent: entry.author_agent,
      evidence: entry.evidence.map(studioEvidence),
      sunset_at: rule?.sunset_at ?? null,
      guard: guard === null ? null : { id: guard.id, status: guard.status },
      dates: entry.dates.length,
      last_evidence_at: entry.last_evidence_at,
    };
  });

  const candidates: StudioCandidate[] = analysis.entries
    .map((record) => record.entry)
    .filter((entry) => entry.state === "candidate")
    .map((entry) => ({
      id: entry.id,
      statement: entry.statement,
      class_key: entry.class_key,
      severity: entry.severity,
      shard: entry.shard,
      dates: entry.dates.length,
      required_dates: config.ledger.promotion.min_distinct_dates,
      s1_eligible: entry.severity === "S1" && config.ledger.promotion.allow_s1_single_event,
      last_tick: lastTickSeen(ticks, entry),
      created_at: entry.created_at,
    }));

  const review = { second_party: 0, agent: 0, self: 0, none: 0 };
  for (const entry of entries) {
    if (entry.review_basis === null) review.none += 1;
    else if (entry.review_basis === "second-party") review.second_party += 1;
    else review[entry.review_basis] += 1;
  }

  const budget = config.ledger.budget;
  const shards: StudioShard[] = analysis.shardStats.map((stat) => ({
    name: stat.shard,
    path: stat.path,
    lines: stat.lines,
    bytes: stat.bytes,
    entries: stat.entries,
    line_limit: budget.shard_max_lines,
    byte_limit: budget.shard_max_bytes,
  }));

  const audit = await runAudit({
    root: options.root,
    configPath: options.configPath ?? null,
    repoOverride: options.repoOverride ?? null,
    period: null,
    since: null,
    until: null,
    offline: true,
    strict: false,
    out: null,
    releaseLimit: null,
    now,
  });
  const auditData = (audit.data ?? {}) as {
    period?: { label: string; from: string; to: string };
    metrics?: StudioTileMetric[];
    ledger?: Record<string, unknown>;
    gaps?: Array<{ metric: string; reason: string }>;
  };

  const ownerHandles = [...new Set((analysis.index?.owners ?? []).map((owner) => owner.handle))].sort();
  const last = ticks.at(-1) ?? null;

  return {
    config,
    analysis,
    snapshot: {
      schema_version: 1,
      repo: config.repo,
      generated_by: `ratchet ${options.version}`,
      config: {
        review_mode: config.review.mode,
        default_branch: config.default_branch,
        ledger_dir: config.ledger.dir,
        budget: budget as unknown as Record<string, number>,
      },
      state: {
        schema_version: analysis.index?.schema_version ?? null,
        owner_handles: ownerHandles,
        second_writer: ownerHandles.length > 1,
        last_tick: last === null ? null : { tick_id: last.tick_id, to: last.to },
        shards,
        session: {
          bytes: analysis.session.bytes,
          lines: analysis.session.lines,
          budget_bytes: analysis.session.budget_bytes,
          budget_lines: analysis.session.budget_lines,
        },
      },
      counts: {
        entries: analysis.counts.entries,
        archived: analysis.counts.archived,
        shards: analysis.counts.shards,
        rules: analysis.counts.rules,
        guards: analysis.counts.guards,
        candidates: candidates.length,
        promoted: entries.filter((entry) => entry.state === "promoted").length,
        legacy_ids: analysis.counts.legacy_ids,
      },
      review,
      entries,
      candidates,
      ticks,
      audit: {
        period: auditData.period ?? null,
        metrics: auditData.metrics ?? [],
        ledger: auditData.ledger ?? null,
        gaps: auditData.gaps ?? [],
        exit_code: audit.exitCode,
        command: { command: "ratchet", args: "audit --offline --json" },
      },
      violations: analysis.violations.map((item) => ({
        code: item.code,
        severity: item.severity,
        message: item.message,
        path: item.path,
        entry_id: item.entry_id,
      })),
      commands: {
        audit: { command: "ratchet", args: "audit --offline --json" },
        lint: { command: "ratchet", args: "ledger lint --json" },
      },
    },
  };
}
