import type {
  AgentsDoc,
  Entry,
  Evidence,
  Guard,
  GuardsDoc,
  IndexDoc,
  Rule,
  RulesDoc,
  ShardDoc,
  WatermarksDoc,
} from "./model";
import { RETIRE_REASONS, SEVERITIES } from "./model";
import { entryIdForm, guardIdForm, isLegacyEntryId, ruleIdForm, shardPrefix } from "./ids";
import {
  parseAgents,
  parseArchive,
  parseBreakGlass,
  parseGuards,
  parseIndex,
  parseRules,
  parseShard,
  parseWatermarks,
  renderRule,
  type BreakGlassDoc,
  type Report,
} from "./docs";
import { parseYamlText } from "./yaml";
import {
  addDays,
  bannedPhrase,
  daysBetween,
  evidenceKey,
  evidenceRef,
  hasCostMarker,
  instantDate,
  nowIso,
  parseInstant,
  utcDate,
  validateEvidenceUrl,
} from "./evidence";
import { violation, type Violation } from "./messages";

export interface LedgerBudgetSettings {
  shard_max_lines: number;
  shard_max_entries: number;
  shard_max_bytes: number;
  session_max_bytes: number;
  session_max_lines: number;
  rules_max_lines: number;
  evidence_max: number;
}

export interface LedgerSettings {
  repo: string;
  budget: LedgerBudgetSettings;
  sunset_days: number;
  review: { mode: "approval" | "self-signed" | "agent-pair" };
  promotion: {
    min_distinct_dates: number;
    allow_s1_single_event: boolean;
    agent_handles: string[];
  };
  pathExists?: (relativePath: string) => boolean;
}

export interface SnapshotFile {
  path: string;
  text: string;
}

export interface LedgerSnapshot {
  repoRoot: string;
  ledgerDir: string;
  indexText: string | null;
  shardFiles: SnapshotFile[];
  archiveFiles: SnapshotFile[];
  rulesText: string | null;
  guardsText: string | null;
  watermarksText: string | null;
  breakGlassText: string | null;
  auditText: string;
  agentsText: string | null;
  agentRegistryText: string | null;
}

export interface EntryRecord {
  entry: Entry;
  path: string;
  shardName: string | null;
  archived: boolean;
}

export interface RuleRecord {
  rule: Rule;
  path: string;
}

export interface GuardRecord {
  guard: Guard;
  path: string;
}

export interface ShardStat {
  path: string;
  shard: string;
  lines: number;
  bytes: number;
  entries: number;
}

export interface SessionStat {
  bytes: number;
  lines: number;
  budget_bytes: number;
  budget_lines: number;
  largest_shard: string | null;
}

export interface Analysis {
  index: IndexDoc | null;
  agents: AgentsDoc | null;
  rulesDoc: RulesDoc;
  guardsDoc: GuardsDoc;
  watermarks: WatermarksDoc | null;
  breakGlass: BreakGlassDoc | null;
  entries: EntryRecord[];
  archived: EntryRecord[];
  rules: RuleRecord[];
  guards: GuardRecord[];
  violations: Violation[];
  counts: { entries: number; archived: number; shards: number; rules: number; guards: number; legacy_ids: number };
  shardStats: ShardStat[];
  session: SessionStat;
  repoRoot: string;
  ledgerDir: string;
  today: string;
}

export interface ValidateContext {
  path: string;
  shardName: string | null;
  index: IndexDoc | null;
  settings: LedgerSettings;
  today: Date;
  rules: Rule[];
  activeEntries: Entry[];
  archivedEntries: Entry[];
  guardIds: Set<string>;
  agents: AgentsDoc | null;
  archived: boolean;
}

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

