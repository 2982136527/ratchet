import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ConfigError, loadConfig, type RatchetConfig } from "../../config";
import { findGitRoot, runGit } from "../../config/git";
import { resolveGitHubToken } from "../../gate/github";
import { contentEntryId, entryIdForm, evidenceIdentity, promotedId, ruleIdForm } from "../../ledger/ids";
import {
  analyzeLedger,
  derivedSunsetAt,
  entryAgeDays,
  validateEntry,
  validateRule,
  type Analysis,
  type EntryRecord,
  type LedgerSettings,
  type LedgerSnapshot,
  type SnapshotFile,
} from "../../ledger/lint";
import {
  parseEntry,
  parseGuards,
  parseRules,
  serializeArchive,
  serializeGuards,
  serializeRules,
  serializeShard,
  type Report,
} from "../../ledger/docs";
import {
  emptyGuardsDoc,
  emptyRulesDoc,
  type Entry,
  type Evidence,
  type Guard,
  type GuardsDoc,
  type RetireReason,
  type ReviewBasis,
  type Rule,
  type RulesDoc,
  type Severity,
} from "../../ledger/model";
import { RETIRE_REASONS } from "../../ledger/model";
import {
  addDays,
  evidenceKey,
  evidenceRef,
  instantDate,
  nowIso,
  parseEvidenceSpec,
  parseInstant,
  utcDate,
} from "../../ledger/evidence";
import { ledgerFailure, type LedgerFailure, type Violation } from "../../ledger/messages";
import { entryJson, filterEntries, renderEntryCard, renderEntryShort, sortEntries, type ListContext } from "../../ledger/list";
import { verifyPromotionReview, type GitHubTransport } from "../../ledger/github";
import { verifyPromotedEntries } from "../../ledger/verify";
import { parseStates } from "../../ledger/list";
import { parseYamlText } from "../../ledger/yaml";
import type { CommandResult, ExitCode, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";
import { spawnSync } from "../../runtime";

type LedgerCommand = Extract<Command, { kind: `ledger-${string}` }>;

export interface Context {
  root: string;
  cwd: string;
  ledgerDir: string;
  ledgerAbsolute: string;
  config: RatchetConfig;
  settings: LedgerSettings;
  snapshot: LedgerSnapshot;
  analysis: Analysis;
  today: Date;
}

type Loaded = { ok: true; context: Context } | { ok: false; failure: CommandResult };

const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REVIEWER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;

function toCliError(value: LedgerFailure): ReturnType<typeof error> {
  return error(value.code, value.message, value.why, value.where, value.what, value.how);
}

function failureResult(
  command: string,
  exitCode: ExitCode,
  failures: LedgerFailure[],
  data: Record<string, unknown> = {},
): CommandResult {
  const first = failures[0]?.message ?? "ledger command failed";
  return result(command, exitCode, first, data, failures.map(toCliError), [], []);
}

function violationsToFailures(violations: Violation[]): LedgerFailure[] {
  return violations.map((item) => ({
    code: item.code,
    message: item.message,
    why: item.why,
    where: item.where,
    what: item.what,
    how: item.how,
  }));
}

function readText(absolute: string): string | null {
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
}

function yamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yaml"))
    .sort();
}

function displayPath(root: string, absolute: string): string {
  const relative = absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute;
  return relative;
}

function buildSnapshot(root: string, ledgerAbsolute: string, ledgerDir: string): LedgerSnapshot {
  const shardDir = join(ledgerAbsolute, "shards");
  const archiveDir = join(ledgerAbsolute, "archive");
  const shardFiles: SnapshotFile[] = yamlFiles(shardDir).map((name) => ({
    path: displayPath(root, join(shardDir, name)),
    text: readFileSync(join(shardDir, name), "utf8"),
  }));
  const archiveFiles: SnapshotFile[] = yamlFiles(archiveDir).map((name) => ({
    path: displayPath(root, join(archiveDir, name)),
    text: readFileSync(join(archiveDir, name), "utf8"),
  }));
  return {
    repoRoot: root,
    ledgerDir,
    indexText: readText(join(ledgerAbsolute, "index.yaml")),
    shardFiles,
    archiveFiles,
    rulesText: readText(join(ledgerAbsolute, "rules.yaml")),
    guardsText: readText(join(ledgerAbsolute, "guards.yaml")),
    watermarksText: readText(join(ledgerAbsolute, "state", "watermarks.yaml")),
    breakGlassText: readText(join(ledgerAbsolute, "state", "break-glass.yaml")),
    auditText: readText(join(ledgerAbsolute, "state", "audit.jsonl")) ?? "",
    agentsText: readText(join(root, "AGENTS.md")),
    agentRegistryText: readText(join(ledgerAbsolute, "agents.yaml")),
  };
}

export function loadContext(global: GlobalOptions, ledgerPathOverride: string | null, cwd: string): Loaded {
  const root = findGitRoot(cwd) ?? cwd;
  let config: RatchetConfig;
  try {
    config = loadConfig(root, global.config ?? undefined);
  } catch (caught) {
    if (caught instanceof ConfigError) {
      return {
        ok: false,
        failure: failureResult("ledger", 3, [
          ledgerFailure("ledger.config", caught.message, {
            path: `${root}/ratchet.yaml`,
            where: `${root}/ratchet.yaml`,
            what: "Run `ratchet init` to create ratchet.yaml, or pass --config.",
            how: "ratchet init --dry-run",
          }),
        ]),
      };
    }
    throw caught;
  }
  const ledgerAbsolute = ledgerPathOverride === null ? join(root, config.ledger.dir) : resolve(cwd, ledgerPathOverride);
  const ledgerDir = displayPath(root, ledgerAbsolute);
  const settings: LedgerSettings = {
    repo: config.repo,
    budget: config.ledger.budget,
    sunset_days: config.ledger.sunset_days,
    review: config.review,
    promotion: config.ledger.promotion,
    pathExists: (relativePath: string) => existsSync(join(root, relativePath)),
  };
  const today = new Date();
  const snapshot = buildSnapshot(root, ledgerAbsolute, ledgerDir);
  const analysis = analyzeLedger(snapshot, settings, today);
  return { ok: true, context: { root, cwd, ledgerDir, ledgerAbsolute, config, settings, snapshot, analysis, today } };
}

function detectHandle(explicit: string | null, root: string): string | null {
  if (explicit !== null) return HANDLE.test(explicit) ? explicit : null;
  const env = process.env.RATCHET_USER;
  if (env !== undefined && HANDLE.test(env)) return env;
  const gh = spawnSync(["gh", "api", "user", "--jq", ".login"], { timeout: 4000 });
  if (gh.exitCode === 0) {
    const handle = gh.stdout.toString().trim();
    if (HANDLE.test(handle)) return handle;
  }
  const git = runGit(root, ["config", "user.name"]);
  if (git.ok && HANDLE.test(git.stdout)) return git.stdout;
  return null;
}

function handleFailure(command: string, root: string, explicit: string | null, data: Record<string, unknown>): CommandResult | null {
  const handle = detectHandle(explicit, root);
  if (handle !== null) return null;
  return failureResult(command, 3, [
    ledgerFailure("promotion.self_review", explicit === null ? "cannot determine a human GitHub handle" : `invalid GitHub handle: ${explicit}`, {
      path: "ratchet.yaml",
      where: explicit === null ? "RATCHET_USER, git config user.name, or --by" : "--by",
      what: "Pass --by <github-login> or set RATCHET_USER; bots and empty handles cannot review or author ledger changes.",
      how: "git config user.name",
    }),
  ], data);
}

function backupReviewers(context: Context): Set<string> {
  const backups = new Set<string>();
  for (const owner of context.analysis.index?.owners ?? []) {
    if (owner.backup !== null && owner.backup.length > 0) backups.add(owner.backup.toLowerCase());
  }
  return backups;
}

function evidenceSummary(entry: Entry, pr: string | null): string {
  const refs = entry.evidence
    .slice(0, 3)
    .map((evidence) => evidenceRef(evidence) ?? evidence.type);
  return `${pr ?? "no PR"}${refs.length > 0 ? `; entry evidence ${refs.join(", ")}` : ""}`;
}

function githubToken(): string | null {
  try {
    return resolveGitHubToken()?.token ?? null;
  } catch {
    return null;
  }
}

