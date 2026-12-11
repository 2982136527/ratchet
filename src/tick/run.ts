import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ConfigError, loadConfig, type RatchetConfig, type TickSource } from "../config";
import { runGit } from "../config/git";
import { parseArchive, parseShard, serializeShard, type Report } from "../ledger/docs";
import { analyzeLedger, type Analysis, type LedgerSettings, type LedgerSnapshot, type SnapshotFile } from "../ledger/lint";
import { isWatermarkRegression } from "../ledger";
import type { Entry, ShardDoc, WatermarksDoc } from "../ledger/model";
import type { Violation } from "../ledger/messages";
import { parseYamlText } from "../ledger/yaml";
import { outcome as result, problem as error, type Outcome } from "../result";
import { createTickReader, TickApiError, type TickReader } from "./github";
import { createIssueTracker, syncCandidateIssues, TickIssueError, type IssueSyncResult, type IssueTracker } from "./issues";
import { SCANNER_VERSION, type Finding, type ScannerInput, type TickReport } from "./model";
import { applyProposalsIsolated, planProposals, type ActiveEntry, type Proposal } from "./plan";
import { renderTickJson, renderTickMarkdown, tickIdFor } from "./report";
import { scanAll, classifyPulls } from "./scan";
import {
  createdByTick,
  loadAuditEvents,
  loadSeenEvents,
  loadWatermarks,
  seenEventsPath,
  serializeAuditEvents,
  serializeSeenEvents,
  serializeWatermarks,
  TickStateError,
  watermarkPath,
  type SeenEvent,
} from "./state";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TickRunOptions {
  root: string;
  configPath?: string | null;
  repoOverride?: string | null;
  since: string | null;
  until: string | null;
  sources: TickSource[];
  dryRun: boolean;
  strict: boolean;
  reportDir: string;
  maxApiCalls: number | null;
  allowDirty: boolean;
  now: Date;
  reader?: TickReader;
  issues?: boolean;
  issueTracker?: IssueTracker;
}

interface SourceState {
  from: number;
  to: number;
  before: { at: string; id: string } | null;
  events: number;
  ok: boolean;
  error: { code: string; message: string; retryable: boolean } | null;
  afterId: string;
}

interface LoadedLedger {
  snapshot: LedgerSnapshot;
  analysis: Analysis;
  ledgerAbsolute: string;
  ledgerDir: string;
  shardDocs: Map<string, ShardDoc>;
  allIds: Set<string>;
  auditEvents: ReturnType<typeof loadAuditEvents>;
  seenEvents: SeenEvent[];
}

function readNullable(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function yamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yaml"))
    .sort();
}

function display(root: string, absolute: string): string {
  return absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute;
}

function loadLedger(root: string, config: RatchetConfig, now: Date): LoadedLedger {
  const ledgerDir = config.ledger.dir;
  const ledgerAbsolute = join(root, ledgerDir);
  const violations: string[] = [];
  const report: Report = (code, message) => {
    violations.push(`${code}: ${message}`);
  };
  const indexText = readNullable(join(ledgerAbsolute, "index.yaml"));
  const shardFiles: SnapshotFile[] = yamlFiles(join(ledgerAbsolute, "shards")).map((name) => ({
    path: display(root, join(ledgerAbsolute, "shards", name)),
    text: readFileSync(join(ledgerAbsolute, "shards", name), "utf8"),
  }));
  const archiveFiles: SnapshotFile[] = yamlFiles(join(ledgerAbsolute, "archive")).map((name) => ({
    path: display(root, join(ledgerAbsolute, "archive", name)),
    text: readFileSync(join(ledgerAbsolute, "archive", name), "utf8"),
  }));
  const rulesText = readNullable(join(ledgerAbsolute, "rules.yaml"));
  const guardsText = readNullable(join(ledgerAbsolute, "guards.yaml"));
  const watermarksText = readNullable(watermarkPath(ledgerAbsolute));
  const breakGlassText = readNullable(join(ledgerAbsolute, "state/break-glass.yaml"));
  const auditText = readNullable(join(ledgerAbsolute, "state/audit.jsonl")) ?? "";
  const agentsText = readNullable(join(root, "AGENTS.md"));
  const agentRegistryText = readNullable(join(ledgerAbsolute, "agents.yaml"));

  const snapshot: LedgerSnapshot = {
    repoRoot: root,
    ledgerDir,
    indexText,
    shardFiles,
    archiveFiles,
    rulesText,
    guardsText,
    watermarksText,
    breakGlassText,
    auditText,
    agentsText,
    agentRegistryText,
  };
  const settings: LedgerSettings = {
    repo: config.repo,
    budget: config.ledger.budget,
    sunset_days: config.ledger.sunset_days,
    review: config.review,
    promotion: config.ledger.promotion,
    pathExists: (relativePath: string) => existsSync(join(root, relativePath)),
  };
  const analysis = analyzeLedger(snapshot, settings, now);
  if (analysis.index === null) {
    throw new TickStateError("tick.ledger", `${ledgerDir}/index.yaml is missing or invalid; run \`ratchet init\` or fix the ledger first`);
  }

  const shardDocs = new Map<string, ShardDoc>();
  for (const file of shardFiles) {
    const doc = parseShard(parseYamlText(file.text), file.path, report, true);
    if (doc === null) throw new TickStateError("tick.ledger", `${file.path} is not a readable shard`);
    shardDocs.set(doc.shard, doc);
  }
  const allIds = new Set<string>();
  for (const doc of shardDocs.values()) for (const entry of doc.entries) allIds.add(entry.id);
  for (const file of archiveFiles) {
    const archive = parseArchive(parseYamlText(file.text), file.path, report);
    if (archive?.entry) allIds.add(archive.entry.id);
  }
  if (violations.length > 0 && shardFiles.length === 0 && indexText === null) {
    throw new TickStateError("tick.ledger", violations.join("; "));
  }

  return {
    snapshot,
    analysis,
    ledgerAbsolute,
    ledgerDir,
    shardDocs,
    allIds,
    auditEvents: loadAuditEvents(ledgerAbsolute),
    seenEvents: loadSeenEvents(ledgerAbsolute),
  };
}