function byteCount(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function isDate(value: string | null): boolean {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function isTimestamp(value: string | null): boolean {
  if (value === null || value.length === 0) return false;
  return parseInstant(value) !== null;
}

function isHandle(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value) && !value.startsWith("bot:");
}

function evidenceDate(evidence: Evidence): string | null {
  return instantDate(evidence.observed_at);
}

export function derivedSunsetAt(entry: Entry, sunsetDays: number): string {
  const base =
    entry.kind === "seen"
      ? instantDate(entry.last_evidence_at)
      : [entry.since, entry.last_verified].filter((value): value is string => value !== null).sort().at(-1) ?? null;
  return base === null ? "" : addDays(base, sunsetDays);
}

export function entryAgeDays(entry: Entry, today: string): number {
  if (entry.kind === "open_since") {
    return entry.since === null ? 0 : daysBetween(entry.since, today);
  }
  const first = [...entry.dates].sort()[0];
  return first === undefined ? 0 : daysBetween(first, today);
}

export function validateEntry(entry: Entry, ctx: ValidateContext): Violation[] {
  const out: Violation[] = [];
  const path = ctx.path;
  const id = entry.id;
  const push = (code: string, message: string, extra: { severity?: "error" | "warning"; what?: string; why?: string } = {}): void => {
    out.push(violation(code, message, { path, entryId: id, ...extra }));
  };

  if (entryIdForm(id, "") === null) {
    push("id.invalid", `invalid entry id: ${id}`);
  } else if (entry.shard.length > 0 && entryIdForm(id, entry.shard) === null) {
    push("id.invalid", `${id} must start with L-${shardPrefix(entry.shard)}- to match shard ${entry.shard}`);
  }

  if (entry.statement.length === 0) push("schema.invalid", `${id}: statement is empty`);
  if (entry.statement.length > 200) push("statement.too_long", `${id}: statement is ${entry.statement.length} chars (max 200)`);
  if (entry.why.length === 0) push("schema.invalid", `${id}: why is empty`);
  if (entry.why.length > 500) push("schema.invalid", `${id}: why is ${entry.why.length} chars (max 500)`);
  if (!hasCostMarker(entry.why)) push("why.no_cost_marker", `${id}: why has no number, link, or cost word`);
  const banned = bannedPhrase(`${entry.statement} ${entry.why}`);
  if (banned !== null) push("schema.invalid", `${id}: banned filler phrase "${banned}"`);
  if (!/^[a-z][a-z0-9-]{2,63}$/.test(entry.class_key)) push("schema.invalid", `${id}: invalid class_key ${entry.class_key}`);
  if (!SEVERITIES.includes(entry.severity)) push("schema.invalid", `${id}: invalid severity ${entry.severity}`);

  if (entry.evidence.length === 0) push("evidence.empty", `${id}: evidence[] is empty`);
  if (entry.evidence.length > ctx.settings.budget.evidence_max) {
    push("evidence.too_many", `${id}: ${entry.evidence.length} evidence items (max ${ctx.settings.budget.evidence_max})`);
  }
  const seenRefs = new Set<string>();
  let latest: number | null = null;
  for (const evidence of entry.evidence) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(evidence.repo)) {
      push("evidence.ref_missing", `${id}: evidence repo must be owner/name (got ${evidence.repo})`);
    }
    const observed = parseInstant(evidence.observed_at);
    if (observed === null || evidence.observed_at.length === 0) {
      push("evidence.ref_missing", `${id}: evidence observed_at is not ISO 8601: ${evidence.observed_at}`);
    } else {
      if (observed > ctx.today.getTime()) push("evidence.future", `${id}: evidence observed_at is in the future`);
      if (latest === null || observed > latest) latest = observed;
    }
    if (evidence.type === "file" || evidence.type === "command") {
      const key = evidenceKey(evidence);
      if (seenRefs.has(key)) push("evidence.duplicate", `${id}: duplicate evidence ${evidenceRef(evidence)}`);
      seenRefs.add(key);
      if (evidence.type === "file") {
        const filePath = evidence.path ?? "";
        if (filePath.length === 0) {
          push("evidence.ref_missing", `${id}: file evidence needs a path`);
        } else if (filePath.startsWith("/") || filePath.split("/").includes("..")) {
          push("evidence.ref_missing", `${id}: file evidence path must be repository-relative (got ${filePath})`);
        } else if (ctx.settings.pathExists !== undefined && !ctx.settings.pathExists(filePath)) {
          push("evidence.ref_missing", `${id}: file evidence path ${filePath} does not exist`);
        }
        if (evidence.line === null || evidence.line === undefined || !Number.isInteger(evidence.line) || evidence.line < 0) {
          push("evidence.ref_missing", `${id}: file evidence needs a non-negative integer line`);
        }
      } else {
        if ((evidence.command ?? "").trim().length === 0) {
          push("evidence.ref_missing", `${id}: command evidence needs a non-empty command`);
        }
        if (evidence.exit_code === null || evidence.exit_code === undefined || !Number.isInteger(evidence.exit_code)) {
          push("evidence.ref_missing", `${id}: command evidence needs an integer exit_code`);
        }
      }
    } else {
      const refCount = [evidence.sha, evidence.number, evidence.tag, evidence.run_id].filter((value) => value !== null && value !== undefined).length;
      if (refCount !== 1) {
        push("evidence.ref_missing", `${id}: ${evidence.type} evidence must set exactly one of sha/number/tag/run_id`);
      }
      const target = evidenceTargetRef(evidence);
      if (target === null) {
        push("evidence.ref_missing", `${id}: ${evidence.type} evidence is missing its ${typeField(evidence.type)}`);
      } else {
        const key = evidenceKey(evidence);
        if (seenRefs.has(key)) push("evidence.duplicate", `${id}: duplicate evidence ${evidenceRef(evidence)}`);
        seenRefs.add(key);
        if (evidence.type === "commit" && !/^[0-9a-f]{40}$/.test(evidence.sha ?? "")) {
          push("evidence.sha_short", `${id}: commit sha must be 40 lowercase hex (got ${evidence.sha ?? "missing"})`);
        }
        if ((evidence.type === "pr" || evidence.type === "issue") && (!Number.isInteger(evidence.number) || (evidence.number ?? 0) < 1)) {
          push("evidence.ref_missing", `${id}: ${evidence.type} evidence needs a positive number`);
        }
        if (evidence.type === "check_run" && !/^\d+$/.test(evidence.run_id ?? "")) {
          push("evidence.ref_missing", `${id}: check evidence needs a numeric run id`);
        }
        if (evidence.type === "release" && (evidence.tag ?? "").length === 0) {
          push("evidence.ref_missing", `${id}: release evidence needs a non-empty tag`);
        }
      }
    }
    const urlProblem = validateEvidenceUrl(evidence);
    if (urlProblem !== null) {
      push(urlProblem.startsWith("url is not") ? "evidence.url_invalid" : "evidence.url_mismatch", `${id}: ${urlProblem}`);
    }
  }

  if (entry.evidence.some((evidence) => evidence.type === "command") && !entry.evidence.some((evidence) => evidence.type === "commit" || evidence.type === "file" || evidence.type === "check_run" || evidence.type === "pr")) {
    push("evidence.unpinned", `${id}: command evidence is self-reported; pair it with commit, file, check_run, or pr evidence`);
  }

  const last = parseInstant(entry.last_evidence_at);
  if (last === null) {
    push("evidence.last_mismatch", `${id}: last_evidence_at is not a timestamp`);
  } else if (latest !== null && last !== latest) {
    push("evidence.last_mismatch", `${id}: last_evidence_at ${entry.last_evidence_at} is not the latest evidence`);
  }

  if (entry.kind === "seen") {
    if (entry.dates.length === 0) push("kind.seen_without_dates", `${id}: seen entry has no dates`);
    const sorted = [...entry.dates].sort();
    const unique = new Set(entry.dates);
    if (unique.size !== entry.dates.length || sorted.join(",") !== entry.dates.join(",")) {
      push("kind.dates_unsorted", `${id}: dates[] must be unique and ascending`);
    }
    for (const date of entry.dates) {
      if (!isDate(date)) {
        push("schema.invalid", `${id}: date ${date} is not YYYY-MM-DD`);
        continue;
      }
      if (!entry.evidence.some((evidence) => evidenceDate(evidence) === date)) {
        push("evidence.date_without_evidence", `${id}: date ${date} has no evidence observed_at on that day`);
      }
    }
    if (entry.since !== null || entry.last_verified !== null) {
      push("kind.seen_with_open_fields", `${id}: seen entry must have since=null and last_verified=null`);
    }
  } else {
    if (entry.dates.length > 0) push("kind.dates_on_open_since", `${id}: open_since entry must have dates=[]`);
    if (entry.since === null) push("kind.open_since_without_since", `${id}: open_since entry has no since`);
    if (entry.last_verified === null) push("kind.open_since_without_verification", `${id}: open_since entry has no last_verified`);
    if (entry.since !== null && !isDate(entry.since)) push("schema.invalid", `${id}: since is not YYYY-MM-DD`);
    if (entry.last_verified !== null && !isDate(entry.last_verified)) push("schema.invalid", `${id}: last_verified is not YYYY-MM-DD`);
    if (entry.since !== null && entry.last_verified !== null) {
      if (entry.last_verified < entry.since) push("kind.verified_before_since", `${id}: last_verified ${entry.last_verified} < since ${entry.since}`);
      if (entry.last_verified > utcDate(ctx.today)) push("kind.verified_future", `${id}: last_verified is in the future`);
    }
  }

  if (!entry.owner.startsWith("role:")) {
    push("owner.not_role", `${id}: owner ${entry.owner} is not a role:`);
  } else if (ctx.index !== null && !ctx.index.owners.some((owner) => owner.role === entry.owner)) {
    push("owner.unknown", `${id}: owner ${entry.owner} is not in index.yaml owners[]`);
  }

  if (ctx.shardName !== null && entry.shard !== ctx.shardName) {
    push("shard.mismatch", `${id}: entry.shard ${entry.shard} does not match file shard ${ctx.shardName}`);
  }
  if (ctx.index !== null && !ctx.index.shards.some((shard) => shard.name === entry.shard)) {
    push("shard.unknown", `${id}: shard ${entry.shard} is not in index.yaml`);
  }

  if (!isHandle(entry.created_by)) push("schema.invalid", `${id}: created_by must be a human GitHub handle`);
  if (entry.source !== null && !/^session:[a-z0-9-]{1,64}$/.test(entry.source)) {
    push("source.invalid", `${id}: source must be session:<session-id> (got ${entry.source})`);
  }

  for (const ref of entry.cross_refs) {
    if (ref === id) {
      push("cross_ref.invalid", `${id}: cross_refs may not reference itself`);
    } else if (!ctx.activeEntries.some((candidate) => candidate.id === ref)) {
      push("cross_ref.invalid", `${id}: cross_ref ${ref} is not an active entry`);
    }
  }
  for (const ref of entry.supersedes) {
    if (!ctx.archivedEntries.some((candidate) => candidate.id === ref)) {
      push("supersede.invalid", `${id}: supersedes ${ref} is not a retired entry`);
    }
  }

  if (!Number.isInteger(entry.version) || entry.version < 1) push("schema.invalid", `${id}: version must be >= 1`);
  if (!isTimestamp(entry.created_at)) push("schema.invalid", `${id}: created_at is not a timestamp`);
  if (!isTimestamp(entry.updated_at)) push("schema.invalid", `${id}: updated_at is not a timestamp`);
  if (isTimestamp(entry.created_at) && isTimestamp(entry.updated_at)) {
    if ((parseInstant(entry.updated_at) ?? 0) < (parseInstant(entry.created_at) ?? 0)) {
      push("schema.invalid", `${id}: updated_at is before created_at`);
    }
  }

  if (entry.author_agent !== null) {
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(entry.author_agent)) {
      push("agent.invalid", `${id}: author_agent must be a lowercase registry key`);
    } else if (ctx.agents === null || !ctx.agents.agents.some((agent) => agent.key === entry.author_agent)) {
      push("agent.unregistered", `${id}: author_agent ${entry.author_agent} is not registered in docs/ledger/agents.yaml`);
    }
  }
  if (entry.attested_at_commit !== null && !/^[0-9a-f]{40}$/.test(entry.attested_at_commit)) {
    push("attestation.invalid", `${id}: attested_at_commit must be a full 40-character lowercase SHA`);
  }

  if (entry.state === "candidate") {
    if (entry.promoted !== null) push("promotion.incomplete", `${id}: candidate must not carry a promoted block`);
    if (entry.retired !== null) push("retire.incomplete", `${id}: candidate must not carry a retired block`);
  } else if (entry.state === "promoted") {
    if (entry.promoted === null) {
      push("promotion.incomplete", `${id}: promoted state has no promoted block`);
    } else {
      if (ruleIdForm(entry.promoted.rule_id) === null) {
        push("promotion.incomplete", `${id}: promoted.rule_id ${entry.promoted.rule_id} is malformed`);
      }
      if (!isTimestamp(entry.promoted.at)) push("promotion.incomplete", `${id}: promoted.at is not a timestamp`);
      if (!isHandle(entry.promoted.by)) push("promotion.incomplete", `${id}: promoted.by is not a handle`);
      const ownerHandle = ctx.index?.owners.find((owner) => owner.role === entry.owner)?.handle;
      const basis = entry.promoted.review_basis;
      if (ctx.settings.review.mode === "self-signed" && basis === "second-party") {
        push("promotion.second_party_unproven", `${id}: review.mode is self-signed; a second-party review cannot be proven`);
      }
      if (basis === "second-party") {
        if (entry.promoted.reviewed_by === null || !isHandle(entry.promoted.reviewed_by)) {
          push("promotion.incomplete", `${id}: second-party needs a reviewed_by handle`);
        } else if (
          entry.promoted.by === entry.promoted.reviewed_by ||
          entry.promoted.reviewed_by === entry.created_by ||
          (ownerHandle !== undefined && entry.promoted.reviewed_by === ownerHandle)
        ) {
          push("promotion.self_review", `${id}: second-party reviewed_by must differ from by, created_by, and the shard owner`);
        }
        if (entry.promoted.verified_by !== null && entry.promoted.verified_by.trim().length > 0) {
          push("promotion.incomplete", `${id}: second-party must not carry verified_by`);
        }
      } else if (basis === "agent") {
        if (entry.promoted.reviewed_by !== null) push("promotion.self_review", `${id}: an agent review must not claim reviewed_by`);
        if (entry.promoted.verified_by === null || entry.promoted.verified_by.trim().length === 0) {
          push("promotion.incomplete", `${id}: agent review needs verified_by (what was checked)`);
        }
      } else {
        if (entry.promoted.reviewed_by !== null) push("promotion.self_review", `${id}: a self review must not claim reviewed_by`);
        if (entry.promoted.verified_by !== null && entry.promoted.verified_by.trim().length > 0) {
          push("promotion.incomplete", `${id}: a self review must not carry verified_by`);
        }
      }
      if (entry.author_agent !== null) {
        const verifier = entry.promoted.verified_by;
        if (basis === "agent" && verifier !== null && (verifier === entry.author_agent || verifier.startsWith(`${entry.author_agent}:`))) {
          push("agent.self_review", `${id}: ${entry.author_agent} authored the entry and signed verified_by; an agent cannot verify its own work`);
        }
        if (entry.promoted.reviewed_by !== null && entry.promoted.reviewed_by.toLowerCase() === entry.author_agent.toLowerCase()) {
          push("agent.dual_role", `${id}: ${entry.author_agent} is both author_agent and reviewed_by; an agent cannot be the second human`);
        }
      }
      const rule = ctx.rules.find((candidate) => candidate.id === entry.promoted?.rule_id);
      if (rule === undefined) {
        push("rule.unknown_entry", `${id}: promoted.rule_id ${entry.promoted.rule_id} does not exist in rules.yaml`);
      } else if (!rule.entry_ids.includes(id)) {
        push("rule.unknown_entry", `${id}: rule ${rule.id} does not list ${id} in entry_ids`);
      }
      if (entry.retired !== null) push("retire.incomplete", `${id}: promoted must not carry a retired block`);
      if (entry.promoted.pr !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(entry.promoted.pr)) {
        push("promotion.incomplete", `${id}: promoted.pr must be owner/repo#n`);
      }
      if (entry.promoted.pr === null && isTimestamp(entry.promoted.at)) {
        const promotedDays = daysBetween(utcDate(new Date(entry.promoted.at)), utcDate(ctx.today));
        if (promotedDays > 7) {
          push("promoted.no_pr", `${id}: promoted ${promotedDays} days ago with no PR link`, { severity: "warning" });
        }
      }
    }
  } else {
    if (!ctx.archived) push("shard.retired_entry", `${id}: retired entry is still in an active shard`);
    if (entry.retired === null) {
      push("retire.incomplete", `${id}: retired state has no retired block`);
    } else {
      if (!RETIRE_REASONS.includes(entry.retired.reason)) push("retire.incomplete", `${id}: invalid retire reason`);
      if (!isTimestamp(entry.retired.at)) push("retire.incomplete", `${id}: retired.at is not a timestamp`);
      if (!isHandle(entry.retired.by)) push("retire.incomplete", `${id}: retired.by is not a handle`);
      if ((entry.retired.reason === "rejected" || entry.retired.reason === "duplicate") && entry.retired.reviewed_by === null) {
        push("retire.review_required", `${id}: reason ${entry.retired.reason} has no reviewed_by`);
      }
      if (entry.retired.reviewed_by !== null) {
        if (!isHandle(entry.retired.reviewed_by)) {
          push("retire.incomplete", `${id}: retired.reviewed_by is not a handle`);
        } else {
          const ownerHandle = ctx.index?.owners.find((owner) => owner.role === entry.owner)?.handle;
          const reviewer = entry.retired.reviewed_by.toLowerCase();
          if (
            reviewer === entry.retired.by.toLowerCase() ||
            reviewer === entry.created_by.toLowerCase() ||
            (ownerHandle !== undefined && reviewer === ownerHandle.toLowerCase())
          ) {
            push("retire.review_self", `${id}: reviewed_by is the operator, author, or shard owner`);
          }
        }
      }
      if (entry.retired.pr !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(entry.retired.pr)) {
        push("retire.incomplete", `${id}: retired.pr must be owner/repo#n`);
      }
      if ((entry.retired.reason === "merged" || entry.retired.reason === "superseded") && (entry.retired.replaced_by === null || entry.retired.replaced_by.length === 0)) {
        push("retire.replaced_by", `${id}: reason ${entry.retired.reason} needs replaced_by`);
      } else if (entry.retired.replaced_by !== null && !ctx.rules.some((rule) => rule.id === entry.retired?.replaced_by)) {
        push("retire.replaced_by", `${id}: replaced_by ${entry.retired.replaced_by} does not exist`);
      }
      if ((entry.retired.reason === "rejected" || entry.retired.reason === "duplicate") && (entry.retired.note ?? "").length < 20) {
        push("retire.note", `${id}: reason ${entry.retired.reason} needs a note of at least 20 chars`);
      }
      if (entry.retired.reason === "sunset" && isTimestamp(entry.retired.at)) {
        const due = derivedSunsetAt(entry, ctx.settings.sunset_days);
        const retiredDate = instantDate(entry.retired.at) ?? "";
        if (due !== "" && retiredDate < due) {
          push("retire.not_due", `${id}: sunset is ${due}, but retirement is dated ${retiredDate}`);
        }
      }
    }
    if (entry.promoted !== null && entry.promoted.rule_id.length > 0) {
      const rule = ctx.rules.find((candidate) => candidate.id === entry.promoted?.rule_id);
      if (rule !== undefined && rule.status !== "retired") {
        push("retire.incomplete", `${id}: retired entry still points at active rule ${rule.id}`);
      }
    }
  }

  return out;
}