function liveGitHubTransport(token: string): GitHubTransport {
  return {
    async get(path: string) {
      const response = await fetch(`https://api.github.com${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "ratchet",
        },
        signal: AbortSignal.timeout(15_000),
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    },
  };
}

function dirtyTree(root: string, ledgerDir: string): string[] {
  const status = runGit(root, ["status", "--porcelain", "--", ledgerDir]);
  if (!status.ok) return [];
  return status.stdout.split("\n").filter((line) => line.length > 0);
}

function dirtyFailure(command: string, root: string, ledgerDir: string, lines: string[]): CommandResult {
  return failureResult(command, 6, [
    ledgerFailure("dirty.tree", `${ledgerDir} has ${lines.length} uncommitted change(s)`, {
      path: ledgerDir,
      where: `${root}/${ledgerDir}`,
      what: "Commit or stash the ledger changes, then rerun; use --allow-dirty only for local experiments.",
      how: `git status --short -- ${ledgerDir}`,
    }),
  ]);
}

function writeOut(root: string, path: string, text: string): void {
  const absolute = path.startsWith("/") ? path : join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, text, "utf8");
}

function shardPathFor(analysis: Analysis, context: Context, shardName: string): string {
  const record = analysis.shardStats.find((stat) => stat.shard === shardName);
  if (record !== undefined) return record.path;
  const indexed = analysis.index?.shards.find((shard) => shard.name === shardName);
  if (indexed !== undefined) return `${context.ledgerDir}/${indexed.path}`;
  return `${context.ledgerDir}/shards/${shardName}.yaml`;
}

function firstEvidenceIdentity(entry: Entry): string {
  const first = entry.evidence[0];
  return first === undefined ? entry.class_key : evidenceIdentity(first);
}


const SEVERITY_ORDER: Record<Severity, number> = { S1: 0, S2: 1, S3: 2 };

function sortForWrite(entries: Entry[], sunsetDays: number): Entry[] {
  return [...entries].sort((left, right) => {
    const severity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    if (severity !== 0) return severity;
    const leftSunset = derivedSunsetAt(left, sunsetDays);
    const rightSunset = derivedSunsetAt(right, sunsetDays);
    if (leftSunset !== rightSunset) return leftSunset < rightSunset ? -1 : 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

function maxObserved(evidence: Evidence[]): string {
  let best: string | null = null;
  let bestTime = -1;
  for (const item of evidence) {
    const time = parseInstant(item.observed_at);
    if (time !== null && time > bestTime) {
      bestTime = time;
      best = item.observed_at;
    }
  }
  return best ?? "";
}

function auditEvent(context: Context, action: string, target: string, actor: string, reason: string, before: unknown, after: unknown): string {
  const existing = context.snapshot.auditText.split("\n").filter((line) => line.trim().length > 0);
  const id = `A-${Date.now()}-${String((existing.length + 1) % 100).padStart(2, "0")}`;
  return `${JSON.stringify({
    id,
    at: nowIso(context.today),
    actor,
    action,
    target,
    before,
    after,
    reason,
    pr: null,
    tick_id: null,
  })}\n`;
}

function appendAudit(context: Context, line: string): void {
  const existing = context.snapshot.auditText;
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? `${existing}\n` : existing;
  writeOut(context.root, `${context.ledgerDir}/state/audit.jsonl`, `${prefix}${line}`);
}

const BUDGET_CODES = new Set(["shard.over_budget", "session.over_budget", "promotion.rules_over_budget"]);

function lintResult(analysis: Analysis, strict: boolean, budgetOnly = false): CommandResult {
  if (analysis.index === null) {
    const missing = analysis.violations.find((item) => item.code === "ledger.missing") ?? analysis.violations[0];
    return failureResult(
      "ledger lint",
      3,
      missing === undefined
        ? [ledgerFailure("ledger.missing", `${analysis.ledgerDir}/index.yaml is missing`, { path: analysis.ledgerDir })]
        : violationsToFailures([missing]),
      { path: analysis.ledgerDir },
    );
  }
  const relevant = budgetOnly ? analysis.violations.filter((item) => BUDGET_CODES.has(item.code)) : analysis.violations;
  const errors = relevant.filter((item) => item.severity === "error");
  const warnings = relevant.filter((item) => item.severity === "warning");
  const exitCode: ExitCode = errors.length > 0 ? 4 : strict && warnings.length > 0 ? 4 : 0;
  const legacy = analysis.counts.legacy_ids > 0 ? ` · ${analysis.counts.legacy_ids} legacy ids` : "";
  const human = [
    `${analysis.ledgerDir} · ${analysis.counts.entries} entries · ${analysis.counts.shards} shards · ${analysis.counts.rules} rules · ${analysis.counts.guards} guards${legacy}`,
    "",
    ...relevant.flatMap((item) => [
      `  ${item.severity === "error" ? "✗" : "!"} ${item.entry_id ?? item.path}  ${item.code}`,
      `      ${item.message}`,
    ]),
  ];
  if (relevant.length > 0) human.push("");
  const summary = `${errors.length} error${errors.length === 1 ? "" : "s"} · ${warnings.length} warning${warnings.length === 1 ? "" : "s"} · exit ${exitCode}`;
  return result(
    "ledger lint",
    exitCode,
    summary,
    {
      path: analysis.ledgerDir,
      entries: analysis.counts.entries,
      archived: analysis.counts.archived,
      shards: analysis.counts.shards,
      rules: analysis.counts.rules,
      guards: analysis.counts.guards,
      legacy_ids: analysis.counts.legacy_ids,
      budget_only: budgetOnly,
      violations: relevant,
      session: analysis.session,
      shard_stats: analysis.shardStats,
    },
    errors.map(toCliError),
    [],
    human,
  );
}

function findingsResult(command: string, failures: LedgerFailure[], data: Record<string, unknown> = {}): CommandResult {
  return failureResult(command, failures[0]?.code === "dirty.tree" ? 6 : failures.length > 0 && failures[0]?.code.startsWith("evidence") ? 4 : 4, failures, data);
}

export async function runLedger(command: LedgerCommand, global: GlobalOptions): Promise<CommandResult> {
  const cwd = process.cwd();
  if (command.kind === "ledger-lint") {
    const loaded = loadContext(global, command.path, cwd);
    if (!loaded.ok) return loaded.failure;
    if (command.online) {
      return failureResult("ledger lint", 5, [
        ledgerFailure("ledger.online_unavailable", "--online evidence checks are not wired in v0.1", {
          path: loaded.context.ledgerDir,
          where: "ratchet ledger lint --online",
          what: "Run without --online for the structural checks; exact-SHA CI evidence is gate verify's job.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    return lintResult(loaded.context.analysis, command.strict, command.budget);
  }
  if (command.kind === "ledger-add") {
    const loaded = loadContext(global, null, cwd);
    if (!loaded.ok) return loaded.failure;
    return runAdd(command, loaded.context);
  }
  if (command.kind === "ledger-promote") {
    const loaded = loadContext(global, null, cwd);
    if (!loaded.ok) return loaded.failure;
    return runPromote(command, loaded.context);
  }
  if (command.kind === "ledger-retire") {
    const loaded = loadContext(global, null, cwd);
    if (!loaded.ok) return loaded.failure;
    return runRetire(command, loaded.context);
  }
  if (command.kind === "ledger-verify") {
    const loaded = loadContext(global, command.path, cwd);
    if (!loaded.ok) return loaded.failure;
    return runVerify(command, loaded.context);
  }
  const loaded = loadContext(global, null, cwd);
  if (!loaded.ok) return loaded.failure;
  return runList(command, loaded.context);
}

function runAdd(command: Extract<LedgerCommand, { kind: "ledger-add" }>, context: Context): CommandResult {
  const commandName = "ledger add";
  if (context.analysis.index === null) {
    return failureResult(commandName, 3, [
      ledgerFailure("ledger.missing", `${context.ledgerDir}/index.yaml is missing or unreadable`, {
        path: `${context.ledgerDir}/index.yaml`,
        what: "Run `ratchet init` in this repository, then retry.",
        how: "ratchet init --dry-run",
      }),
    ]);
  }
  if (!command.dryRun && !command.allowDirty) {
    const dirty = dirtyTree(context.root, context.ledgerDir);
    if (dirty.length > 0) return dirtyFailure(commandName, context.root, context.ledgerDir, dirty);
  }

  const before = handleFailure(commandName, context.root, command.by, {});
  if (before !== null) return before;
  const by = detectHandle(command.by, context.root) as string;
  const now = nowIso(context.today);

  let entry: Entry | null = null;
  let parseFailures: LedgerFailure[] = [];

  if (command.from !== null) {
    const text = command.from === "-" ? readFileSync(0, "utf8") : readText(resolve(context.cwd, command.from));
    if (text === null) {
      return failureResult(commandName, 3, [
        ledgerFailure("ledger.missing", `cannot read ${command.from}`, {
          path: command.from,
          where: command.from,
          what: "Pass an existing YAML file or `-` for stdin.",
          how: "ratchet ledger add --from entry.yaml --dry-run",
        }),
      ]);
    }
    let raw: unknown;
    try {
      raw = parseYamlText(text);
    } catch (caught) {
      return failureResult(commandName, 3, [
        ledgerFailure("schema.invalid", `cannot parse ${command.from}: ${caught instanceof Error ? caught.message : String(caught)}`, {
          path: command.from,
          where: command.from,
          what: "Fix the YAML, then rerun; unknown fields are rejected on purpose.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    const reported: Violation[] = [];
    const report: Report = (code, message, options) => {
      reported.push({
        code,
        severity: options.severity ?? "error",
        entry_id: options.entryId ?? null,
        path: options.path,
        line: options.line ?? null,
        message,
        why: ledgerFailure(code, message, options).why,
        where: ledgerFailure(code, message, options).where,
        what: ledgerFailure(code, message, options).what,
        how: ledgerFailure(code, message, options).how,
      });
    };
    entry = parseEntry(raw, command.from, report, null, true);
    parseFailures = violationsToFailures(reported);
    if (entry === null || parseFailures.some((item) => item.code === "schema.invalid")) {
      return findingsResult(commandName, parseFailures.length > 0 ? parseFailures : [
        ledgerFailure("schema.invalid", `${command.from} is not an entry document`, { path: command.from }),
      ]);
    }
    if (command.authorAgent !== null) entry = { ...entry, author_agent: command.authorAgent };
    if (entry.state !== "candidate") {
      return failureResult(commandName, 3, [
        ledgerFailure("promotion.incomplete", `${entry.id} is ${entry.state}; add only creates candidates`, {
          path: command.from,
          where: command.from,
          what: "Remove promoted/retired, or add the incident through promote/retire instead.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
  } else {
    if (command.statement === null || command.why === null || command.entryKind === null || command.classKey === null) {
      return failureResult(commandName, 2, [
        ledgerFailure("schema.invalid", "ledger add requires --statement, --why, --kind, and --class-key", {
          path: "the command line",
          where: "docs/cli.md §5.1 (--statement / --why / --kind / --class-key)",
          what: "Pass all four, or use --from <file> with a complete YAML entry.",
          how: "ratchet ledger add --from entry.yaml --dry-run",
        }),
      ]);
    }
    const shardName = command.shard ?? "core";
    const shardIndex = context.analysis.index.shards.find((shard) => shard.name === shardName);
    if (shardIndex === undefined) {
      return failureResult(commandName, 3, [
        ledgerFailure("shard.unknown", `unknown shard ${shardName}`, {
          path: `${context.ledgerDir}/index.yaml`,
          where: `${context.ledgerDir}/index.yaml`,
          what: "Add the shard to index.yaml, or pass --shard with an indexed name.",
          how: "ratchet ledger ls --shard <name>",
        }),
      ]);
    }
    const owner = command.owner ?? shardIndex.owner;

    if (command.evidence.length === 0) {
      return failureResult(commandName, 4, [
        ledgerFailure("evidence.empty", "no incident link: evidence[] is empty, so this entry is an opinion", {
          path: `${context.ledgerDir}/shards/${shardIndex.path.replace(/^shards\//, "")}`,
          where: "--evidence (docs/data-model.md §4.4)",
          what: "Add the incident that proves it happened: --evidence commit:<owner/repo>@<40-hex>, --evidence pr:<owner/repo>#<n>, issue:<owner/repo>#<n>, release:<owner/repo>@<tag>, or check:<owner/repo>@<run-id>.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    if (command.evidence.length > 1) {
      return failureResult(commandName, 2, [
        ledgerFailure("schema.invalid", "--evidence accepts one item; use --from for multiple", {
          path: "the command line",
          where: "docs/cli.md §1.5 (--evidence / --from)",
          what: "Write the entry YAML with evidence[] and pass --from <file>.",
          how: "ratchet ledger add --from entry.yaml --dry-run",
        }),
      ]);
    }
    if (command.observedAt === null) {
      return failureResult(commandName, 2, [
        ledgerFailure("schema.invalid", "--evidence requires --observed-at <ISO8601>", {
          path: "the command line",
          where: "docs/cli.md §1.5 (--observed-at)",
          what: "Pass the UTC time of the incident, for example 2026-10-05T16:10:15Z.",
          how: "date -u +%Y-%m-%dT%H:%M:%SZ",
        }),
      ]);
    }
    if (parseInstant(command.observedAt) === null) {
      return failureResult(commandName, 3, [
        ledgerFailure("evidence.ref_missing", `--observed-at is not ISO 8601: ${command.observedAt}`, {
          path: "the command line",
          where: "docs/cli.md §1.5 (--observed-at)",
          what: "Use a UTC timestamp such as 2026-10-05T16:10:15Z.",
          how: "date -u +%Y-%m-%dT%H:%M:%SZ",
        }),
      ]);
    }
    const parsedEvidence = parseEvidenceSpec(command.evidence[0] as string, command.observedAt);
    if (!parsedEvidence.ok) {
      return failureResult(commandName, 4, [
        ledgerFailure(parsedEvidence.code, parsedEvidence.message, {
          path: "the command line",
          where: "--evidence",
          what: "Use <type>:<owner/repo>@<ref> or a canonical GitHub URL; commit refs are 40 lowercase hex.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    const evidence = [parsedEvidence.evidence];
    const dates = command.entryKind === "seen" ? (command.dates.length > 0 ? command.dates : [...new Set(evidence.map((item) => instantDate(item.observed_at)).filter((item): item is string => item !== null))]) : [];
    const since = command.entryKind === "open_since" ? command.since ?? instantDate(command.observedAt) : null;
    entry = {
      id: command.id ?? "",
      statement: command.statement,
      why: command.why,
      kind: command.entryKind,
      class_key: command.classKey,
      severity: command.severity ?? "S3",
      evidence,
      dates,
      since,
      last_verified: command.entryKind === "open_since" ? since : null,
      last_evidence_at: maxObserved(evidence),
      state: "candidate",
      owner,
      shard: shardName,
      cross_refs: [],
      created_by: by,
      author_agent: command.authorAgent,
      source: null,
      attested_at_commit: null,
      promoted: null,
      retired: null,
      supersedes: [],
      legacy: null,
      version: 1,
      created_at: now,
      updated_at: now,
    };
  }

  if (entry === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("schema.invalid", "no entry was provided", { path: "the command line" }),
    ]);
  }

  const shardName = command.shard ?? (entry.shard.length > 0 ? entry.shard : "core");
  const shardIndex = context.analysis.index.shards.find((shard) => shard.name === shardName);
  if (shardIndex === undefined) {
    return failureResult(commandName, 3, [
      ledgerFailure("shard.unknown", `unknown shard ${shardName}`, {
        path: `${context.ledgerDir}/index.yaml`,
        where: `${context.ledgerDir}/index.yaml`,
        what: "Add the shard to index.yaml, or pass --shard with an indexed name.",
        how: "ratchet ledger lint",
      }),
    ]);
  }

  const filled: Entry = {
    ...entry,
    id: command.id ?? (entry.id.length > 0 ? entry.id : contentEntryId(shardName, entry.class_key, firstEvidenceIdentity(entry))),
    shard: shardName,
    owner: command.owner ?? (entry.owner.length > 0 ? entry.owner : shardIndex.owner),
    created_by: entry.created_by.length > 0 ? entry.created_by : by,
    created_at: entry.created_at.length > 0 ? entry.created_at : now,
    updated_at: now,
    version: 1,
    state: "candidate",
    last_evidence_at: maxObserved(entry.evidence),
  };
  if (entry.kind === "seen") {
    const available = [...new Set(entry.evidence.map((item) => instantDate(item.observed_at)).filter((item): item is string => item !== null))];
    filled.dates = entry.dates.length > 0 ? entry.dates : available.sort();
    filled.since = null;
    filled.last_verified = null;
  } else {
    filled.dates = [];
    filled.since = entry.since ?? [...new Set(entry.evidence.map((item) => instantDate(item.observed_at)).filter((item): item is string => item !== null))].sort()[0] ?? null;
    filled.last_verified = filled.since;
  }

  if (command.observedAt !== null && entry.evidence.length === 1) {
    filled.evidence[0] = { ...(filled.evidence[0] as Evidence), observed_at: command.observedAt };
    filled.last_evidence_at = maxObserved(filled.evidence);
    if (filled.kind === "seen" && command.dates.length === 0) {
      filled.dates = [instantDate(command.observedAt) ?? ""];
    }
  }
  filled.dates = [...new Set(filled.dates)].sort();

  if (entryIdForm(filled.id, shardName) === null) {
    return failureResult(commandName, 3, [
      ledgerFailure("id.invalid", `invalid entry id: ${filled.id}`, {
        path: `${context.ledgerDir}/index.yaml`,
        where: `${context.ledgerDir}/shards/${shardIndex.path}`,
        what: "Omit --id to get the content-addressed id (L-<shard>-<12 hex>), or pass L-<shard>-<12 hex>[-slug] yourself.",
        how: "ratchet ledger lint",
      }),
    ]);
  }
  const allIds = new Set([...context.analysis.entries, ...context.analysis.archived].map((record) => record.entry.id));
  const archivedIds = new Set(context.analysis.archived.map((record) => record.entry.id));
  if (archivedIds.has(filled.id)) {
    return failureResult(commandName, 6, [
      ledgerFailure("id.reused", `${filled.id} is already used by a tombstone`, {
        path: `${context.ledgerDir}/archive/${filled.id}.yaml`,
        where: `${context.ledgerDir}/archive/${filled.id}.yaml`,
        what: "Choose the next unused number; archived IDs are never reused.",
        how: "ratchet ledger list --state retired",
      }),
    ]);
  }
  if (allIds.has(filled.id)) {
    const existing = [...context.analysis.entries, ...context.analysis.archived].find((record) => record.entry.id === filled.id);
    if (existing !== undefined && sameIncident(existing.entry, filled)) {
      return result(
        commandName,
        0,
        `unchanged ${existing.entry.id}  [${existing.entry.severity}] candidate  ${existing.entry.shard}`,
        { deduplicated: true, entry: entryJson(existing.entry, listContext(context)), dry_run: command.dryRun },
        [],
        [],
        [`unchanged ${existing.entry.id}: the same content-addressed id and evidence already exist`],
      );
    }
    return failureResult(commandName, 6, [
      ledgerFailure("id.duplicate", `${filled.id} already exists with different content`, {
        path: shardPathFor(context.analysis, context, shardName),
        what: "Omit --id to get the content-addressed id for this class_key and evidence, or pick an unused id with a slug suffix.",
        how: "ratchet ledger list --json",
      }),
    ]);
  }

  const duplicate = context.analysis.entries.find((record) => record.entry.class_key === filled.class_key);
  if (duplicate !== undefined) {
    if (sameIncident(duplicate.entry, filled)) {
      return result(
        commandName,
        0,
        `unchanged ${duplicate.entry.id}  [${duplicate.entry.severity}] candidate  ${duplicate.entry.shard}`,
        { deduplicated: true, entry: entryJson(duplicate.entry, listContext(context)), dry_run: command.dryRun },
        [],
        [],
        [`unchanged ${duplicate.entry.id}: the same incident, evidence, and class_key already exist`],
      );
    }
    return failureResult(commandName, 6, [
      ledgerFailure("class.duplicate", `class_key ${filled.class_key} already belongs to ${duplicate.entry.id}`, {
        path: duplicate.path,
        entryId: duplicate.entry.id,
        where: `${duplicate.path} (${duplicate.entry.id})`,
        what: `Append ${evidenceRef(filled.evidence[0] as Evidence)} with its observed_at and date to ${duplicate.path}, then rerun lint; do not create a second entry.`,
        how: `ratchet ledger list --class-key ${filled.class_key}`,
      }),
    ]);
  }

  const violations = validateEntry(filled, {
    path: shardPathFor(context.analysis, context, shardName),
    shardName,
    index: context.analysis.index,
    settings: context.settings,
    today: context.today,
    rules: context.analysis.rulesDoc.rules,
    activeEntries: [...context.analysis.entries.map((record) => record.entry), filled],
    archivedEntries: context.analysis.archived.map((record) => record.entry),
    guardIds: new Set(context.analysis.guardsDoc.guards.map((guard) => guard.id)),
    agents: context.analysis.agents,
    archived: false,
  });
  if (violations.length > 0) {
    return failureResult(commandName, 4, violationsToFailures(violations), { entry: entryJson(filled, listContext(context)) });
  }

  const path = shardPathFor(context.analysis, context, shardName);
  const existing = context.analysis.entries.filter((record) => record.shardName === shardName).map((record) => record.entry);
  const shardDoc = {
    schema_version: 1 as const,
    shard: shardName,
    updated_at: now,
    entries: sortForWrite([...existing, filled], context.settings.sunset_days),
  };
  const shardText = serializeShard(shardDoc);
  const budgetProblem = shardBudgetProblem(shardText, shardDoc.entries.length, context);
  if (budgetProblem !== null) {
    return failureResult(commandName, 4, [budgetProblem], { entry: entryJson(filled, listContext(context)) });
  }

  const tempSnapshot: LedgerSnapshot = {
    ...context.snapshot,
    shardFiles: replaceShardFile(context.snapshot.shardFiles, path, shardText),
  };
  const tempAnalysis = analyzeLedger(tempSnapshot, context.settings, context.today);
  const session = tempAnalysis.violations.find((item) => item.code === "session.over_budget");
  if (session !== undefined) {
    return failureResult(commandName, 4, violationsToFailures([session]), { entry: entryJson(filled, listContext(context)) });
  }

  const nextCommands = filled.kind === "seen"
    ? [`git add ${context.ledgerDir} && git commit -m "ledger: add ${filled.id}"`, `ratchet ledger promote ${filled.id} --reviewed-by <second-handle> --online --pr <owner/repo#n> --scope '<glob>' --mechanizable false --reason-code JUDGMENT --manual-question '<question>' --manual-where '<file:line>'`]
    : [`git add ${context.ledgerDir} && git commit -m "ledger: add ${filled.id}"`, `ratchet ledger list --class-key ${filled.class_key}`];

  if (!command.dryRun) {
    writeOut(context.root, path, shardText);
    appendAudit(context, auditEvent(context, "add", filled.id, by, `added ${filled.evidence.length} evidence item(s) for ${filled.class_key}`, { state: "absent" }, { state: "candidate" }));
  }

  const sunset = derivedSunsetAt(filled, context.settings.sunset_days);
  const countLine =
    filled.kind === "seen"
      ? `Seen ${filled.dates.length}× (${filled.dates.join(", ")})`
      : `Open since ${filled.since ?? "?"} · last verified ${filled.last_verified ?? "?"} · Seen 0×`;
  const human = [
    `${command.dryRun ? "would create" : "created"} ${filled.id}  [${filled.severity}] candidate  ${filled.shard}  owner=${filled.owner}`,
    `  ${countLine} · last evidence ${instantDate(filled.last_evidence_at) ?? "?"} · sunset ${sunset}`,
    `  ｜${filled.statement}`,
    `  ｜Why: ${filled.why}`,
    "",
    "Next:",
    ...nextCommands.map((value) => `  ${value}`),
  ];

  return result(
    commandName,
    0,
    `${command.dryRun ? "would create" : "created"} ${filled.id}  [${filled.severity}] candidate  ${filled.shard}`,
    {
      dry_run: command.dryRun,
      deduplicated: false,
      path,
      entry: entryJson(filled, listContext(context)),
      session: tempAnalysis.session,
    },
    [],
    nextCommands,
    human,
  );
}

function sameIncident(left: Entry, right: Entry): boolean {
  const leftRefs = left.evidence.map(evidenceKey).sort().join(",");
  const rightRefs = right.evidence.map(evidenceKey).sort().join(",");
  return (
    left.statement === right.statement &&
    left.why === right.why &&
    left.kind === right.kind &&
    left.class_key === right.class_key &&
    left.severity === right.severity &&
    leftRefs === rightRefs &&
    left.dates.join(",") === right.dates.join(",") &&
    left.since === right.since
  );
}

function replaceShardFile(files: SnapshotFile[], path: string, text: string): SnapshotFile[] {
  const found = files.some((file) => file.path === path);
  if (!found) return [...files, { path, text }];
  return files.map((file) => (file.path === path ? { ...file, text } : file));
}

function shardBudgetProblem(text: string, entries: number, context: Context): LedgerFailure | null {
  const lines = text.replace(/\n$/, "").split("\n").length;
  const bytes = Buffer.byteLength(text, "utf8");
  const budget = context.settings.budget;
  const over: string[] = [];
  if (lines > budget.shard_max_lines) over.push(`${lines}/${budget.shard_max_lines} lines`);
  if (entries > budget.shard_max_entries) over.push(`${entries}/${budget.shard_max_entries} entries`);
  if (bytes > budget.shard_max_bytes) over.push(`${bytes}/${budget.shard_max_bytes} bytes`);
  if (over.length === 0) return null;
  return ledgerFailure("shard.over_budget", `the shard would be over budget: ${over.join(", ")}`, {
    path: context.ledgerDir,
    where: "the target shard",
    what: "Merge entries with the same class_key, or retire stale entries; do not raise shard_max_lines.",
    how: "ratchet ledger lint",
  });
}

function listContext(context: Context): ListContext {
  return {
    sunsetDays: context.settings.sunset_days,
    today: context.today,
    rules: context.analysis.rulesDoc.rules,
    guards: context.analysis.guardsDoc.guards,
  };
}

async function runPromote(command: Extract<LedgerCommand, { kind: "ledger-promote" }>, context: Context): Promise<CommandResult> {
  const commandName = "ledger promote";
  if (command.reviewedBy === null && command.online) {
    return failureResult(commandName, 2, [
      ledgerFailure("promotion.online_reviewer_required", "--online needs --reviewed-by", {
        path: "the command line",
        where: "--reviewed-by",
        what: "Name the reviewer GitHub should verify, or omit --online to record a self promotion.",
        how: "ratchet ledger promote <id> --reviewed-by <handle> --online --pr <owner/repo#n>",
      }),
    ]);
  }
  if (command.reviewedBy !== null && !REVIEWER.test(command.reviewedBy)) {
    return failureResult(commandName, 3, [
      ledgerFailure("promotion.reviewer_invalid", `--reviewed-by must be a GitHub handle (got ${command.reviewedBy})`, {
        path: "the command line",
        where: "--reviewed-by",
        what: "Pass a GitHub login such as bob; bot accounts must look like name[bot].",
        how: "gh api user --jq .login",
      }),
    ]);
  }
  if (command.pr === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("promotion.pr_required", "promote requires --pr owner/repo#n for the review that justifies the rule", {
        path: "the command line",
        where: "--pr (docs/cli.md §5.5)",
        what: "Pass the PR that contains the independent review; a promotion with no traceable review is rejected.",
        how: "gh pr view <n> --json number",
      }),
    ]);
  }
  const prMatch = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(command.pr);
  const ledgerRepo = context.analysis.index?.repo ?? context.config.repo;
  if (prMatch === null || (prMatch[1] as string).toLowerCase() !== ledgerRepo.toLowerCase()) {
    return failureResult(commandName, 2, [
      ledgerFailure("promotion.pr_repo", `--pr must be ${ledgerRepo}#<number> (got ${command.pr})`, {
        path: "the command line",
        where: "--pr (docs/cli.md §5.5)",
        what: "Use the ledger repository's own review PR, for example --pr acme/app#1201.",
        how: "git remote get-url origin",
      }),
    ]);
  }
  const prNumber = Number(prMatch[2]);
  if (command.mechanizable === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("rule.no_guard", "promote requires --mechanizable true or false", {
        path: "the command line",
        where: "--mechanizable",
        what: "true: name a guard and a waiver (1..90 days); false: give --reason-code, --manual-question, and --manual-where.",
        how: "ratchet ledger promote <id> --reviewed-by <handle> --scope 'src/**' --mechanizable false --reason-code JUDGMENT --manual-question '<question>' --manual-where '<file:line>'",
      }),
    ]);
  }
  if (!command.dryRun && !command.allowDirty) {
    const dirty = dirtyTree(context.root, context.ledgerDir);
    if (dirty.length > 0) return dirtyFailure(commandName, context.root, context.ledgerDir, dirty);
  }
  const before = handleFailure(commandName, context.root, command.by, {});
  if (before !== null) return before;
  const by = detectHandle(command.by, context.root) as string;

  const active = context.analysis.entries.find((record) => record.entry.id === command.id);
  if (active === undefined) {
    const archived = context.analysis.archived.find((record) => record.entry.id === command.id);
    if (archived !== undefined) {
      return failureResult(commandName, 6, [
        ledgerFailure("retire.already_retired", `${command.id} is already retired`, {
          path: archived.path,
          entryId: command.id,
          where: archived.path,
          what: "A retired entry cannot be promoted; open a new entry with a new ID.",
          how: "ratchet ledger list --state retired",
        }),
      ]);
    }
    return failureResult(commandName, 3, [
      ledgerFailure("rule.unknown_entry", `entry ${command.id} does not exist`, {
        path: context.ledgerDir,
        where: `${context.ledgerDir}/shards/`,
        what: "Pass an existing entry ID from `ratchet ledger list`.",
        how: "ratchet ledger list --json",
      }),
    ]);
  }
  const entry = active.entry;
  if (entry.state !== "candidate") {
    return failureResult(commandName, 6, [
      ledgerFailure("promotion.already_promoted", `${entry.id} is already ${entry.state}`, {
        path: active.path,
        entryId: entry.id,
        where: active.path,
        what: "Only candidate entries can be promoted; retired entries need a new ID.",
        how: "ratchet ledger list --state promoted",
      }),
    ]);
  }
  const reviewer = command.reviewedBy === null ? null : command.reviewedBy.toLowerCase();
  const registeredHandles = new Set(
    (context.analysis.agents?.agents ?? []).flatMap((agent) => agent.github_handles.map((handle) => handle.toLowerCase())),
  );
  const reviewerIsAgent = reviewer !== null && (reviewer.endsWith("[bot]") || registeredHandles.has(reviewer));
  const handleOnlyInConfig =
    reviewer !== null && !reviewerIsAgent && context.settings.promotion.agent_handles.some((handle) => handle.toLowerCase() === reviewer);
  const sameActor = reviewer !== null && (reviewer === by.toLowerCase() || reviewer === entry.created_by.toLowerCase());

  let reviewBasis: ReviewBasis = "self";
  let reviewedBy: string | null = null;
  let verifiedBy: string | null = null;
  const selfSigned = context.settings.review.mode === "self-signed";
  if (reviewer !== null && !reviewerIsAgent && !sameActor && (selfSigned || !command.online)) {
    return failureResult(commandName, 4, [
      ledgerFailure(
        "promotion.second_party_unproven",
        selfSigned
          ? `review.mode is self-signed; ${command.reviewedBy} cannot be recorded as a second party`
          : `offline cannot prove that ${command.reviewedBy} is a second party`,
        {
          path: active.path,
          entryId: entry.id,
          where: `${active.path} (${entry.id})`,
          what: selfSigned
            ? `A self-signed repository cannot prove a second human.${handleOnlyInConfig ? ` ${command.reviewedBy} is only in ledger.promotion.agent_handles, which promote no longer reads; move it to github_handles in docs/ledger/agents.yaml to record an agent review.` : ""} Omit --reviewed-by to record review_basis: self, or set review.mode: approval and rerun with --online.`
            : `Rerun with --online so GitHub proves the reviewer is not the PR author, or omit --reviewed-by to record review_basis: self.${handleOnlyInConfig ? ` ${command.reviewedBy} is only in ledger.promotion.agent_handles, which promote no longer reads; move it to github_handles in docs/ledger/agents.yaml to record an agent review.` : ""}`,
          how: selfSigned
            ? `ratchet ledger promote ${entry.id} --pr ${command.pr}`
            : `ratchet ledger promote ${entry.id} --reviewed-by ${command.reviewedBy} --online --pr ${command.pr}`,
        },
      ),
    ]);
  }
  if (reviewer !== null && sameActor) {
    reviewBasis = "self";
  } else if (reviewer !== null && reviewerIsAgent) {
    reviewBasis = "agent";
  } else if (reviewer !== null && command.online) {
    reviewBasis = "second-party";
  }

  if (command.online && !selfSigned) {
    const token = githubToken();
    if (token === null) {
      return failureResult(commandName, 5, [
        ledgerFailure("promotion.online_auth", "online verification needs a GitHub token: RATCHET_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN, or `gh auth token`", {
          path: "the environment",
          where: "RATCHET_GITHUB_TOKEN (docs/cli.md §5.5)",
          what: "Export a token with repo read access, or rerun without --online to record a self promotion.",
          how: "gh auth status",
        }),
      ]);
    }
    const check = await verifyPromotionReview(liveGitHubTransport(token), {
      repo: ledgerRepo,
      pr: prNumber,
      reviewer: command.reviewedBy as string,
    });
    if (!check.ok) {
      if (check.code === "promotion.self_review") {
        reviewBasis = "self";
        reviewedBy = null;
        verifiedBy = null;
      } else {
        const exitCode: ExitCode =
          check.code === "promotion.online_auth" || check.code === "promotion.online_error"
            ? 5
            : check.code === "promotion.pr_missing"
              ? 3
              : 4;
        const where =
          check.code === "promotion.reviewer_unprivileged" || check.code === "promotion.pr_missing"
            ? `https://github.com/${ledgerRepo}/pull/${prNumber}`
            : `RATCHET_GITHUB_TOKEN (docs/cli.md §5.5)`;
        return failureResult(
          commandName,
          exitCode,
          [ledgerFailure(check.code, check.message, { path: active.path, entryId: entry.id, where })],
          { pr: command.pr, online: true },
        );
      }
    } else if (reviewerIsAgent) {
      verifiedBy = `${command.reviewedBy}: online PR ${command.pr}, author ${check.author}, reviewer ${command.reviewedBy}${check.approved ? ", approved" : ", write access"}; checked ${evidenceSummary(entry, command.pr)}`;
    } else if (reviewBasis === "second-party") {
      reviewedBy = command.reviewedBy;
    }
  } else if (reviewerIsAgent) {
    verifiedBy = `${command.reviewedBy}: offline — checked ${evidenceSummary(entry, command.pr)}; agent review, not a second person`;
  }
  if (command.scope.length === 0) {
    return failureResult(commandName, 4, [
      ledgerFailure("promotion.no_scope", "promote requires at least one --scope glob", {
        path: active.path,
        entryId: entry.id,
        where: `${active.path} (${entry.id})`,
        what: "Pass --scope for the code the rule protects, for example --scope 'src/ledger/**'.",
        how: `ratchet ledger promote ${entry.id}${command.reviewedBy !== null ? ` --reviewed-by ${command.reviewedBy}` : ""} --scope 'src/**'`,
      }),
    ]);
  }
  for (const scope of command.scope) {
    if (scope.length === 0 || scope.startsWith("/") || scope.split("/").includes("..")) {
      return failureResult(commandName, 4, [
        ledgerFailure("promotion.no_scope", `invalid scope ${scope}: use a repository-relative glob`, {
          path: active.path,
          entryId: entry.id,
          where: "--scope",
          what: "Use a relative glob without .., for example src/ledger/**.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
  }

  const eligible =
    (entry.kind === "seen" && entry.dates.length >= context.settings.promotion.min_distinct_dates) ||
    (entry.severity === "S1" && context.settings.promotion.allow_s1_single_event && entry.evidence.length >= 1);
  if (!eligible) {
    return failureResult(commandName, 4, [
      ledgerFailure(
        "promotion.not_eligible",
        entry.kind === "open_since"
          ? `${entry.id} is open_since; persistence is not recurrence`
          : `${entry.id} has ${entry.dates.length} distinct date(s); promotion needs ${context.settings.promotion.min_distinct_dates} or an S1`,
        {
          path: active.path,
          entryId: entry.id,
          where: `${active.path} (${entry.id})`,
          what: entry.kind === "open_since"
            ? "Open-since entries need an S1 event; age alone does not qualify."
            : `Append evidence from an independent event (new observed_at and date) to ${active.path}, then rerun lint.`,
          how: `ratchet ledger list --class-key ${entry.class_key}`,
        },
      ),
    ]);
  }

  if (command.mechanizable) {
    if (command.waiverDays === null || command.waiverReason === null) {
      return failureResult(commandName, 4, [
        ledgerFailure("rule.no_guard", "mechanizable=true requires --waiver-days 1..90 and --waiver-reason", {
          path: active.path,
          entryId: entry.id,
          where: "--waiver-days / --waiver-reason",
          what: "The waiver covers the gap before the guard is registered; it must expire within 90 days.",
          how: `ratchet ledger promote ${entry.id}${command.reviewedBy !== null ? ` --reviewed-by ${command.reviewedBy}` : ""} --scope 'src/**' --mechanizable true --waiver-days 30 --waiver-reason 'guard lands next PR'`,
        }),
      ]);
    }
    if (command.waiverDays < 1 || command.waiverDays > 90) {
      return failureResult(commandName, 4, [
        ledgerFailure("rule.waiver_expired", `waiver-days must be 1..90 (got ${command.waiverDays})`, {
          path: active.path,
          entryId: entry.id,
          where: "--waiver-days",
          what: "Choose a deadline at most 90 days out; an indefinite waiver is a removed check.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    if (command.waiverReason.trim().length < 10) {
      return failureResult(commandName, 4, [
        ledgerFailure("schema.invalid", "waiver reason must be at least 10 characters", {
          path: active.path,
          entryId: entry.id,
          where: "--waiver-reason",
          what: "Say which guard will land and when, for example 'guard lands in the next PR'.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
  } else {
    const REASON_CODES = ["JUDGMENT", "PROD_DATA", "REAL_ACCOUNT", "VISUAL", "FLAKY", "SECURITY", "TOOLING"];
    if (command.reasonCode === null || !REASON_CODES.includes(command.reasonCode)) {
      return failureResult(commandName, 4, [
        ledgerFailure("schema.invalid", `--reason-code must be one of ${REASON_CODES.join(", ")}`, {
          path: active.path,
          entryId: entry.id,
          where: "--reason-code",
          what: "Pick the reason the rule cannot be mechanized; FLAKY and VISUAL are not placeholders for 'no time'.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
    if (command.manualQuestion === null || command.manualQuestion.length < 10 || command.manualWhere === null) {
      return failureResult(commandName, 4, [
        ledgerFailure("rule.no_manual_check", "mechanizable=false requires --manual-question (>=10 chars) and --manual-where", {
          path: active.path,
          entryId: entry.id,
          where: "--manual-question / --manual-where",
          what: "Write the question a reviewer answers and where they answer it, for example 'diff of src/auth.ts:42'.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
  }

  const ruleId = command.ruleId ?? promotedId(entry.id, "R");
  if (ruleIdForm(ruleId) === null) {
    return failureResult(commandName, 3, [
      ledgerFailure("id.invalid", `invalid rule id: ${ruleId}`, {
        path: `${context.ledgerDir}/rules.yaml`,
        where: "--rule-id",
        what: "Omit --rule-id to derive R-<shard>-<12 hex> from the entry id, or pass R-<shard>-<4 digits> (legacy) or R-<shard>-<12 hex>[-slug].",
        how: "ratchet ledger lint",
      }),
    ]);
  }
  if (context.analysis.rulesDoc.rules.some((rule) => rule.id === ruleId)) {
    return failureResult(commandName, 6, [
      ledgerFailure("id.duplicate", `rule ${ruleId} already exists`, {
        path: `${context.ledgerDir}/rules.yaml`,
        where: `${context.ledgerDir}/rules.yaml`,
        what: "Let promote derive R-<entry suffix>, or pass a free --rule-id.",
        how: "ratchet ledger list --state promoted",
      }),
    ]);
  }

  const now = nowIso(context.today);
  const promotedEntry: Entry = {
    ...entry,
    state: "promoted",
    promoted: {
      rule_id: ruleId,
      at: now,
      by,
      review_basis: reviewBasis,
      reviewed_by: reviewedBy,
      verified_by: verifiedBy,
      pr: command.pr,
    },
    version: entry.version + 1,
    updated_at: now,
  };
  const rule: Rule = {
    id: ruleId,
    statement: entry.statement,
    scope: command.scope,
    owner: entry.owner,
    entry_ids: [entry.id],
    status: "active",
    mechanizable: command.mechanizable,
    guard_ids: [],
    guard_waiver: command.mechanizable
      ? {
          reason: command.waiverReason as string,
          expires_at: addDays(utcDate(context.today), command.waiverDays as number),
          approved_by: command.reviewedBy !== null && HANDLE.test(command.reviewedBy) ? command.reviewedBy : by,
        }
      : null,
    manual_check: command.mechanizable
      ? null
      : {
          reason_code: command.reasonCode as string,
          question: command.manualQuestion as string,
          where: command.manualWhere as string,
        },
    promotion: {
      at: now,
      by,
      review_basis: reviewBasis,
      reviewed_by: reviewedBy,
      verified_by: verifiedBy,
      pr: command.pr,
    },
    sunset_at: derivedSunsetAt(promotedEntry, context.settings.sunset_days),
    version: 1,
    created_at: now,
    updated_at: now,
  };

  const rulesDoc: RulesDoc = {
    ...context.analysis.rulesDoc,
    updated_at: now,
    rules: [...context.analysis.rulesDoc.rules, rule],
  };
  const contextForValidation = {
    path: `${context.ledgerDir}/rules.yaml`,
    shardName: null,
    index: context.analysis.index,
    settings: context.settings,
    today: context.today,
    rules: rulesDoc.rules,
    activeEntries: context.analysis.entries.map((record) => (record.entry.id === entry.id ? promotedEntry : record.entry)),
    archivedEntries: context.analysis.archived.map((record) => record.entry),
    guardIds: new Set(context.analysis.guardsDoc.guards.map((guard) => guard.id)),
    agents: context.analysis.agents,
    archived: false,
  };
  const entryViolations = validateEntry(promotedEntry, { ...contextForValidation, path: active.path, shardName: entry.shard });
  const ruleViolations = validateRule(rule, contextForValidation);
  const allViolations = [...entryViolations, ...ruleViolations];
  const blockingErrors = allViolations.filter((item) => item.severity === "error");
  const softWarnings = allViolations.filter((item) => item.severity === "warning");
  if (blockingErrors.length > 0) {
    return failureResult(commandName, 4, violationsToFailures(blockingErrors), { rule });
  }

  const shardText = serializeShard({
    schema_version: 1,
    shard: entry.shard,
    updated_at: now,
    entries: sortForWrite(
      context.analysis.entries.map((record) => (record.entry.id === entry.id ? promotedEntry : record.entry)).filter((item) => item.shard === entry.shard),
      context.settings.sunset_days,
    ),
  });
  const rulesText = serializeRules(rulesDoc);
  const ruleLines = rulesText.replace(/\n$/, "").split("\n").length;
  if (ruleLines > context.settings.budget.rules_max_lines) {
    return failureResult(commandName, 4, [
      ledgerFailure("promotion.rules_over_budget", `rules.yaml would be ${ruleLines}/${context.settings.budget.rules_max_lines} lines`, {
        path: `${context.ledgerDir}/rules.yaml`,
        where: `${context.ledgerDir}/rules.yaml`,
        what: "Retire rules with no hits in 180 days, or merge rules with identical scope; do not raise rules_max_lines.",
        how: "ratchet ledger lint",
      }),
    ]);
  }
  const budget = shardBudgetProblem(shardText, context.analysis.entries.filter((record) => record.shardName === entry.shard).length, context);
  if (budget !== null) return failureResult(commandName, 4, [budget]);

  const tempSnapshot: LedgerSnapshot = {
    ...context.snapshot,
    shardFiles: replaceShardFile(context.snapshot.shardFiles, active.path, shardText),
    rulesText,
  };
  const session = analyzeLedger(tempSnapshot, context.settings, context.today).violations.find((item) => item.code === "session.over_budget");
  if (session !== undefined) return failureResult(commandName, 4, violationsToFailures([session]), { rule });

  if (!command.dryRun) {
    writeOut(context.root, active.path, shardText);
    writeOut(context.root, `${context.ledgerDir}/rules.yaml`, rulesText);
    const basisNote = reviewBasis === "second-party" ? `reviewed_by ${reviewedBy}` : reviewBasis === "agent" ? `agent ${verifiedBy}` : "self-recorded";
    appendAudit(context, auditEvent(context, "promote", entry.id, by, `promoted on ${entry.dates.length} date(s) with review_basis ${reviewBasis} (${basisNote})`, { state: "candidate" }, { state: "promoted", rule_id: ruleId }));
  }

  const waiverText = rule.guard_waiver === null ? "manual_check recorded" : `guard waiver until ${rule.guard_waiver.expires_at} (register the guard before it expires)`;
  const reservedGuard = promotedId(rule.id.replace(/^R-/, "L-"), "G");
  const human = [
    `${command.dryRun ? "would promote" : "promoted"} ${entry.id} → ${rule.id}  [${entry.severity}] active`,
    `  scope: ${rule.scope.join(", ")}`,
    `  mechanizable: ${rule.mechanizable} · ${waiverText}`,
    `  review_basis: ${reviewBasis}${reviewedBy !== null ? ` · reviewed_by: ${reviewedBy}` : ""}${verifiedBy !== null ? ` · verified_by: ${verifiedBy}` : ""} · by: ${by}`,
    ...softWarnings.map((item) => `  warning: ${item.message}`),
    ...(handleOnlyInConfig
      ? [`  warning: ${command.reviewedBy} is in ledger.promotion.agent_handles but not in docs/ledger/agents.yaml; v0.3 removes the key`]
      : []),
    `  sunset: ${rule.sunset_at}`,
    `  guard slot: ${reservedGuard} (reserved; guards.yaml stays empty until you register it)`,
    "",
    "Next:",
    `  git add ${context.ledgerDir} && git commit -m "promote: ${entry.id} → ${rule.id}"`,
  ];

  return result(
    commandName,
    0,
    `${command.dryRun ? "would promote" : "promoted"} ${entry.id} → ${rule.id}  [${entry.severity}] active`,
    {
      dry_run: command.dryRun,
      entry: entryJson(promotedEntry, listContext(context)),
      rule,
      reserved_guard_id: reservedGuard,
    },
    [],
    [`git add ${context.ledgerDir} && git commit -m "promote: ${entry.id} → ${rule.id}"`],
    human,
  );
}

function runRetire(command: Extract<LedgerCommand, { kind: "ledger-retire" }>, context: Context): CommandResult {
  const commandName = "ledger retire";
  if (command.reason === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("retire.incomplete", "retire requires --reason", {
        path: "the command line",
        where: "--reason",
        what: "Choose sunset, merged, superseded, rejected, or duplicate; the tombstone has no default reason.",
        how: "ratchet ledger retire <id> --reason rejected --by <handle> --note '<why, 20+ chars>'",
      }),
    ]);
  }
  if (!RETIRE_REASONS.includes(command.reason as RetireReason)) {
    return failureResult(commandName, 2, [
      ledgerFailure("retire.incomplete", `unknown reason ${command.reason}`, {
        path: "the command line",
        where: "--reason",
        what: "Use sunset, merged, superseded, rejected, or duplicate.",
        how: "ratchet ledger lint",
      }),
    ]);
  }
  const reason = command.reason as RetireReason;
  if (!command.dryRun && !command.allowDirty) {
    const dirty = dirtyTree(context.root, context.ledgerDir);
    if (dirty.length > 0) return dirtyFailure(commandName, context.root, context.ledgerDir, dirty);
  }
  const before = handleFailure(commandName, context.root, command.by, {});
  if (before !== null) return before;
  const by = detectHandle(command.by, context.root) as string;
  const today = utcDate(context.today);
  const date = command.date ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return failureResult(commandName, 3, [
      ledgerFailure("retire.incomplete", `--date must be YYYY-MM-DD (got ${date})`, {
        path: "the command line",
        where: "--date",
        what: "Pass the UTC retirement date, for example 2026-12-11.",
        how: "date -u +%Y-%m-%d",
      }),
    ]);
  }
  if (date > today) {
    return failureResult(commandName, 3, [
      ledgerFailure("retire.incomplete", `retirement date ${date} is in the future`, {
        path: "the command line",
        where: "--date",
        what: "Use today or an earlier UTC date.",
        how: "date -u +%Y-%m-%d",
      }),
    ]);
  }

  let entry: Entry | null = null;
  let entryPath: string | null = null;
  if (command.id.startsWith("R-")) {
    const rule = context.analysis.rulesDoc.rules.find((candidate) => candidate.id === command.id);
    if (rule === undefined) {
      return failureResult(commandName, 3, [
        ledgerFailure("rule.unknown_entry", `rule ${command.id} does not exist`, {
          path: `${context.ledgerDir}/rules.yaml`,
          where: `${context.ledgerDir}/rules.yaml`,
          what: "Retire the rule's source entry instead, or pass an existing rule ID.",
          how: "ratchet ledger list --state promoted",
        }),
      ]);
    }
    if (rule.status === "retired") {
      return failureResult(commandName, 6, [
        ledgerFailure("retire.already_retired", `rule ${command.id} is already retired`, {
          path: `${context.ledgerDir}/rules.yaml`,
          where: `${context.ledgerDir}/rules.yaml`,
          what: "Read the tombstone; do not retire twice.",
          how: "ratchet ledger list --state retired",
        }),
      ]);
    }
    const sourceId = rule.entry_ids[0];
    const record = sourceId === undefined ? undefined : context.analysis.entries.find((candidate) => candidate.entry.id === sourceId);
    if (record === undefined) {
      return failureResult(commandName, 3, [
        ledgerFailure("rule.unknown_entry", `rule ${command.id} has no active source entry`, {
          path: `${context.ledgerDir}/rules.yaml`,
          where: `${context.ledgerDir}/rules.yaml`,
          what: "Retire the entry by its L- ID; the rule follows it.",
          how: "ratchet ledger list --state promoted",
        }),
      ]);
    }
    entry = record.entry;
    entryPath = record.path;
  } else {
    const record = context.analysis.entries.find((candidate) => candidate.entry.id === command.id);
    if (record === undefined) {
      const archived = context.analysis.archived.find((candidate) => candidate.entry.id === command.id);
      if (archived !== undefined) {
        return failureResult(commandName, 6, [
          ledgerFailure("retire.already_retired", `${command.id} is already retired`, {
            path: archived.path,
            entryId: command.id,
            where: archived.path,
            what: "Read the tombstone; a second retirement would overwrite the first reason.",
            how: "ratchet ledger list --state retired",
          }),
        ]);
      }
      return failureResult(commandName, 3, [
        ledgerFailure("rule.unknown_entry", `entry ${command.id} does not exist`, {
          path: context.ledgerDir,
          where: `${context.ledgerDir}/shards/`,
          what: "Pass an existing entry ID from `ratchet ledger list`.",
          how: "ratchet ledger list --json",
        }),
      ]);
    }
    entry = record.entry;
    entryPath = record.path;
  }

  if (entry === null || entryPath === null) {
    return failureResult(commandName, 3, [ledgerFailure("rule.unknown_entry", "entry could not be resolved", { path: context.ledgerDir })]);
  }
  if (entry.state === "retired") {
    return failureResult(commandName, 6, [
      ledgerFailure("retire.already_retired", `${entry.id} is already retired`, {
        path: entryPath,
        entryId: entry.id,
        where: entryPath,
        what: "Read the tombstone; do not retire twice.",
        how: "ratchet ledger list --state retired",
      }),
    ]);
  }
  if (date < entry.created_at.slice(0, 10)) {
    return failureResult(commandName, 3, [
      ledgerFailure("retire.incomplete", `retirement date ${date} precedes creation ${entry.created_at.slice(0, 10)}`, {
        path: entryPath,
        entryId: entry.id,
        where: entryPath,
        what: "Use a date on or after the entry was created.",
        how: "ratchet ledger list --json",
      }),
    ]);
  }

  const ownerHandle = context.analysis.index?.owners.find((owner) => owner.role === entry.owner)?.handle;
  const backups = backupReviewers(context);
  const reviewedBy = command.reviewedBy;
  if (reviewedBy !== null) {
    if (!HANDLE.test(reviewedBy)) {
      return failureResult(commandName, 3, [
        ledgerFailure("retire.reviewer_unverified", `--reviewed-by must be a GitHub handle (got ${reviewedBy})`, {
          path: entryPath,
          entryId: entry.id,
          where: "--reviewed-by",
          what: "Pass a human GitHub login registered as a backup in index.yaml.",
          how: "gh api user --jq .login",
        }),
      ]);
    }
    const lower = reviewedBy.toLowerCase();
    if (lower === by.toLowerCase() || lower === entry.created_by.toLowerCase() || (ownerHandle !== null && ownerHandle !== undefined && lower === ownerHandle.toLowerCase())) {
      return failureResult(commandName, 4, [
        ledgerFailure("retire.review_self", `reviewed_by ${reviewedBy} is the operator, the author, or the shard owner`, {
          path: entryPath,
          entryId: entry.id,
          where: `${entryPath} (${entry.id})`,
          what: "Name a second human who did not write, own, or run this retirement.",
          how: "gh api user --jq .login",
        }),
      ]);
    }
    if (!backups.has(lower)) {
      return failureResult(commandName, 4, [
        ledgerFailure("retire.reviewer_unverified", `reviewer ${reviewedBy} is not registered in index.yaml owners[].backup`, {
          path: `${context.ledgerDir}/index.yaml`,
          entryId: entry.id,
          where: `${context.ledgerDir}/index.yaml (owners[].backup)`,
          what: `Add backup: ${reviewedBy} under the owning role, then rerun.`,
          how: "ratchet ledger lint",
        }),
      ]);
    }
  }
  if ((reason === "rejected" || reason === "duplicate") && reviewedBy === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("retire.review_required", `reason ${reason} requires --reviewed-by`, {
        path: entryPath,
        entryId: entry.id,
        where: "--reviewed-by (docs/cli.md §5.6)",
        what: "Name a registered backup reviewer; rejection and deduplication need a second person.",
        how: "ratchet ledger lint",
      }),
    ]);
  }

  if (reason === "sunset") {
    const due = derivedSunsetAt(entry, context.settings.sunset_days);
    if (due !== "" && date < due) {
      return failureResult(commandName, 4, [
        ledgerFailure("retire.not_due", `sunset for ${entry.id} is ${due}, not ${date}`, {
          path: entryPath,
          entryId: entry.id,
          where: entryPath,
          what: "Use reason rejected, duplicate, merged, or superseded with evidence, or wait until sunset.",
          how: "ratchet ledger list --state promoted",
        }),
      ]);
    }
  }
  if (reason === "merged" || reason === "superseded") {
    if (command.replacedBy === null || !context.analysis.rulesDoc.rules.some((rule) => rule.id === command.replacedBy)) {
      return failureResult(commandName, 4, [
        ledgerFailure("retire.replaced_by", `reason ${reason} needs --replaced-by pointing at an existing rule`, {
          path: entryPath,
          entryId: entry.id,
          where: "--replaced-by",
          what: "Name the rule that now covers this case, for example --replaced-by R-runtime-0050.",
          how: "ratchet ledger list --state promoted",
        }),
      ]);
    }
  }
  if (reason === "rejected" || reason === "duplicate") {
    if (command.note === null || command.note.trim().length < 20) {
      return failureResult(commandName, 4, [
        ledgerFailure("retire.note", `reason ${reason} needs --note of at least 20 characters`, {
          path: entryPath,
          entryId: entry.id,
          where: "--note",
          what: "Name the counter-evidence or the duplicate rule so a second person can check it.",
          how: "ratchet ledger lint",
        }),
      ]);
    }
  }

  const tombstonePath = `${context.ledgerDir}/archive/${entry.id}.yaml`;
  if (existsSync(join(context.root, tombstonePath))) {
    return failureResult(commandName, 6, [
      ledgerFailure("retire.already_retired", `${tombstonePath} already exists`, {
        path: tombstonePath,
        entryId: entry.id,
        where: tombstonePath,
        what: "Do not overwrite a tombstone; use supersedes on a new entry if the reason changed.",
        how: "ratchet ledger list --state retired",
      }),
    ]);
  }

  const now = nowIso(context.today);
  const retiredEntry: Entry = {
    ...entry,
    state: "retired",
    retired: {
      reason,
      at: `${date}T00:00:00Z`,
      by,
      reviewed_by: reviewedBy,
      replaced_by: command.replacedBy,
      pr: command.pr,
      note: command.note,
    },
    version: entry.version + 1,
    updated_at: now,
  };

  const rule = entry.promoted === null ? null : context.analysis.rulesDoc.rules.find((candidate) => candidate.id === entry.promoted?.rule_id) ?? null;
  const retiredRule: Rule | null = rule === null ? null : { ...rule, status: "retired", version: rule.version + 1, updated_at: now };
  const guardsDoc: GuardsDoc = {
    ...context.analysis.guardsDoc,
    updated_at: now,
    guards: context.analysis.guardsDoc.guards.map((guard): Guard =>
      rule !== null && guard.rule_ids.includes(rule.id) && guard.status !== "retired"
        ? { ...guard, status: "retired", version: guard.version + 1, updated_at: now }
        : guard,
    ),
  };
  const rulesDoc: RulesDoc = {
    ...context.analysis.rulesDoc,
    updated_at: now,
    rules: context.analysis.rulesDoc.rules.map((candidate) => (retiredRule !== null && candidate.id === retiredRule.id ? retiredRule : candidate)),
  };
  const contextForValidation = {
    path: tombstonePath,
    shardName: entry.shard,
    index: context.analysis.index,
    settings: context.settings,
    today: context.today,
    rules: rulesDoc.rules,
    activeEntries: context.analysis.entries.filter((record) => record.entry.id !== entry.id).map((record) => record.entry),
    archivedEntries: [...context.analysis.archived.map((record) => record.entry), retiredEntry],
    guardIds: new Set(guardsDoc.guards.map((guard) => guard.id)),
    agents: context.analysis.agents,
    archived: true,
  };
  const violations = validateEntry(retiredEntry, contextForValidation);
  if (violations.length > 0) {
    return failureResult(commandName, 4, violationsToFailures(violations), { entry: retiredEntry });
  }

  const remaining = context.analysis.entries.filter((record) => record.entry.id !== entry.id);
  const shardDoc = {
    schema_version: 1 as const,
    shard: entry.shard,
    updated_at: now,
    entries: sortForWrite(remaining.filter((record) => record.shardName === entry.shard).map((record) => record.entry), context.settings.sunset_days),
  };
  const shardText = serializeShard(shardDoc);
  const tombstoneText = serializeArchive(retiredEntry, now);

  if (!command.dryRun) {
    writeOut(context.root, entryPath as string, shardText);
    writeOut(context.root, tombstonePath, tombstoneText);
    if (retiredRule !== null) writeOut(context.root, `${context.ledgerDir}/rules.yaml`, serializeRules(rulesDoc));
    if (retiredRule !== null) writeOut(context.root, `${context.ledgerDir}/guards.yaml`, serializeGuards(guardsDoc));
    appendAudit(context, auditEvent(context, "retire", entry.id, by, `${reason} reviewed_by ${reviewedBy ?? "none"}: ${command.note ?? command.replacedBy ?? "no note"}`, { state: entry.state }, { state: "retired", reason, reviewed_by: reviewedBy }));
  }

  const retiredGuards = guardsDoc.guards.filter((guard) => rule !== null && guard.rule_ids.includes(rule.id) && guard.status === "retired");
  const human = [
    `${command.dryRun ? "would retire" : "retired"} ${entry.id}  reason=${reason}  by=${by}  at=${date}`,
    ...(retiredRule === null ? ["  rule: none (candidate)"] : [`  rule ${retiredRule.id} → retired`]),
    `  guards: ${retiredGuards.length > 0 ? retiredGuards.map((guard) => guard.id).join(", ") : "none"}`,
    `  tombstone: ${tombstonePath}`,
    `  replaced_by: ${command.replacedBy ?? "none"}`,
  ];

  return result(
    commandName,
    0,
    `${command.dryRun ? "would retire" : "retired"} ${entry.id}  reason=${reason}  by=${by}  at=${date}`,
    {
      dry_run: command.dryRun,
      entry: entryJson(retiredEntry, listContext(context)),
      rule: retiredRule,
      tombstone: tombstonePath,
      retired_guards: retiredGuards.map((guard) => guard.id),
    },
    [],
    [`ratchet ledger list --state retired`],
    human,
  );
}

function verifyRemedy(code: string): string {
  switch (code) {
    case "verify.evidence_missing":
      return "Restore the referenced run/PR/tag, or add new evidence and a superseding entry; this promotion rests on it.";
    case "verify.evidence_incomplete":
      return "Fill the missing sha/number/tag/run_id in the evidence, or remove that evidence.";
    case "verify.attestation_missing":
    case "verify.attestation_invalid":
      return "Set attested_at_commit to the full 40-character commit SHA that wrote this entry.";
    case "verify.attestation_not_ancestor":
      return "Point attested_at_commit at a commit that is on the default branch.";
    case "verify.author_mismatch":
      return "Use the commit that actually contains the entry, or correct author_agent/created_by.";
    case "verify.author_unknown":
      return "Ensure the attestation commit carries an author login or name.";
    default:
      return "Fix the referenced entry, then rerun ledger verify.";
  }
}

async function runVerify(command: Extract<LedgerCommand, { kind: "ledger-verify" }>, context: Context): Promise<CommandResult> {
  const commandName = "ledger verify";
  const promoted = context.analysis.entries.filter((record) => record.entry.state === "promoted" && record.entry.promoted !== null);
  if (promoted.length === 0) {
    return result(commandName, 0, "no promoted entries to verify", {
      repo: context.config.repo,
      default_branch: context.config.default_branch,
      checked: 0,
      passed: 0,
      failures: [],
      warnings: [],
    }, [], [], ["verify: " + context.config.repo + " @ " + context.config.default_branch, "no promoted entries to verify"]);
  }
  const token = githubToken();
  if (token === null) {
    return failureResult(commandName, 5, [
      ledgerFailure("verify.token_missing", "ledger verify needs a GitHub token to re-read evidence", {
        path: context.ledgerDir,
        where: "RATCHET_GITHUB_TOKEN",
        what: "Set RATCHET_GITHUB_TOKEN (or GH_TOKEN/GITHUB_TOKEN) with public repository read access.",
        how: "RATCHET_GITHUB_TOKEN=... ratchet ledger verify --strict",
      }),
    ]);
  }
  const report = await verifyPromotedEntries(promoted.map((record) => record.entry), {
    repo: context.config.repo,
    defaultBranch: context.config.default_branch,
    transport: liveGitHubTransport(token),
  });
  if (report.api_error !== null) {
    return failureResult(commandName, 5, [
      ledgerFailure("verify.api_error", report.api_error, {
        path: context.ledgerDir,
        where: "GitHub API",
        what: "Check the token scope and rate limit, then rerun; verify never treats unreadable evidence as a pass.",
        how: "ratchet ledger verify --strict",
      }),
    ], { repo: context.config.repo, checked: report.checked });
  }
  const failures = report.failures.map((item) =>
    ledgerFailure(item.code, item.message, {
      path: item.where,
      where: item.where,
      what: verifyRemedy(item.code),
      how: "ratchet ledger verify --strict",
    }),
  );
  const warnings = report.warnings.map((item) =>
    ledgerFailure(item.code, item.message, {
      path: item.where,
      where: item.where,
      what: verifyRemedy(item.code),
      how: "ratchet ledger verify --strict",
    }),
  );
  const failedIds = new Set(report.failures.map((item) => item.entry_id));
  const exitCode: ExitCode = failures.length > 0 || (command.strict && warnings.length > 0) ? 4 : 0;
  const summary =
    report.checked === 0
      ? "no promoted entries to verify"
      : report.checked + (report.checked === 1 ? " promoted entry checked · " : " promoted entries checked · ") + failures.length + " failed · " + warnings.length + " warnings" +
        (report.self_reported > 0 ? " · " + report.self_reported + " self-reported command evidence not verified" : "");
  const human = ["verify: " + context.config.repo + " @ " + context.config.default_branch];
  for (const item of report.failures) human.push("FAIL " + item.code + " " + item.entry_id + ": " + item.message);
  for (const item of report.warnings) human.push("WARN " + item.code + " " + item.entry_id + ": " + item.message);
  if (exitCode === 0 && report.failures.length === 0 && report.warnings.length === 0 && report.checked > 0) {
    human.push("All promoted evidence exists and every attestation commit is an ancestor authored by its entry's author.");
  }
  if (exitCode === 4 && command.strict && report.failures.length === 0) {
    human.push("Warnings fail because --strict was passed.");
  }
  return result(
    commandName,
    exitCode,
    summary,
    {
      repo: context.config.repo,
      default_branch: context.config.default_branch,
      checked: report.checked,
      self_reported: report.self_reported,
      passed: report.checked - failedIds.size,
      failures: report.failures,
      warnings: report.warnings,
    },
    failures,
    [],
    human,
  );
}

function runList(command: Extract<LedgerCommand, { kind: "ledger-list" }>, context: Context): CommandResult {
  const commandName = "ledger list";
  const states = parseStates(command.states);
  if (states === null) {
    return failureResult(commandName, 2, [
      ledgerFailure("schema.invalid", `invalid --state: ${command.states ?? ""}`, {
        path: "the command line",
        where: "--state",
        what: "Use candidate,promoted,retired, or all; comma-separate multiple values.",
        how: "ratchet ledger list --state all",
      }),
    ]);
  }
  if (command.since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(command.since)) {
    return failureResult(commandName, 2, [ledgerFailure("schema.invalid", `--since must be YYYY-MM-DD (got ${command.since})`, { path: "the command line" })]);
  }
  if (command.until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(command.until)) {
    return failureResult(commandName, 2, [ledgerFailure("schema.invalid", `--until must be YYYY-MM-DD (got ${command.until})`, { path: "the command line" })]);
  }
  if (command.shard !== null && context.analysis.index !== null && !context.analysis.index.shards.some((shard) => shard.name === command.shard)) {
    return failureResult(commandName, 3, [
      ledgerFailure("shard.unknown", `unknown shard ${command.shard}`, {
        path: `${context.ledgerDir}/index.yaml`,
        where: `${context.ledgerDir}/index.yaml`,
        what: "Use one of the shards listed in index.yaml.",
        how: "ratchet ledger lint",
      }),
    ]);
  }

  const records = [...context.analysis.entries, ...context.analysis.archived];
  const filtered = filterEntries(records, {
    shard: command.shard,
    states,
    kind: command.entryKind,
    owner: command.owner,
    classKey: command.classKey,
    sha: command.sha,
    ref: command.ref,
    since: command.since,
    until: command.until,
    sort: command.sort,
    limit: command.limit,
  });
  const sorted = sortEntries(filtered, command.sort, listContext(context));
  const limited = command.limit === null ? sorted : sorted.slice(0, command.limit);
  const list = listContext(context);
  const human = command.short
    ? limited.map((record) => renderEntryShort(record.entry))
    : limited.flatMap((record, index) => {
        const lines = renderEntryCard(record.entry, list);
        return index === 0 ? lines : ["", ...lines];
      });
  return result(
    commandName,
    0,
    `${limited.length} entr${limited.length === 1 ? "y" : "ies"} · state=${states.join(",")}${command.shard === null ? "" : ` · shard=${command.shard}`}`,
    {
      filters: {
        shard: command.shard,
        state: states,
        kind: command.entryKind,
        owner: command.owner,
        class_key: command.classKey,
        sha: command.sha,
        ref: command.ref,
        since: command.since,
        until: command.until,
        sort: command.sort,
        limit: command.limit,
      },
      count: limited.length,
      entries: limited.map((record) => entryJson(record.entry, list)),
    },
    [],
    [],
    human,
    );
}