function parseSince(value: string, root: string, ledgerAbsolute: string): number {
  const trimmed = value.trim();
  if (/^T-[a-z0-9_.-]+-\d{8}T\d{4}Z$/i.test(trimmed)) {
    const path = join(ledgerAbsolute, "ticks", `${trimmed}.json`);
    if (!existsSync(path)) throw new TickStateError("tick.watermark", `--since ${trimmed}: no report at ${path}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (caught) {
      throw new TickStateError("tick.watermark", `--since ${trimmed}: report is not valid JSON (${caught instanceof Error ? caught.message : String(caught)})`);
    }
    const to = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).window : undefined;
    const iso = typeof to === "object" && to !== null ? (to as Record<string, unknown>).to : undefined;
    if (typeof iso !== "string" || !Number.isFinite(Date.parse(iso))) {
      throw new TickStateError("tick.watermark", `--since ${trimmed}: report has no window.to`);
    }
    return Date.parse(iso);
  }
  if (/^[0-9a-f]{40}$/i.test(trimmed)) {
    const git = runGit(root, ["show", "-s", "--format=%cI", trimmed]);
    if (!git.ok || !Number.isFinite(Date.parse(git.stdout))) {
      throw new TickStateError("tick.watermark", `--since ${trimmed}: cannot resolve that commit in ${root}`);
    }
    return Date.parse(git.stdout);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new TickStateError("tick.watermark", `--since must be ISO-8601, a T-id, or a full SHA (got ${trimmed})`);
  }
  return parsed;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

function ledgerDirty(root: string, ledgerDir: string): boolean {
  const git = runGit(root, ["status", "--porcelain", "--", ledgerDir]);
  if (!git.ok) return false;
  return git.stdout.length > 0;
}

function issueEntryMap(applied: ReturnType<typeof applyProposalsIsolated>["result"], loaded: LoadedLedger): Entry[] {
  const entries = new Map<string, Entry>();
  for (const doc of applied.shardDocs.values()) for (const entry of doc.entries) entries.set(entry.id, entry);
  for (const record of loaded.analysis.archived) entries.set(record.entry.id, record.entry);
  return [...entries.values()];
}

function failure(
  command: string,
  exitCode: number,
  code: string,
  message: string,
  why: string,
  where: string,
  what: string,
  how: string,
  data: Record<string, unknown> = {},
): Outcome {
  return result(command, exitCode, message, data, [error(code, message, why, where, what, how)], []);
}

export async function runTick(options: TickRunOptions): Promise<Outcome> {
  const startedMs = Date.now();
  let config: RatchetConfig;
  try {
    config = loadConfig(options.root, options.configPath ?? undefined);
  } catch (caught) {
    if (caught instanceof ConfigError) {
      return failure(
        "tick run",
        3,
        "ledger.config",
        caught.message,
        "one unreadable config makes every source and budget guess.",
        `${options.root}/ratchet.yaml`,
        "fix the reported key or run `ratchet init`.",
        "ratchet tick run --dry-run",
      );
    }
    throw caught;
  }
  if (options.repoOverride !== null && options.repoOverride !== undefined) {
    config = { ...config, repo: options.repoOverride };
  }

  let issueTracker: IssueTracker | null = null;
  if (options.issues === true && !options.dryRun) {
    try {
      issueTracker = options.issueTracker ?? createIssueTracker(config.repo);
    } catch (caught) {
      if (caught instanceof TickIssueError) {
        return failure(
          "tick run",
          5,
          caught.code,
          caught.message,
          "candidate issues are the tracking surface for the tick; continuing without them would leave the loop broken.",
          "RATCHET_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN",
          "export a token with issues:write (and contents:read, actions:read, issues:read); then rerun without --dry-run.",
          "gh auth token",
        );
      }
      throw caught;
    }
  }

  let loaded: LoadedLedger;
  try {
    loaded = loadLedger(options.root, config, options.now);
  } catch (caught) {
    if (caught instanceof TickStateError) {
      return failure(
        "tick run",
        3,
        caught.code,
        caught.message,
        "tick cannot classify coverage or write candidates without a readable ledger.",
        `${config.ledger.dir}/`,
        "fix the ledger first; do not hand-edit watermarks or shard YAML.",
        "ratchet ledger lint",
      );
    }
    throw caught;
  }

  if (!options.dryRun && !options.allowDirty && ledgerDirty(options.root, config.ledger.dir)) {
    return failure(
      "tick run",
      6,
      "tick.dirty_ledger",
      `${config.ledger.dir} has uncommitted changes`,
      "a tick that writes on top of an uncommitted ledger hides which changes came from the scan.",
      `git status --porcelain -- ${config.ledger.dir}`,
      "commit or stash the ledger changes, or pass --allow-dirty for a deliberate rerun.",
      `git status --porcelain -- ${config.ledger.dir}`,
    );
  }

  const rulesBefore = readNullable(join(loaded.ledgerAbsolute, "rules.yaml"));

  let watermarks: WatermarksDoc;
  try {
    if (existsSync(watermarkPath(loaded.ledgerAbsolute))) {
      watermarks = loadWatermarks(loaded.ledgerAbsolute, config.repo).doc;
    } else if (options.since !== null) {
      watermarks = {
        schema_version: 1,
        repo: config.repo,
        updated_at: iso(options.now.getTime()),
        last_tick_id: null,
        reviewed_through: {},
        history_rewritten: [],
      };
    } else {
      throw new TickStateError(
        "tick.watermark_missing",
        `no watermark at ${display(options.root, watermarkPath(loaded.ledgerAbsolute))}; run once with --since <ISO8601>`,
      );
    }
  } catch (caught) {
    if (caught instanceof TickStateError) {
      const code = caught.code === "tick.watermark_missing" ? 3 : 3;
      return failure(
        "tick run",
        code,
        caught.code,
        caught.message,
        "without a valid watermark the scan cannot know which events were already classified.",
        `${config.ledger.dir}/state/watermarks.yaml`,
        "fix the reported field, or run with --since to backfill intentionally.",
        "ratchet tick run --since <ISO8601> --dry-run --json",
      );
    }
    throw caught;
  }

  const untilMs = options.until === null ? options.now.getTime() : Date.parse(options.until);
  if (!Number.isFinite(untilMs)) {
    return failure("tick run", 2, "tick.window_too_wide", `--until is not an ISO-8601 time: ${options.until}`, "a bad upper bound silently shifts the scan window.", "--until", "use ISO-8601, e.g. 2026-12-11T00:00:00Z.", "ratchet tick run --help");
  }
  if (untilMs > options.now.getTime()) {
    return failure("tick run", 2, "tick.window_too_wide", "--until cannot be in the future", "a future window would claim events that do not exist yet.", "--until", "use a past or present time.", "date -u +%Y-%m-%dT%H:%M:%SZ");
  }

  const requestedSince = options.since === null ? null : parseSince(options.since, options.root, loaded.ledgerAbsolute);
  const signalSources = new Set<TickSource>();
  const signalMap: Record<string, TickSource[]> = { S1: ["commits", "prs"], S2: ["prs", "issues"], S3: ["checks", "issues"], S4: ["releases", "commits", "prs"] };
  for (const signal of config.tick.signals) for (const source of signalMap[signal] ?? []) signalSources.add(source);
  const sourceOrder: TickSource[] = ["commits", "prs", "issues", "releases", "checks"];
  const enabled = (options.sources.length > 0 ? options.sources : [...signalSources])
    .filter((source) => signalSources.has(source) || options.sources.length > 0)
    .sort((left, right) => sourceOrder.indexOf(left) - sourceOrder.indexOf(right));
  if (enabled.length === 0) {
    return failure("tick run", 2, "tick.source_failed", "no source is enabled", "a tick with no sources would write an empty report and advance nothing.", "--source", "enable S1-S4 in ratchet.yaml or pass --source.", "ratchet tick run --help");
  }

  const states = new Map<TickSource, SourceState>();
  for (const source of enabled) {
    const watermark = watermarks.reviewed_through[source];
    if (watermark === undefined && requestedSince === null) {
      return failure(
        "tick run",
        3,
        "tick.watermark_missing",
        `source ${source} has no watermark and --since was not given`,
        "without a starting point the first tick would have to scan the whole repository.",
        `${config.ledger.dir}/state/watermarks.yaml`,
        `run once with \`ratchet tick run --since <ISO8601> --source ${source}\` to backfill.`,
        "ratchet tick run --since <ISO8601> --dry-run --json",
      );
    }
    const overlap = config.tick.overlap_hours[source] * 60 * 60 * 1000;
    const lag = config.tick.lag_minutes[source] * 60 * 1000;
    const to = Math.min(untilMs, options.now.getTime()) - lag;
    const floor = watermark === undefined ? null : Date.parse(watermark.at);
    const from = requestedSince !== null ? requestedSince - overlap : (floor ?? to) - overlap;
    if (to - from > config.tick.max_window_days * DAY_MS) {
      return failure(
        "tick run",
        4,
        "tick.window_too_wide",
        `source ${source} window is ${((to - from) / DAY_MS).toFixed(1)} days (max ${config.tick.max_window_days}) including the ${config.tick.overlap_hours[source]}h overlap`,
        "a wide window hides which run classified which event and blows the API budget.",
        `${config.ledger.dir}/state/watermarks.yaml`,
        `split the backfill into windows of at most ${config.tick.max_window_days} days including the ${config.tick.overlap_hours[source]}h overlap; do not raise max_window_days to skip this.`,
        `ratchet tick run --since ${iso(to - config.tick.max_window_days * DAY_MS + overlap)} --until ${iso(to + lag)} --source ${source}`,
      );
    }
    states.set(source, {
      from,
      to,
      before: watermark === undefined ? null : { at: watermark.at, id: watermark.id },
      events: 0,
      ok: false,
      error: null,
      afterId: watermark?.id ?? "",
    });
  }

  let reader: TickReader;
  try {
    reader = options.reader ?? createTickReader(config.repo, options.maxApiCalls ?? config.tick.max_api_calls);
  } catch (caught) {
    if (caught instanceof TickApiError) {
      return failure(
        "tick run",
        5,
        caught.code,
        caught.message,
        "tick needs GitHub read access to classify merged PRs, issues, releases, and checks.",
        "RATCHET_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN",
        "export a token with contents:read, actions:read, issues:read, pull-requests:read.",
        "gh auth token",
      );
    }
    throw caught;
  }

  const commits: ScannerInput["commits"] = [];
  const pulls: ScannerInput["pulls"] = [];
  const lookbackPulls: ScannerInput["pulls"] = [];
  const issues: ScannerInput["issues"] = [];
  const releases: ScannerInput["releases"] = [];
  const runs: ScannerInput["runs"] = [];
  const checks: ScannerInput["checks"] = [];
  const filesByPr = new Map<number, string[]>();
  const compares: ScannerInput["compares"] = [];

  const fetchSource = async (source: TickSource): Promise<void> => {
    const state = states.get(source);
    if (state === undefined || state.to <= state.from) {
      if (state) state.ok = true;
      return;
    }
    const fromIso = iso(state.from);
    const toIso = iso(state.to);
    if (source === "commits") {
      const items = await reader.commits(fromIso, toIso);
      commits.push(...items);
      state.events = items.filter((item) => Date.parse(item.at) <= state.to).length;
      state.afterId = items.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at)).at(-1)?.sha ?? state.afterId;
    } else if (source === "prs") {
      const sinceMs = Math.min(state.from - config.tick.repeat_window_days * DAY_MS, state.from);
      const items = await reader.pulls(iso(sinceMs));
      lookbackPulls.push(...items.filter((item) => Date.parse(item.mergedAt) <= state.to));
      const inWindow = items.filter((item) => {
        const at = Date.parse(item.mergedAt);
        return at >= state.from && at <= state.to;
      });
      pulls.push(...inWindow);
      state.events = inWindow.length;
      state.afterId = String(inWindow.slice().sort((left, right) => left.number - right.number).at(-1)?.number ?? state.afterId);
      for (const pull of inWindow) {
        try {
          filesByPr.set(pull.number, await reader.pullFiles(pull.number));
        } catch (caught) {
          if (caught instanceof TickApiError && caught.code === "tick.budget_api") throw caught;
        }
      }
    } else if (source === "issues") {
      const items = await reader.issues(fromIso);
      const kept = items.filter((item) => Date.parse(item.updatedAt) <= state.to);
      issues.push(...kept);
      state.events = kept.length;
      state.afterId = String(items.map((item) => item.number).sort((left, right) => left - right).at(-1) ?? state.afterId);
    } else if (source === "releases") {
      const items = await reader.releases(fromIso);
      releases.push(...items.filter((item) => Date.parse(item.at) <= state.to));
      state.events = items.length;
      state.afterId = items.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at)).at(-1)?.id ?? state.afterId;
      const ordered = releases.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
      const pairs = new Set<string>();
      for (let index = 0; index < ordered.length; index += 1) {
        const head = ordered[index];
        const base = ordered[index - 1];
        if (head === undefined || base === undefined) continue;
        const key = `${base.sha}..${head.sha}`;
        if (pairs.has(key)) continue;
        pairs.add(key);
        compares.push(await reader.compare(base.sha, head.sha));
      }
    } else {
      const items = await reader.runs(fromIso);
      runs.push(...items.filter((item) => Date.parse(item.at) <= state.to));
      for (const commit of commits) {
        if (Date.parse(commit.at) < state.from || Date.parse(commit.at) > state.to) continue;
        try {
          checks.push(...(await reader.checks(commit.sha, config.default_branch)));
        } catch (caught) {
          if (caught instanceof TickApiError && caught.code === "tick.budget_api") throw caught;
        }
      }
      state.events = items.length;
      state.afterId = items.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at)).at(-1)?.id ?? state.afterId;
    }
    state.ok = true;
  };

  for (const source of enabled) {
    try {
      await fetchSource(source);
    } catch (caught) {
      const state = states.get(source);
      if (state === undefined) continue;
      if (caught instanceof TickApiError) {
        state.error = { code: caught.code, message: caught.message, retryable: caught.retryable };
        if (caught.code === "tick.budget_api") {
          return failure(
            "tick run",
            4,
            "tick.budget_api",
            caught.message,
            "silently truncating would make coverage look complete when part of the window was never read.",
            `max_api_calls=${options.maxApiCalls ?? config.tick.max_api_calls}`,
            "narrow the window or raise tick.max_api_calls deliberately; do not ignore the failure.",
            "ratchet tick run --since <ISO8601> --dry-run --json",
          );
        }
      } else {
        state.error = { code: "tick.api_error", message: caught instanceof Error ? caught.message : String(caught), retryable: true };
      }
    }
  }

  const failedSources = [...states.entries()].filter(([, state]) => !state.ok);
  const okSources = [...states.entries()].filter(([, state]) => state.ok);
  const allFailed = failedSources.length === states.size && states.size > 0;
  const sourceErrors = failedSources.map(([source, state]) => ({
    source,
    code: state.error?.code ?? "tick.api_error",
    message: state.error?.message ?? "source failed",
    retryable: state.error?.retryable ?? true,
  }));
  const sourceStatus = (source: TickSource, ok: boolean): string => (ok ? "ok" : "FAILED");

  const issuesReadable = states.get("issues")?.ok === true;
  const input: ScannerInput = {
    repo: config.repo,
    window: {
      from: Math.min(...[...states.values()].map((state) => state.from)),
      to: Math.max(...[...states.values()].map((state) => state.to)),
    },
    config: config.tick,
    defaultBranch: config.default_branch,
    requiredWorkflows: config.gate.required_workflows,
    commits,
    pulls,
    lookbackPulls,
    issues,
    releases,
    runs,
    checks,
    filesByPr,
    compares,
    issuesReadable,
  };

  const allFindings = scanAll(input);
  const signalsAvailable = new Set<string>();
  if (states.get("commits")?.ok && states.get("prs")?.ok) signalsAvailable.add("S1");
  if (states.get("prs")?.ok && states.get("issues")?.ok) signalsAvailable.add("S2");
  if (states.get("checks")?.ok && states.get("issues")?.ok) signalsAvailable.add("S3");
  if (states.get("releases")?.ok && states.get("commits")?.ok && states.get("prs")?.ok) signalsAvailable.add("S4");
  const findings: Finding[] = allFindings.filter((finding) => signalsAvailable.has(finding.signal));
  findings.sort((left, right) => (left.signal === right.signal ? left.class_key.localeCompare(right.class_key) : left.signal.localeCompare(right.signal)));

  const classifications = states.get("prs")?.ok ? classifyPulls(input) : [];
  const mergedPrs = classifications.length;
  const classified = classifications.filter((item) => item.verdict === "reviewed").length;
  const excluded = classifications.filter((item) => item.verdict === "excluded").length;
  const coverage = mergedPrs === 0 ? 1 : (classified + excluded) / mergedPrs;

  // Report what was scanned: each source's `from` already carries its overlap and
  // `to` its lag, so the raw --since/--until pair would understate the interval.
  const reportWindow = input.window;
  const tickId = tickIdFor(config.repo, reportWindow.to);
  const jsonPath = join(loaded.ledgerAbsolute, "ticks", `${tickId}.json`);
  const previousWatermarks = (() => {
    if (!existsSync(jsonPath)) return new Map<string, string | null>();
    try {
      const value = JSON.parse(readFileSync(jsonPath, "utf8")) as Record<string, unknown>;
      const marks = value.watermarks;
      if (typeof marks !== "object" || marks === null) return new Map<string, string | null>();
      const result = new Map<string, string | null>();
      for (const [source, mark] of Object.entries(marks as Record<string, unknown>)) {
        if (typeof mark === "object" && mark !== null) {
          const before = (mark as Record<string, unknown>).before;
          result.set(source, typeof before === "string" ? before : null);
        }
      }
      return result;
    } catch {
      return new Map<string, string | null>();
    }
  })();
  const created = createdByTick(loaded.auditEvents, tickId);
  const entries: ActiveEntry[] = [];
  for (const doc of loaded.shardDocs.values()) {
    for (const entry of doc.entries) entries.push({ entry, shard: doc.shard });
  }
  const proposals: Proposal[] = planProposals(findings, entries, created, tickId, config.ledger.promotion);

  const ownerByRole = new Map((loaded.analysis.index?.owners ?? []).map((owner) => [owner.role, owner.handle]));
  const fallbackHandle = loaded.analysis.index?.owners[0]?.handle ?? "";
  const shardInfos = (loaded.analysis.index?.shards ?? []).map((shard) => ({
    name: shard.name,
    path: shard.path,
    owner: shard.owner,
    handle: ownerByRole.get(shard.owner) ?? fallbackHandle,
  }));
  if (shardInfos.length === 0) {
    return failure("tick run", 3, "tick.ledger", "docs/ledger/index.yaml has no shards", "tick has nowhere to write a candidate.", `${config.ledger.dir}/index.yaml`, "add at least one shard to index.yaml.", "ratchet ledger lint");
  }

  const watermarksAfter: WatermarksDoc = {
    schema_version: 1,
    repo: config.repo,
    updated_at: iso(reportWindow.to),
    last_tick_id: tickId,
    reviewed_through: { ...watermarks.reviewed_through },
    history_rewritten: watermarks.history_rewritten,
  };
  for (const [source, state] of states) {
    if (!state.ok) continue;
    const next = { at: iso(state.to), id: state.afterId };
    if (state.before !== null && isWatermarkRegression(next, state.before)) {
      return failure(
        "tick run",
        6,
        "tick.watermark_regression",
        `source ${source} cursor would move backwards (${state.before.at}/${state.before.id} → ${next.at}/${next.id})`,
        "a regressing watermark would reclassify old events forever or hide a clock skew.",
        `${config.ledger.dir}/state/watermarks.yaml`,
        "inspect the clock and the source timestamps; do not force the write.",
        "ratchet tick run --dry-run --json",
      );
    }
    watermarksAfter.reviewed_through[source] = {
      at: next.at,
      id: next.id.length > 0 ? next.id : "0",
      overlap_hours: config.tick.overlap_hours[source],
      lag_minutes: config.tick.lag_minutes[source],
      untrusted: false,
      tag: source === "releases" ? (releases.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at)).at(-1)?.tag ?? watermarks.reviewed_through.releases?.tag ?? "none") : null,
    };
  }

  const settings: LedgerSettings = {
    repo: config.repo,
    budget: config.ledger.budget,
    sunset_days: config.ledger.sunset_days,
    review: config.review,
    promotion: config.ledger.promotion,
    pathExists: (relativePath: string) => existsSync(join(options.root, relativePath)),
  };
  const newWatermarksText = serializeWatermarks(watermarksAfter);
  // A shard's identity lives in index.yaml, not in its file name: `verification/ci`
  // is stored at shards/verification-ci.yaml so entry ids keep their prefix.
  const shardPathByName = new Map(shardInfos.map((shard) => [shard.name, shard.path]));
  const shardPathToName = new Map<string, string>();
  for (const shard of shardInfos) {
    shardPathToName.set(display(options.root, join(options.root, config.ledger.dir, shard.path)), shard.name);
  }
  const shardNameOf = (filePath: string): string =>
    shardPathToName.get(filePath) ?? (filePath.split("/").pop()?.replace(/\.yaml$/, "") ?? "");
  const shardFileOf = (name: string): string => `${config.ledger.dir}/${shardPathByName.get(name) ?? `shards/${name}.yaml`}`;
  const snapshotFor = (shardDocs: Map<string, ShardDoc>, auditText: string): LedgerSnapshot => ({
    ...loaded.snapshot,
    shardFiles: loaded.snapshot.shardFiles.map((file) => {
      const doc = shardDocs.get(shardNameOf(file.path));
      return doc === undefined ? file : { ...file, text: serializeShard(doc) };
    }),
    watermarksText: newWatermarksText,
    auditText,
  });
  const violationKey = (item: Violation): string =>
    `${item.code}|${item.entry_id ?? ""}|${item.path}|${item.line ?? ""}|${item.message}`;
  const baseline = analyzeLedger({ ...loaded.snapshot, watermarksText: newWatermarksText }, settings, options.now);
  const baselineErrorKeys = new Set(
    baseline.violations.filter((item) => item.severity === "error").map(violationKey),
  );
  const isolated = applyProposalsIsolated(
    proposals,
    loaded.shardDocs,
    shardInfos,
    loaded.allIds,
    tickId,
    iso(reportWindow.to),
    config.ledger.budget,
    (candidate) => {
      const auditText = serializeAuditEvents([...loaded.auditEvents, ...candidate.events]);
      return analyzeLedger(snapshotFor(candidate.shardDocs, auditText), settings, options.now).violations.filter(
        (item) => item.severity === "error" && !baselineErrorKeys.has(violationKey(item)),
      );
    },
  );
  const applied = isolated.result;
  const appliedById = new Map(applied.applied.map((item) => [item.proposal, item.entry_id]));

  if (proposals.length > 0 && isolated.skipped.length === proposals.length) {
    return {
      ...result(
        "tick run",
        4,
        `all ${proposals.length} candidate${proposals.length === 1 ? "" : "s"} failed validation; nothing was written`,
        {
          tick_id: tickId,
          skipped: isolated.skipped.map((item) => ({
            signal: item.proposal.finding.signal,
            class_key: item.proposal.finding.class_key,
            entry_id: item.entry_id,
            violations: item.violations.map((violation) => ({ code: violation.code, message: violation.message })),
          })),
        },
        isolated.skipped.flatMap((item) =>
          item.violations.slice(0, 5).map((violation) =>
            error(
              violation.code,
              `${item.proposal.finding.class_key}: ${violation.message}`,
              violation.why,
              violation.where,
              violation.what,
              violation.how,
            ),
          ),
        ),
        ["ratchet ledger lint"],
        [],
      ),
    };
  }

  const seenKeys = new Set(loaded.seenEvents.map((event) => `${event.source}:${event.id}`));
  const newSeen: SeenEvent[] = [];
  const addSeen = (source: string, id: string, at: string): void => {
    const key = `${source}:${id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    newSeen.push({ source, id, at, tick_id: tickId });
  };
  for (const commit of commits) addSeen("commits", commit.sha, commit.at);
  for (const pull of pulls) addSeen("prs", String(pull.number), pull.mergedAt);
  for (const issue of issues) addSeen("issues", String(issue.number), issue.updatedAt);
  for (const release of releases) addSeen("releases", release.id, release.at);
  for (const run of runs) addSeen("checks", run.id, run.at);

  const newAuditText = serializeAuditEvents([...loaded.auditEvents, ...applied.events]);
  const newSeenText = serializeSeenEvents([...loaded.seenEvents, ...newSeen], input.window.to);
  const after = analyzeLedger(snapshotFor(applied.shardDocs, newAuditText), settings, options.now);
  const lintErrors = after.violations.filter((item) => item.severity === "error");
  if (lintErrors.length > 0) {
    return {
      ...result(
        "tick run",
        4,
        `generated ledger has ${lintErrors.length} lint error${lintErrors.length === 1 ? "" : "s"}; nothing was written`,
        { tick_id: tickId, violations: lintErrors.slice(0, 20) },
        lintErrors.slice(0, 20).map((item) => error(item.code, item.message, item.why, item.where, item.what, item.how)),
        ["ratchet ledger lint"],
        [],
      ),
    };
  }

  const report: TickReport = {
    schema_version: 1,
    tick_id: tickId,
    repo: config.repo,
    status: allFailed ? "failed" : failedSources.length > 0 ? "partial" : "complete",

    window: { from: iso(reportWindow.from), to: iso(reportWindow.to), manual: options.since !== null },
    watermarks: Object.fromEntries(
      [...states.entries()].map(([source, state]) => [
        source,
        {
          before: previousWatermarks.has(source) ? (previousWatermarks.get(source) ?? null) : (state.before?.id ?? null),
          after: state.ok ? (state.afterId.length > 0 ? state.afterId : "0") : null,
        },
      ]),
    ),
    scanners: config.tick.signals.map((id) => ({ id, version: SCANNER_VERSION })),
    stats: {
      merged_prs: mergedPrs,
      classified_prs: classified,
      excluded_prs: excluded,
      findings: findings.length,
      new_candidates: proposals.filter((item) => item.action === "new_candidate").length,
      updated_entries: proposals.filter((item) => item.action === "add_evidence" || item.action === "verify_open").length,
      promotions_proposed: proposals.filter((item) => item.action === "propose_promotion").length,
      skipped_candidates: isolated.skipped.length,
      api_calls: reader.calls(),
    },
    coverage,
    classifications,
    findings: proposals.map((proposal) => ({
      signal: proposal.finding.signal,
      class_key: proposal.finding.class_key,
      entry_id: appliedById.get(proposal) ?? null,
      severity: proposal.finding.severity,
      proposal: proposal.action,
      evidence: proposal.finding.evidence,
      proposed_promotion: proposal.proposed_promotion,
    })),
    skipped: isolated.skipped.map((item) => ({
      signal: item.proposal.finding.signal,
      class_key: item.proposal.finding.class_key,
      entry_id: item.entry_id,
      proposal: item.proposal.action,
      violations: item.violations.map((violation) => ({ code: violation.code, message: violation.message })),
    })),
    errors: sourceErrors,
    cost: { model: null, tokens_in: 0, tokens_out: 0, usd: 0, api_calls: reader.calls() },
  };

  const reportAbsolute = join(options.root, options.reportDir);
  const markdownPath = join(reportAbsolute, `${tickId}.md`);
  const jsonText = renderTickJson(report);
  const markdownText = renderTickMarkdown({
    report,
    proposals: proposals.map((proposal) => ({ proposal })),
    dryRun: options.dryRun,
    retryCommands: failedSources.map(([source, state]) => `ratchet tick run --source ${source} --since ${iso(state.from)}`),
  });

  const rulesAfter = readNullable(join(loaded.ledgerAbsolute, "rules.yaml"));
  if (rulesBefore !== rulesAfter) {
    return failure(
      "tick run",
      4,
      "tick.rules_changed",
      "rules.yaml changed during the tick",
      "tick is not allowed to change rules; a concurrent writer makes the report irreproducible.",
      `${config.ledger.dir}/rules.yaml`,
      "revert the rules change and rerun; tick never edits rules.",
      "git diff -- docs/ledger/rules.yaml",
    );
  }

  const paths = [display(options.root, jsonPath), display(options.root, markdownPath)];
  if (!options.dryRun) {
    for (const [name, doc] of applied.shardDocs) {
      const original = loaded.shardDocs.get(name);
      const text = serializeShard(doc);
      if (original !== undefined && serializeShard(original) === text) continue;
      const file = loaded.snapshot.shardFiles.find((item) => shardNameOf(item.path) === name);
      const target = file === undefined ? join(options.root, shardFileOf(name)) : join(options.root, file.path);
      writeAtomic(target, text);
    }
    writeAtomic(jsonPath, jsonText);
    writeAtomic(markdownPath, markdownText);
    writeAtomic(watermarkPath(loaded.ledgerAbsolute), newWatermarksText);
    writeAtomic(seenEventsPath(loaded.ledgerAbsolute), newSeenText);
    writeAtomic(join(loaded.ledgerAbsolute, "state/audit.jsonl"), newAuditText);
  }

  let issueSync: IssueSyncResult | null = null;
  let issueError: TickIssueError | null = null;
  if (issueTracker !== null && !options.dryRun) {
    const entriesForIssues = issueEntryMap(applied, loaded);
    const issueSignals = new Map<string, import("../config").TickSignal>();
    for (const proposal of proposals) {
      const id = appliedById.get(proposal);
      if (id !== null && id !== undefined) issueSignals.set(id, proposal.finding.signal);
    }
    try {
      issueSync = await syncCandidateIssues(issueTracker, [...entriesForIssues.values()], { signals: issueSignals, tickId });
    } catch (caught) {
      if (caught instanceof TickIssueError) issueError = caught;
      else throw caught;
    }
  }

  const human: string[] = [];
  human.push(`ratchet tick · ${config.repo} · ${tickId}`);
  human.push(`window ${iso(reportWindow.from)} → ${iso(reportWindow.to)} (manual=${options.since !== null})`);
  human.push("");
  human.push("SOURCES");
  for (const [source, state] of [...states.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    human.push(`  ${source.padEnd(9)} ${(state.before?.id ?? "—").padEnd(12)} → ${(state.ok ? state.afterId : "—").padEnd(12)} ${String(state.events).padStart(3)} events  ${sourceStatus(source, state.ok)}`);
  }
  human.push("");
  human.push(`COVERAGE ${(coverage * 100).toFixed(1)}% (${classified + excluded}/${mergedPrs} merged PRs classified)`);
  human.push(`FINDINGS ${findings.length} (${proposals.filter((item) => item.action === "new_candidate").length} new candidate, ${proposals.filter((item) => item.action === "add_evidence").length} evidence, ${proposals.filter((item) => item.action === "propose_promotion").length} promotion proposals${isolated.skipped.length > 0 ? `, ${isolated.skipped.length} skipped` : ""})`);
  const skippedProposals = new Set(isolated.skipped.map((item) => item.proposal));
  for (const proposal of proposals) {
    if (skippedProposals.has(proposal)) continue;
    const entry = appliedById.get(proposal) ?? "(no entry)";
    human.push(`  ${proposal.finding.signal} ${proposal.action.padEnd(16)} ${entry.padEnd(16)} ${proposal.finding.class_key}`);
  }
  if (isolated.skipped.length > 0) {
    human.push("");
    human.push(`WARNINGS ${isolated.skipped.length} (candidate${isolated.skipped.length === 1 ? "" : "s"} not written; exit 4)`);
    for (const item of isolated.skipped) {
      human.push(`  ${item.proposal.finding.signal} ${item.proposal.action.padEnd(16)} ${(item.entry_id ?? "(no entry)").padEnd(16)} ${item.proposal.finding.class_key}`);
      for (const violation of item.violations) {
        human.push(`    ${violation.code}: ${violation.message}`);
        if (violation.what.length > 0) human.push(`    fix: ${violation.what}`);
        if (violation.how.length > 0) human.push(`    check: ${violation.how}`);
      }
    }
  }
  if (sourceErrors.length > 0) {
    human.push("");
    human.push("FAILED SOURCES");
    for (const item of sourceErrors) human.push(`  ${item.source}: ${item.code} ${item.message}`);
    for (const [source, state] of failedSources) human.push(`  retry: ratchet tick run --source ${source} --since ${iso(state.from)}`);
  }
  human.push("");
  if (options.dryRun) {
    human.push("DRY RUN — nothing written");
  } else {
    human.push("WROTE");
    const written = new Set<string>();
    for (const [name] of applied.shardDocs) {
      const original = loaded.shardDocs.get(name);
      const doc = applied.shardDocs.get(name);
      if (doc === undefined) continue;
      if (original !== undefined && serializeShard(original) === serializeShard(doc)) continue;
      const file = loaded.snapshot.shardFiles.find((item) => shardNameOf(item.path) === name);
      written.add(file?.path ?? shardFileOf(name));
    }
    for (const path of [...written, ...paths]) human.push(`  ${path}`);
    human.push(`  ${display(options.root, watermarkPath(loaded.ledgerAbsolute))}`);
    human.push(`  ${display(options.root, seenEventsPath(loaded.ledgerAbsolute))}`);
    human.push(`  ${display(options.root, join(loaded.ledgerAbsolute, "state/audit.jsonl"))}`);
  }

  if (issueSync !== null) {
    human.push("");
    human.push(`ISSUES ${issueSync.created} created, ${issueSync.closed} closed${issueSync.skipped_labels.length > 0 ? `; labels skipped: ${issueSync.skipped_labels.join(", ")}` : ""}`);
    for (const warning of issueSync.warnings) human.push(`  warning: ${warning}`);
  }
  if (issueError !== null) human.push(`ISSUE SYNC FAILED ${issueError.code}: ${issueError.message}`);

  const skippedCandidates = isolated.skipped.length;
  // A skipped candidate means the window found something the ledger could not
  // record. Reporting `complete` with exit 0 turns a lost event into a green
  // run, so it is a policy failure: write what passed, then exit 4.
  const exitCode: number = issueError !== null
    ? 5
    : allFailed
      ? sourceErrors.every((item) => item.code === "tick.api_error")
        ? 5
        : 4
      : failedSources.length > 0 && options.strict
        ? 4
        : coverage < config.tick.coverage_target
          ? 4
          : skippedCandidates > 0
            ? 4
            : 0;
  const warned = skippedCandidates > 0 ? `with ${skippedCandidates} warning${skippedCandidates === 1 ? "" : "s"}: ` : "";
  const skippedLabel = skippedCandidates > 0 ? ` · ${skippedCandidates} candidate${skippedCandidates === 1 ? "" : "s"} skipped` : "";
  const warnings = isolated.skipped.map((item) => ({
    code: item.violations[0]?.code ?? "tick.candidate_skipped",
    class_key: item.proposal.finding.class_key,
    entry_id: item.entry_id,
    codes: [...new Set(item.violations.map((violation) => violation.code))],
    message: item.violations[0]?.message ?? "candidate failed validation",
    what: item.violations[0]?.what ?? "",
    how: item.violations[0]?.how ?? "",
  }));
  const issueSuffix = issueError !== null
    ? ` · issues: failed (${issueError.code})`
    : issueSync !== null && (issueSync.created > 0 || issueSync.closed > 0)
      ? ` · issues: ${issueSync.created} created, ${issueSync.closed} closed`
      : "";
  const summary = (allFailed
    ? `failed: ${sourceErrors.length} sources could not be read`
    : failedSources.length > 0
      ? `${options.strict ? "partial (strict)" : "partial"}: ${warned}${okSources.length}/${states.size} sources advanced, ${findings.length} findings${skippedLabel}`
      : `complete: ${warned}${classified + excluded}/${mergedPrs} PRs classified, ${findings.length} findings${skippedLabel}`) + issueSuffix;

  return result(
    "tick run",
    exitCode,
    summary,
    {
      tick_id: tickId,
      repo: config.repo,
      status: report.status,
      window: report.window,
      watermarks: report.watermarks,
      stats: report.stats,
      coverage,
      classifications,
      findings: report.findings,
      skipped: report.skipped,
      warnings,
      errors: report.errors,
      paths: options.dryRun ? [] : paths,
      issues: issueError !== null ? { status: "failed", error: issueError.code } : issueSync === null ? { status: options.issues === true ? "skipped" : "disabled" } : { status: "synced", ...issueSync },
      issue_error: issueError === null ? null : { code: issueError.code, message: issueError.message, retryable: issueError.retryable },
      cost: report.cost,
    },
    [
      ...sourceErrors.map((item) =>
        error(
          item.code,
          `${item.source}: ${item.message}`,
          "a failed source means its events were never classified; pretending it passed would understate red-on-main and repeat-fix signals.",
          `source ${item.source} (retryable=${String(item.retryable)})`,
          `confirm token and rate limit, then rerun \`ratchet tick run --source ${item.source} --since ${report.window.from}\`.`,
          `ratchet tick run --source ${item.source} --dry-run --json`,
        ),
      ),
      ...(issueError === null
        ? []
        : [
            error(
              issueError.code,
              issueError.message,
              "candidate issues are the tracking surface for the tick; a ledger-only candidate is invisible to the person who must fix it.",
              `${config.repo} issues`,
              "grant issues:write to the token, fix the issue API error, then rerun `ratchet tick run --issues`; existing issues are deduplicated by marker.",
              "gh auth token",
            ),
          ]),
      ...isolated.skipped.slice(0, 5).flatMap((item) =>
        item.violations.slice(0, 1).map((violation) =>
          error(
            violation.code,
            `${item.proposal.finding.class_key}: ${violation.message}`,
            violation.why,
            violation.where,
            violation.what,
            violation.how,
          ),
        ),
      ),
    ],
    options.dryRun ? [] : [`git add ${config.ledger.dir} ${options.reportDir}`, `git commit -m "tick: ${tickId}"`],
    human,
  );
}