function typeField(type: Evidence["type"]): string {
  if (type === "commit") return "sha";
  if (type === "pr" || type === "issue") return "number";
  if (type === "release") return "tag";
  if (type === "file") return "path";
  if (type === "command") return "command";
  return "run_id";
}

function evidenceTargetRef(evidence: Evidence): string | null {
  if (evidence.type === "commit") return evidence.sha ?? null;
  if (evidence.type === "pr" || evidence.type === "issue") return evidence.number === null || evidence.number === undefined ? null : String(evidence.number);
  if (evidence.type === "release") return evidence.tag ?? null;
  if (evidence.type === "file") return evidence.path ?? null;
  if (evidence.type === "command") return evidence.command ?? null;
  return evidence.run_id ?? null;
}

export function validateRule(rule: Rule, ctx: ValidateContext): Violation[] {
  const out: Violation[] = [];
  const path = ctx.path;
  const push = (code: string, message: string, extra: { severity?: "error" | "warning" } = {}): void => {
    out.push(violation(code, message, { path, entryId: rule.id, ...extra }));
  };
  if (ruleIdForm(rule.id) === null) push("id.invalid", `invalid rule id: ${rule.id}`);
  if (rule.statement.length === 0) push("schema.invalid", `${rule.id}: statement is empty`);
  if (rule.statement.length > 200) push("schema.invalid", `${rule.id}: statement is ${rule.statement.length} chars (max 200)`);
  if (rule.scope.length === 0) {
    push("promotion.no_scope", `${rule.id}: scope is empty`);
  } else {
    for (const scope of rule.scope) {
      if (scope.startsWith("/") || scope.split("/").includes("..")) push("promotion.no_scope", `${rule.id}: scope ${scope} must be repository-relative`);
    }
  }
  if (!rule.owner.startsWith("role:") || (ctx.index !== null && !ctx.index.owners.some((owner) => owner.role === rule.owner))) {
    push("owner.unknown", `${rule.id}: owner ${rule.owner} is not in index.yaml owners[]`);
  }
  if (rule.entry_ids.length === 0) {
    push("rule.unknown_entry", `${rule.id}: entry_ids is empty`);
  } else if (rule.entry_ids.length > 1) {
    push("rule.multi_entry_unsupported", `${rule.id}: v0.1 supports exactly 1 entry per rule`);
  } else {
    const entryId = rule.entry_ids[0] as string;
    const entry = ctx.activeEntries.find((candidate) => candidate.id === entryId) ??
      ctx.archivedEntries.find((candidate) => candidate.id === entryId);
    if (entry === undefined) {
      push("rule.unknown_entry", `${rule.id}: entry ${entryId} does not exist`);
    } else if (rule.status === "active" && entry.state !== "promoted") {
      push("rule.unknown_entry", `${rule.id}: entry ${entryId} is ${entry.state}, not promoted`);
    } else if (entry.promoted?.rule_id !== rule.id) {
      push("promotion.incomplete", `${rule.id}: entry ${entryId} points at ${entry.promoted?.rule_id ?? "no rule"}`);
    }
  }
  if (!isHandle(rule.promotion.by)) push("promotion.incomplete", `${rule.id}: promotion.by is not a handle`);
  const promotedEntry = rule.entry_ids.length === 1
    ? ctx.activeEntries.find((candidate) => candidate.id === rule.entry_ids[0]) ??
      ctx.archivedEntries.find((candidate) => candidate.id === rule.entry_ids[0])
    : undefined;
  const ownerHandle = promotedEntry === undefined
    ? undefined
    : ctx.index?.owners.find((owner) => owner.role === promotedEntry.owner)?.handle;
  if (ctx.settings.review.mode === "self-signed" && rule.promotion.review_basis === "second-party") {
    push("promotion.second_party_unproven", `${rule.id}: review.mode is self-signed; a second-party review cannot be proven`);
  }
  if (rule.promotion.review_basis === "second-party") {
    if (rule.promotion.reviewed_by === null || !isHandle(rule.promotion.reviewed_by)) {
      push("promotion.incomplete", `${rule.id}: second-party needs a reviewed_by handle`);
    } else {
      const forged =
        rule.promotion.by === rule.promotion.reviewed_by ||
        (promotedEntry !== undefined && promotedEntry.created_by === rule.promotion.reviewed_by) ||
        (ownerHandle !== undefined && ownerHandle === rule.promotion.reviewed_by);
      if (forged) push("promotion.self_review", `${rule.id}: second-party reviewed_by is the author or the operator (forged independence)`);
    }
    if (rule.promotion.verified_by !== null && rule.promotion.verified_by.trim().length > 0) {
      push("promotion.incomplete", `${rule.id}: second-party must not carry verified_by`);
    }
  } else if (rule.promotion.review_basis === "agent") {
    if (rule.promotion.reviewed_by !== null) push("promotion.self_review", `${rule.id}: an agent review must not claim reviewed_by`);
    if (rule.promotion.verified_by === null || rule.promotion.verified_by.trim().length === 0) {
      push("promotion.incomplete", `${rule.id}: agent review needs verified_by (what was checked)`);
    }
  } else {
    if (rule.promotion.reviewed_by !== null) push("promotion.self_review", `${rule.id}: a self review must not claim reviewed_by`);
    if (rule.promotion.verified_by !== null && rule.promotion.verified_by.trim().length > 0) {
      push("promotion.incomplete", `${rule.id}: a self review must not carry verified_by`);
    }
    if (rule.status === "active" && rule.promotion.review_basis_legacy !== true) {
      push("promotion.self_recorded", `${rule.id}: review_basis self — no second party reviewed this rule`, { severity: "warning" });
    }
  }
  const authorAgent = promotedEntry?.author_agent ?? null;
  if (authorAgent !== null) {
    if (rule.promotion.review_basis === "agent" && rule.promotion.verified_by !== null && (rule.promotion.verified_by === authorAgent || rule.promotion.verified_by.startsWith(`${authorAgent}:`))) {
      push("agent.self_review", `${rule.id}: ${authorAgent} authored the entry and signed verified_by; an agent cannot verify its own work`);
    }
    if (rule.promotion.reviewed_by !== null && rule.promotion.reviewed_by.toLowerCase() === authorAgent.toLowerCase()) {
      push("agent.dual_role", `${rule.id}: ${authorAgent} is both author_agent and reviewed_by; an agent cannot be the second human`);
    }
  }
  if (!isTimestamp(rule.promotion.at)) push("promotion.incomplete", `${rule.id}: promotion.at is not a timestamp`);
  if (rule.promotion.pr !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(rule.promotion.pr)) {
    push("promotion.incomplete", `${rule.id}: promotion.pr must be owner/repo#n`);
  }

  if (rule.status === "active") {
    if (rule.mechanizable) {
      if (rule.guard_ids.length === 0 && rule.guard_waiver === null) {
        push("rule.no_guard", `${rule.id}: mechanizable with no guard and no waiver`);
      }
      for (const guardId of rule.guard_ids) {
        if (!ctx.guardIds.has(guardId)) push("rule.no_guard", `${rule.id}: guard ${guardId} is not in guards.yaml`);
      }
      if (rule.guard_waiver !== null) {
        if (!isDate(rule.guard_waiver.expires_at)) {
          push("schema.invalid", `${rule.id}: guard_waiver.expires_at is not YYYY-MM-DD`);
        } else if (rule.guard_waiver.expires_at < utcDate(ctx.today)) {
          push("rule.waiver_expired", `${rule.id}: guard waiver expired on ${rule.guard_waiver.expires_at}`);
        }
        if (!isHandle(rule.guard_waiver.approved_by)) push("schema.invalid", `${rule.id}: waiver approved_by is not a handle`);
      }
    } else if (rule.manual_check === null) {
      push("rule.no_manual_check", `${rule.id}: mechanizable=false needs manual_check`);
    } else {
      if (!/^(JUDGMENT|PROD_DATA|REAL_ACCOUNT|VISUAL|FLAKY|SECURITY|TOOLING)$/.test(rule.manual_check.reason_code)) {
        push("schema.invalid", `${rule.id}: invalid manual_check.reason_code`);
      }
      if (rule.manual_check.question.length < 10) push("schema.invalid", `${rule.id}: manual_check.question is too short`);
      if (rule.manual_check.where.length === 0) push("schema.invalid", `${rule.id}: manual_check.where is empty`);
    }
  }

  if (!isDate(rule.sunset_at)) {
    push("schema.invalid", `${rule.id}: sunset_at is not YYYY-MM-DD`);
  } else {
    const entryId = rule.entry_ids[0];
    const entry = entryId === undefined ? undefined : [...ctx.activeEntries, ...ctx.archivedEntries].find((candidate) => candidate.id === entryId);
    if (entry !== undefined) {
      const derived = derivedSunsetAt(entry, ctx.settings.sunset_days);
      if (derived !== "" && derived !== rule.sunset_at) {
        push("rule.sunset_stale", `${rule.id}: sunset_at ${rule.sunset_at} should be ${derived}`);
      }
    }
  }
  if (!Number.isInteger(rule.version) || rule.version < 1) push("schema.invalid", `${rule.id}: version must be >= 1`);
  if (!isTimestamp(rule.created_at)) push("schema.invalid", `${rule.id}: created_at is not a timestamp`);
  if (!isTimestamp(rule.updated_at)) push("schema.invalid", `${rule.id}: updated_at is not a timestamp`);
  return out;
}

function validateGuard(guard: Guard, ctx: ValidateContext): Violation[] {
  const out: Violation[] = [];
  const path = ctx.path;
  const push = (code: string, message: string, extra: { severity?: "error" | "warning" } = {}): void => {
    out.push(violation(code, message, { path, entryId: guard.id, ...extra }));
  };
  if (guardIdForm(guard.id) === null) push("id.invalid", `invalid guard id: ${guard.id}`);
  if (guard.rule_ids.length === 0) push("rule.orphan_guard", `${guard.id}: rule_ids is empty`);
  for (const ruleId of guard.rule_ids) {
    const rule = ctx.rules.find((candidate) => candidate.id === ruleId);
    if (rule === undefined) push("rule.orphan_guard", `${guard.id}: rule ${ruleId} does not exist`);
    else if (rule.status !== "active" && guard.status === "active") push("rule.orphan_guard", `${guard.id}: rule ${ruleId} is retired`);
  }
  if (guard.path.length === 0) {
    push("guard.path_missing", `${guard.id}: path is empty`);
  } else if (ctx.settings.pathExists !== undefined && !ctx.settings.pathExists(guard.path)) {
    push("guard.path_missing", `${guard.id}: path ${guard.path} does not exist`);
  }
  if (guard.command.length === 0) {
    push("guard.command_missing", `${guard.id}: command is empty`);
  } else if (guard.command.includes("&&") || guard.command.includes(";")) {
    push("guard.command_missing", `${guard.id}: command must be a single command without && or ;`);
  }
  const contract = guard.failure_contract;
  if (!(contract.rule && contract.why && contract.where && contract.what && contract.how)) {
    push("guard.contract_incomplete", `${guard.id}: failure_contract must be true for all five parts`);
  }
  if (guard.status === "active") {
    if (guard.red_proof === null) {
      push("guard.red_proof_missing", `${guard.id}: active guard has no red_proof`);
    } else {
      if (!/^[0-9a-f]{40}$/.test(guard.red_proof.base_sha)) push("guard.red_proof_missing", `${guard.id}: red_proof.base_sha must be 40 hex`);
      if (!isTimestamp(guard.red_proof.at)) push("guard.red_proof_missing", `${guard.id}: red_proof.at is not a timestamp`);
      if (!/^https:\/\//.test(guard.red_proof.log_url)) push("guard.red_proof_missing", `${guard.id}: red_proof.log_url must be https`);
    }
  }
  if (guard.status === "quarantined") {
    if (guard.quarantine === null) {
      push("schema.invalid", `${guard.id}: quarantined guard needs a quarantine block`);
    } else if (isDate(guard.quarantine.review_at) && guard.quarantine.review_at < utcDate(ctx.today)) {
      push("guard.quarantine_stale", `${guard.id}: quarantine review was due ${guard.quarantine.review_at}`, { severity: "warning" });
    }
  }
  if (!Number.isInteger(guard.timeout_seconds) || guard.timeout_seconds < 1 || guard.timeout_seconds > 300) {
    push("schema.invalid", `${guard.id}: timeout_seconds must be 1..300`);
  }
  if (!isTimestamp(guard.created_at) || !isTimestamp(guard.updated_at)) {
    push("schema.invalid", `${guard.id}: created_at/updated_at must be timestamps`);
  }
  return out;
}

export function analyzeLedger(snapshot: LedgerSnapshot, settings: LedgerSettings, today: Date): Analysis {
  const violations: Violation[] = [];
  const report: Report = (code, message, options) => {
    violations.push(violation(code, message, options));
  };
  const todayDate = utcDate(today);

  let index: IndexDoc | null = null;
  if (snapshot.indexText === null) {
    violations.push(violation("ledger.missing", `${snapshot.ledgerDir}/index.yaml does not exist`, { path: `${snapshot.ledgerDir}/index.yaml` }));
  } else {
    index = parseYamlSafely(snapshot.indexText, `${snapshot.ledgerDir}/index.yaml`, report, (raw, path) => parseIndex(raw, path, report));
    if (index !== null) {
      if (settings.promotion.agent_handles.length > 0) {
        violations.push(
          violation(
            "config.agent_handles_deprecated",
            `ledger.promotion.agent_handles lists ${settings.promotion.agent_handles.length} handle(s); docs/ledger/agents.yaml is the only authority and v0.3 removes this key`,
            { path: "ratchet.yaml", severity: "warning" },
          ),
        );
      }
      if (index.repo !== settings.repo) {
        violations.push(violation("index.repo_mismatch", `index.yaml repo ${index.repo} does not match ratchet.yaml repo ${settings.repo}`, { path: `${snapshot.ledgerDir}/index.yaml` }));
      }
      if (!isTimestamp(index.updated_at)) violations.push(violation("schema.invalid", `index.yaml updated_at is not a timestamp`, { path: `${snapshot.ledgerDir}/index.yaml` }));
      const roles = new Set(index.owners.map((owner) => owner.role));
      const seenRoles = new Set<string>();
      for (const owner of index.owners) {
        if (!owner.role.startsWith("role:")) {
          violations.push(violation("owner.not_role", `index.yaml owner ${owner.role} is not a role:`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        }
        if (seenRoles.has(owner.role)) violations.push(violation("id.duplicate", `index.yaml has duplicate owner role ${owner.role}`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        seenRoles.add(owner.role);
        if (!isHandle(owner.handle)) violations.push(violation("schema.invalid", `index.yaml owner ${owner.role} has invalid handle`, { path: `${snapshot.ledgerDir}/index.yaml` }));
      }
      const seenShards = new Set<string>();
      for (const shard of index.shards) {
        if (!/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?$/.test(shard.name)) {
          violations.push(violation("schema.invalid", `index.yaml shard name ${shard.name} is invalid`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        }
        if (seenShards.has(shard.name)) violations.push(violation("id.duplicate", `index.yaml has duplicate shard ${shard.name}`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        seenShards.add(shard.name);
        if (!shard.path.startsWith("shards/") || shard.path.includes("..")) {
          violations.push(violation("schema.invalid", `index.yaml shard ${shard.name} path must be under shards/`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        }
        if (!roles.has(shard.owner)) {
          violations.push(violation("owner.unknown", `index.yaml shard ${shard.name} owner ${shard.owner} is not in owners[]`, { path: `${snapshot.ledgerDir}/index.yaml` }));
        }
      }
    }
  }

  const indexedPaths = new Set((index?.shards ?? []).map((shard) => `${snapshot.ledgerDir}/${shard.path}`));
  const entries: EntryRecord[] = [];
  const archived: EntryRecord[] = [];
  const shardStats: ShardStat[] = [];

  for (const file of snapshot.shardFiles) {
    const display = file.path;
    const raw = parseYamlSafely(file.text, display, report, (value, path) => parseShard(value, path, report));
    if (raw === null) continue;
    const stat = {
      path: display,
      shard: raw.shard,
      lines: lineCount(file.text),
      bytes: byteCount(file.text),
      entries: raw.entries.length,
    };
    shardStats.push(stat);
    if (!indexedPaths.has(display)) {
      violations.push(violation("shard.unknown", `${display} is not listed in index.yaml`, { path: display }));
    }
    if (!isTimestamp(raw.updated_at)) violations.push(violation("schema.invalid", `${display} updated_at is not a timestamp`, { path: display }));
    for (const entry of raw.entries) {
      entries.push({ entry, path: display, shardName: raw.shard, archived: false });
    }
    const budget = settings.budget;
    const over: string[] = [];
    if (stat.lines > budget.shard_max_lines) over.push(`${stat.lines}/${budget.shard_max_lines} lines`);
    if (stat.entries > budget.shard_max_entries) over.push(`${stat.entries}/${budget.shard_max_entries} entries`);
    if (stat.bytes > budget.shard_max_bytes) over.push(`${stat.bytes}/${budget.shard_max_bytes} bytes`);
    if (over.length > 0) {
      const overLines = Math.max(0, stat.lines - budget.shard_max_lines);
      const perEntry = stat.entries > 0 ? Math.max(1, Math.round(stat.lines / stat.entries)) : 1;
      const moveCount = Math.max(1, Math.ceil(overLines / perEntry));
      const suggestion = `${snapshot.ledgerDir}/shards/${(raw.shard.split("/")[0] ?? raw.shard)}-2.yaml`;
      violations.push(
        violation("shard.over_budget", `${display} is over budget: ${over.join(", ")}`, {
          path: display,
          what: `Split ${raw.shard}: move about ${moveCount} entries into ${suggestion} and list it in index.yaml under the same owner (that is how verification/ci and verification/release were split), or merge entries that share a class_key; do not raise shard_max_lines.`,
        }),
      );
    }
  }

  for (const file of snapshot.archiveFiles) {
    const display = file.path;
    const archive = parseYamlSafely(file.text, display, report, (value, path) => parseArchive(value, path, report));
    if (archive === null) continue;
    if (archive.entry === null) continue;
    const expected = file.path.split("/").pop()?.replace(/\.yaml$/, "") ?? "";
    if (archive.entry.id !== expected) {
      violations.push(violation("id.invalid", `${display} tombstone holds ${archive.entry.id}, expected ${expected}`, { path: display, entryId: archive.entry.id }));
    }
    archived.push({ entry: archive.entry, path: display, shardName: archive.shard, archived: true });
  }

  let rulesDoc: RulesDoc = { schema_version: 1, updated_at: nowIso(today), rules: [] };
  if (snapshot.rulesText !== null) {
    const parsed = parseYamlSafely(snapshot.rulesText, `${snapshot.ledgerDir}/rules.yaml`, report, (value, path) => parseRules(value, path, report));
    if (parsed !== null) rulesDoc = parsed;
    if (lineCount(snapshot.rulesText) > settings.budget.rules_max_lines) {
      violations.push(
        violation("promotion.rules_over_budget", `rules.yaml is ${lineCount(snapshot.rulesText)}/${settings.budget.rules_max_lines} lines`, {
          path: `${snapshot.ledgerDir}/rules.yaml`,
        }),
      );
    }
  } else {
    violations.push(violation("ledger.missing", `${snapshot.ledgerDir}/rules.yaml does not exist`, { path: `${snapshot.ledgerDir}/rules.yaml` }));
  }

  let guardsDoc: GuardsDoc = { schema_version: 1, updated_at: nowIso(today), guards: [] };
  if (snapshot.guardsText !== null) {
    const parsed = parseYamlSafely(snapshot.guardsText, `${snapshot.ledgerDir}/guards.yaml`, report, (value, path) => parseGuards(value, path, report));
    if (parsed !== null) guardsDoc = parsed;
  } else {
    violations.push(violation("ledger.missing", `${snapshot.ledgerDir}/guards.yaml does not exist`, { path: `${snapshot.ledgerDir}/guards.yaml` }));
  }

  let watermarks: WatermarksDoc | null = null;
  if (snapshot.watermarksText === null) {
    violations.push(violation("ledger.missing", `${snapshot.ledgerDir}/state/watermarks.yaml does not exist`, { path: `${snapshot.ledgerDir}/state/watermarks.yaml` }));
  } else {
    const display = `${snapshot.ledgerDir}/state/watermarks.yaml`;
    watermarks = parseYamlSafely(snapshot.watermarksText, display, report, (value, path) => parseWatermarks(value, path, report));
    if (watermarks !== null) {
      if (watermarks.repo !== settings.repo) {
        violations.push(violation("watermark.invalid", `${display} repo ${watermarks.repo} does not match ${settings.repo}`, { path: display }));
      }
      if (!isTimestamp(watermarks.updated_at)) violations.push(violation("watermark.invalid", `${display} updated_at is not a timestamp`, { path: display }));
      for (const [source, entry] of Object.entries(watermarks.reviewed_through)) {
        if (!isTimestamp(entry.at)) violations.push(violation("watermark.invalid", `${display} ${source}.at is not a timestamp`, { path: display }));
        if (entry.id.length === 0) violations.push(violation("watermark.invalid", `${display} ${source}.id is empty`, { path: display }));
        if (entry.overlap_hours < 0 || entry.overlap_hours > 168) violations.push(violation("watermark.invalid", `${display} ${source}.overlap_hours must be 0..168`, { path: display }));
        if (entry.lag_minutes < 0 || entry.lag_minutes > 120) violations.push(violation("watermark.invalid", `${display} ${source}.lag_minutes must be 0..120`, { path: display }));
        if (source === "releases" && (entry.tag === null || entry.tag.length === 0)) {
          violations.push(violation("watermark.invalid", `${display} releases.tag is required`, { path: display }));
        }
        if (entry.untrusted) {
          violations.push(violation("watermark.untrusted", `${display} ${source} is marked untrusted`, { path: display, severity: "warning" }));
        }
      }
    }
  }

  let breakGlass: BreakGlassDoc | null = null;
  if (snapshot.breakGlassText !== null) {
    const display = `${snapshot.ledgerDir}/state/break-glass.yaml`;
    breakGlass = parseYamlSafely(snapshot.breakGlassText, display, report, (value, path) => parseBreakGlass(value, path, report));
    if (breakGlass !== null) {
      for (const record of breakGlass.records) {
        if (record.status === "open" && isDate(record.expires_at) && record.expires_at < todayDate) {
          violations.push(violation("breakglass.expired", `${record.id} expired on ${record.expires_at}`, { path: display, entryId: record.id }));
        }
        if (record.requested_by === record.approved_by) {
          violations.push(violation("breakglass.self_approval", `${record.id} approved by its requester`, { path: display, entryId: record.id }));
        }
        if (isDate(record.created_at.slice(0, 10)) && isDate(record.expires_at)) {
          const max = addDays(record.created_at.slice(0, 10), 30);
          if (record.expires_at > max) {
            violations.push(violation("breakglass.expiry_too_long", `${record.id} expires ${record.expires_at}, more than 30 days after creation`, { path: display, entryId: record.id }));
          }
        }
      }
    }
  }

  let agents: AgentsDoc | null = null;
  if (snapshot.agentRegistryText !== null) {
    agents = parseYamlSafely(
      snapshot.agentRegistryText,
      `${snapshot.ledgerDir}/agents.yaml`,
      report,
      (value, path) => parseAgents(value, path, report),
    );
  }

  const allIds = new Set(entries.map((record) => record.entry.id));
  const archivedIds = new Set(archived.map((record) => record.entry.id));
  const guardIds = new Set(guardsDoc.guards.map((guard) => guard.id));
  const ctxBase = {
    index,
    settings,
    today,
    rules: rulesDoc.rules,
    activeEntries: entries.map((record) => record.entry),
    archivedEntries: archived.map((record) => record.entry),
    guardIds,
    agents,
  };

  const seenIds = new Set<string>();
  const seenClasses = new Map<string, string>();
  for (const record of entries) {
    const entry = record.entry;
    if (seenIds.has(entry.id)) {
      violations.push(violation("id.duplicate", `${entry.id} appears more than once in active shards`, { path: record.path, entryId: entry.id }));
    }
    seenIds.add(entry.id);
    if (archivedIds.has(entry.id)) {
      violations.push(violation("id.reused", `${entry.id} already exists in archive/`, { path: record.path, entryId: entry.id }));
    }
    const previous = seenClasses.get(entry.class_key);
    if (previous !== undefined) {
      violations.push(violation("class.duplicate", `${entry.id} and ${previous} share class_key ${entry.class_key}`, { path: record.path, entryId: entry.id }));
    } else {
      seenClasses.set(entry.class_key, entry.id);
    }
    violations.push(...validateEntry(entry, { ...ctxBase, path: record.path, shardName: record.shardName, archived: false }));
  }
  const archivedSeen = new Set<string>();
  for (const record of archived) {
    if (archivedSeen.has(record.entry.id)) {
      violations.push(violation("id.duplicate", `${record.entry.id} has more than one tombstone`, { path: record.path, entryId: record.entry.id }));
    }
    archivedSeen.add(record.entry.id);
    violations.push(...validateEntry(record.entry, { ...ctxBase, path: record.path, shardName: record.shardName, archived: true }));
  }

  const ruleIds = new Set<string>();
  for (const rule of rulesDoc.rules) {
    if (ruleIds.has(rule.id)) violations.push(violation("id.duplicate", `duplicate rule id ${rule.id}`, { path: `${snapshot.ledgerDir}/rules.yaml`, entryId: rule.id }));
    ruleIds.add(rule.id);
    violations.push(...validateRule(rule, { ...ctxBase, path: `${snapshot.ledgerDir}/rules.yaml`, shardName: null, archived: false }));
  }
  const scopes = new Map<string, string>();
  for (const rule of rulesDoc.rules.filter((candidate) => candidate.status === "active")) {
    const key = [...rule.scope].sort().join("|");
    const previous = scopes.get(key);
    if (previous !== undefined) {
      violations.push(
        violation("rule.duplicate_scope", `${rule.id} and ${previous} have identical scope`, {
          path: `${snapshot.ledgerDir}/rules.yaml`,
          entryId: rule.id,
          severity: "warning",
        }),
      );
    } else {
      scopes.set(key, rule.id);
    }
  }

  const guardSignatures = new Map<string, string>();
  const seenGuardIds = new Set<string>();
  for (const guard of guardsDoc.guards) {
    if (seenGuardIds.has(guard.id)) {
      violations.push(violation("id.duplicate", `duplicate guard id ${guard.id}`, { path: `${snapshot.ledgerDir}/guards.yaml`, entryId: guard.id }));
    }
    seenGuardIds.add(guard.id);
    const signature = `${guard.path}|${guard.command}`;
    const previous = guardSignatures.get(signature);
    if (previous !== undefined) {
      violations.push(violation("guard.duplicate", `${guard.id} duplicates ${previous}`, { path: `${snapshot.ledgerDir}/guards.yaml`, entryId: guard.id }));
    } else {
      guardSignatures.set(signature, guard.id);
    }
    violations.push(...validateGuard(guard, { ...ctxBase, path: `${snapshot.ledgerDir}/guards.yaml`, shardName: null, archived: false }));
  }

  const audit = parseAudit(snapshot.auditText, `${snapshot.ledgerDir}/state/audit.jsonl`, report);
  for (const record of entries) {
    if (record.entry.state === "promoted" && !audit.some((event) => event.action === "promote" && event.target === record.entry.id)) {
      violations.push(violation("audit.missing_event", `${record.entry.id} is promoted with no promote event in audit.jsonl`, {
        path: record.path,
        entryId: record.entry.id,
        severity: "warning",
      }));
    }
  }
  for (const record of archived) {
    if (!audit.some((event) => event.action === "retire" && event.target === record.entry.id)) {
      violations.push(violation("audit.missing_event", `${record.entry.id} is retired with no retire event in audit.jsonl`, {
        path: record.path,
        entryId: record.entry.id,
        severity: "warning",
      }));
    }
  }

  const session = computeSession(snapshot, shardStats, rulesDoc.rules, settings);
  if (session.bytes > session.budget_bytes) {
    violations.push(
      violation("session.over_budget", `worst-case session is ${session.bytes}/${session.budget_bytes} bytes`, {
        path: snapshot.ledgerDir,
        what: `Shrink the largest shard (${session.largest_shard ?? "none"}): retire or merge entries until AGENTS.md + index + shard + rules fits ${session.budget_bytes} bytes.`,
      }),
    );
  }
  if (session.lines > session.budget_lines) {
    violations.push(
      violation("session.over_budget", `worst-case session is ${session.lines}/${session.budget_lines} lines`, {
        path: snapshot.ledgerDir,
        what: `Shrink the largest shard (${session.largest_shard ?? "none"}) until AGENTS.md + index + shard + rules fits ${session.budget_lines} lines.`,
      }),
    );
  }

  dedupe(violations).sort(compareViolations);

  return {
    index,
    agents,
    rulesDoc,
    guardsDoc,
    watermarks,
    breakGlass,
    entries,
    archived,
    rules: rulesDoc.rules.map((rule) => ({ rule, path: `${snapshot.ledgerDir}/rules.yaml` })),
    guards: guardsDoc.guards.map((guard) => ({ guard, path: `${snapshot.ledgerDir}/guards.yaml` })),
    violations,
    counts: {
      entries: entries.length,
      archived: archived.length,
      shards: shardStats.length,
      rules: rulesDoc.rules.length,
      guards: guardsDoc.guards.length,
      legacy_ids: [...entries, ...archived].filter((record) => isLegacyEntryId(record.entry.id)).length,
    },
    shardStats,
    session,
    repoRoot: snapshot.repoRoot,
    ledgerDir: snapshot.ledgerDir,
    today: todayDate,
  };
}

function parseYamlSafely<T>(
  text: string,
  path: string,
  report: Report,
  parse: (value: unknown, path: string) => T,
): T | null {
  let raw: unknown;
  try {
    raw = parseYamlText(text);
  } catch (error) {
    report("schema.invalid", `${path} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`, { path });
    return null;
  }
  return parse(raw, path);
}

function computeSession(
  snapshot: LedgerSnapshot,
  shardStats: ShardStat[],
  rules: Rule[],
  settings: LedgerSettings,
): SessionStat {
  const largest = shardStats.reduce<ShardStat | null>((best, current) => (best === null || current.bytes > best.bytes ? current : best), null);
  let bytes = byteCount(snapshot.agentsText ?? "") + byteCount(snapshot.indexText ?? "");
  let lines = lineCount(snapshot.agentsText ?? "") + lineCount(snapshot.indexText ?? "");
  if (largest !== null) {
    bytes += largest.bytes;
    lines += largest.lines;
    const referenced = new Set<string>();
    for (const record of snapshot.shardFiles) {
      if (record.path !== largest.path) continue;
      const doc = safeShard(record.text);
      for (const entry of doc?.entries ?? []) {
        if (entry.promoted !== null) referenced.add(entry.promoted.rule_id);
      }
    }
    for (const rule of rules) {
      if (!referenced.has(rule.id)) continue;
      const rendered = renderRule(rule);
      bytes += byteCount(rendered.join("\n")) + 60;
      lines += rendered.length + 1;
    }
  }
  return {
    bytes,
    lines,
    budget_bytes: settings.budget.session_max_bytes,
    budget_lines: settings.budget.session_max_lines,
    largest_shard: largest?.path ?? null,
  };
}

function safeShard(text: string): ShardDoc | null {
  try {
    const report: Report = () => undefined;
    return parseShard(parseYamlText(text), "", report);
  } catch {
    return null;
  }
}

function parseAudit(
  text: string,
  path: string,
  report: Report,
): Array<{ action: string; target: string; at: string; actor: string }> {
  const events: Array<{ action: string; target: string; at: string; actor: string }> = [];
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  lines.forEach((line, index) => {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      report("schema.invalid", `${path}:${index + 1} is not JSON`, { path });
      return;
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      report("schema.invalid", `${path}:${index + 1} must be a JSON object`, { path });
      return;
    }
    const value = raw as Record<string, unknown>;
    if (typeof value.action !== "string" || typeof value.target !== "string") {
      report("schema.invalid", `${path}:${index + 1} needs action and target`, { path });
      return;
    }
    events.push({
      action: value.action,
      target: value.target,
      at: typeof value.at === "string" ? value.at : "",
      actor: typeof value.actor === "string" ? value.actor : "",
    });
  });
  return events;
}

function dedupe(violations: Violation[]): Violation[] {
  const seen = new Set<string>();
  const out: Violation[] = [];
  for (const item of violations) {
    const key = `${item.code}|${item.entry_id ?? ""}|${item.path}|${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function compareViolations(a: Violation, b: Violation): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  const left = a.entry_id ?? "";
  const right = b.entry_id ?? "";
  if (left !== right) return left < right ? -1 : 1;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
}
