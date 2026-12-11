import type {
  AgentRegistration,
  AgentsDoc,
  Entry,
  Evidence,
  EvidenceType,
  FailureContract,
  Guard,
  GuardStatus,
  GuardType,
  GuardWaiver,
  GuardsDoc,
  IndexDoc,
  ManualCheck,
  OwnerEntry,
  Promoted,
  Quarantine,
  RedProof,
  Retired,
  ReviewBasis,
  Rule,
  RulePromotion,
  RulesDoc,
  ShardDoc,
  ShardIndexEntry,
  WatermarkEntry,
  WatermarksDoc,
} from "./model";
import { EVIDENCE_TYPES, GUARD_TYPES, RETIRE_REASONS, SEVERITIES, WATERMARK_SOURCES } from "./model";
import { yamlFlowMap, yamlScalar, yamlStringList } from "./yaml";

export type Report = (
  code: string,
  message: string,
  options: {
    path: string;
    line?: number | null;
    entryId?: string | null;
    where?: string;
    why?: string;
    what?: string;
    how?: string;
    severity?: "error" | "warning";
  },
) => void;

const ENTRY_KEYS = [
  "id",
  "statement",
  "why",
  "kind",
  "class_key",
  "severity",
  "evidence",
  "dates",
  "since",
  "last_verified",
  "last_evidence_at",
  "state",
  "owner",
  "shard",
  "cross_refs",
  "created_by",
  "author_agent",
  "source",
  "attested_at_commit",
  "promoted",
  "retired",
  "supersedes",
  "legacy",
  "version",
  "created_at",
  "updated_at",
];

const FORBIDDEN_KEYS = ["assignee", "due_date", "priority", "comments", "tags", "labels", "state_reason"];

const EVIDENCE_KEYS = ["type", "repo", "sha", "number", "tag", "run_id", "url", "path", "line", "command", "exit_code", "observed_at", "note"];
const PROMOTED_KEYS = ["rule_id", "at", "by", "review_basis", "reviewed_by", "verified_by", "pr"];
const RETIRED_KEYS = ["reason", "at", "by", "reviewed_by", "replaced_by", "pr", "note"];
const RULE_KEYS = [
  "id",
  "statement",
  "scope",
  "owner",
  "entry_ids",
  "status",
  "mechanizable",
  "guard_ids",
  "guard_waiver",
  "manual_check",
  "promotion",
  "sunset_at",
  "version",
  "created_at",
  "updated_at",
];
const GUARD_KEYS = [
  "id",
  "rule_ids",
  "type",
  "path",
  "command",
  "status",
  "failure_contract",
  "red_proof",
  "owner",
  "timeout_seconds",
  "slow",
  "quarantine",
  "version",
  "created_at",
  "updated_at",
];

function checkSchemaVersion(value: Record<string, unknown>, path: string, report: Report): void {
  if (value.schema_version !== 1) {
    report("schema.version_unsupported", `${path} schema_version must be 1 (got ${String(value.schema_version)})`, { path });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, path: string, report: Report, entryId: string | null): Record<string, unknown> | null {
  if (!isRecord(value)) {
    report("schema.invalid", `${path} must be an object`, { path, entryId });
    return null;
  }
  return value;
}

function checkKeys(
  value: Record<string, unknown>,
  allowed: string[],
  path: string,
  report: Report,
  entryId: string | null,
): void {
  for (const key of Object.keys(value)) {
    if (forbidden(key, path, report, entryId)) continue;
    if (!allowed.includes(key)) {
      report("schema.invalid", `${path}.${key} is not a defined field`, { path, entryId, what: `Remove ${key} or spell it as documented in docs/data-model.md §4.` });
    }
  }
}

function forbidden(key: string, path: string, report: Report, entryId: string | null): boolean {
  if (!FORBIDDEN_KEYS.includes(key)) return false;
  report("forbidden.field", `${path}.${key} turns the ledger into a work queue`, {
    path,
    entryId,
    what: `Delete ${key}; the ledger records evidence, not assignments or priorities.`,
  });
  return true;
}

function text(
  value: Record<string, unknown>,
  key: string,
  path: string,
  report: Report,
  entryId: string | null,
  required = true,
): string {
  const raw = value[key];
  if (raw === undefined || raw === null) {
    if (required) report("schema.invalid", `${path}.${key} is required`, { path, entryId });
    return "";
  }
  if (typeof raw !== "string") {
    report("schema.invalid", `${path}.${key} must be a string`, { path, entryId });
    return "";
  }
  return raw;
}

function optionalText(
  value: Record<string, unknown>,
  key: string,
  path: string,
  report: Report,
  entryId: string | null,
): string | null {
  const raw = value[key];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    report("schema.invalid", `${path}.${key} must be a string or null`, { path, entryId });
    return null;
  }
  return raw;
}

function integer(
  value: Record<string, unknown>,
  key: string,
  path: string,
  report: Report,
  entryId: string | null,
): number {
  const raw = value[key];
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    report("schema.invalid", `${path}.${key} must be an integer`, { path, entryId });
    return 1;
  }
  return raw;
}

function boolean(
  value: Record<string, unknown>,
  key: string,
  path: string,
  report: Report,
  entryId: string | null,
  fallback: boolean,
): boolean {
  const raw = value[key];
  if (raw === undefined) return fallback;
  if (typeof raw !== "boolean") {
    report("schema.invalid", `${path}.${key} must be true or false`, { path, entryId });
    return fallback;
  }
  return raw;
}

function stringList(
  value: Record<string, unknown>,
  key: string,
  path: string,
  report: Report,
  entryId: string | null,
): string[] {
  const raw = value[key];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    report("schema.invalid", `${path}.${key} must be an array of strings`, { path, entryId });
    return [];
  }
  return raw as string[];
}

function enumValue<T extends string>(
  value: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
  report: Report,
  entryId: string | null,
  fallback: T,
): T {
  const raw = value[key];
  if (typeof raw === "string" && (allowed as readonly string[]).includes(raw)) return raw as T;
  report("schema.invalid", `${path}.${key} must be one of ${allowed.join(", ")}`, { path, entryId });
  return fallback;
}

export function parseIndex(raw: unknown, path: string, report: Report): IndexDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "repo", "updated_at", "shards", "owners"], path, report, null);
  const shards: ShardIndexEntry[] = [];
  if (Array.isArray(value.shards)) {
    value.shards.forEach((item, index) => {
      const shard = record(item, `${path}.shards[${index}]`, report, null);
      if (shard === null) return;
      checkKeys(shard, ["name", "path", "owner"], `${path}.shards[${index}]`, report, null);
      shards.push({
        name: text(shard, "name", `${path}.shards[${index}]`, report, null),
        path: text(shard, "path", `${path}.shards[${index}]`, report, null),
        owner: text(shard, "owner", `${path}.shards[${index}]`, report, null),
      });
    });
  } else {
    report("schema.invalid", `${path}.shards must be an array`, { path });
  }
  const owners: OwnerEntry[] = [];
  if (Array.isArray(value.owners)) {
    value.owners.forEach((item, index) => {
      const owner = record(item, `${path}.owners[${index}]`, report, null);
      if (owner === null) return;
      checkKeys(owner, ["role", "handle", "backup"], `${path}.owners[${index}]`, report, null);
      owners.push({
        role: text(owner, "role", `${path}.owners[${index}]`, report, null),
        handle: text(owner, "handle", `${path}.owners[${index}]`, report, null),
        backup: optionalText(owner, "backup", `${path}.owners[${index}]`, report, null),
      });
    });
  } else {
    report("schema.invalid", `${path}.owners must be an array`, { path });
  }
  return {
    schema_version: 1,
    repo: text(value, "repo", path, report, null),
    updated_at: text(value, "updated_at", path, report, null),
    shards,
    owners,
  };
}

function parseReviewBasis(value: Record<string, unknown>, path: string, report: Report, entryId: string | null, warnLegacy: boolean): ReviewBasis {
  const raw = value.review_basis;
  if (raw === "second-party" || raw === "agent" || raw === "self") return raw;
  if (raw === undefined || raw === null) {
    if (warnLegacy) {
      report("promotion.review_basis_legacy", `${entryId ?? path}: no review_basis; treating this legacy promotion as self`, {
        path,
        entryId,
        severity: "warning",
      });
    }
  } else {
    report("promotion.review_basis_invalid", `${entryId ?? path}: review_basis must be second-party, agent, or self`, {
      path,
      entryId,
    });
  }
  return "self";
}

function parsePromoted(raw: unknown, path: string, report: Report, entryId: string | null): Promoted | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, entryId);
  if (value === null) return null;
  checkKeys(value, PROMOTED_KEYS, path, report, entryId);
  const legacy = value.review_basis === undefined || value.review_basis === null;
  const promoted: Promoted = {
    rule_id: text(value, "rule_id", path, report, entryId),
    at: text(value, "at", path, report, entryId),
    by: text(value, "by", path, report, entryId),
    review_basis: parseReviewBasis(value, path, report, entryId, true),
    review_basis_legacy: legacy || undefined,
    reviewed_by: legacy ? null : optionalText(value, "reviewed_by", path, report, entryId),
    verified_by: legacy ? null : optionalText(value, "verified_by", path, report, entryId),
    pr: optionalText(value, "pr", path, report, entryId),
  };
  if (promoted.rule_id === "" || promoted.at === "" || promoted.by === "") {
    report("promotion.incomplete", `${entryId ?? path}: promoted is missing rule_id, at, or by`, {
      path,
      entryId,
    });
  }
  return promoted;
}

function parseRetired(raw: unknown, path: string, report: Report, entryId: string | null): Retired | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, entryId);
  if (value === null) return null;
  checkKeys(value, RETIRED_KEYS, path, report, entryId);
  const retired: Retired = {
    reason: enumValue(value, "reason", RETIRE_REASONS, path, report, entryId, "sunset"),
    at: text(value, "at", path, report, entryId),
    by: text(value, "by", path, report, entryId),
    reviewed_by: optionalText(value, "reviewed_by", path, report, entryId),
    replaced_by: optionalText(value, "replaced_by", path, report, entryId),
    pr: optionalText(value, "pr", path, report, entryId),
    note: optionalText(value, "note", path, report, entryId),
  };
  if (retired.at === "" || retired.by === "") {
    report("retire.incomplete", `${entryId ?? path}: retired is missing at or by`, { path, entryId });
  }
  return retired;
}

function parseEvidence(raw: unknown, path: string, report: Report, entryId: string | null): Evidence | null {
  const value = record(raw, path, report, entryId);
  if (value === null) return null;
  checkKeys(value, EVIDENCE_KEYS, path, report, entryId);
  const type = enumValue(value, "type", EVIDENCE_TYPES, path, report, entryId, "commit");
  const number = value.number;
  const evidence: Evidence = {
    type: type as EvidenceType,
    repo: text(value, "repo", path, report, entryId),
    sha: optionalText(value, "sha", path, report, entryId),
    number: typeof number === "number" ? number : null,
    tag: optionalText(value, "tag", path, report, entryId),
    run_id: value.run_id === undefined || value.run_id === null ? null : String(value.run_id),
    url: optionalText(value, "url", path, report, entryId),
    path: optionalText(value, "path", path, report, entryId),
    line: typeof value.line === "number" ? value.line : null,
    command: optionalText(value, "command", path, report, entryId),
    exit_code: typeof value.exit_code === "number" ? value.exit_code : null,
    observed_at: text(value, "observed_at", path, report, entryId),
    note: optionalText(value, "note", path, report, entryId),
  };
  return evidence;
}

export function parseEntry(
  raw: unknown,
  path: string,
  report: Report,
  entryIdHint: string | null = null,
  lenient = false,
): Entry | null {
  const value = record(raw, path, report, entryIdHint);
  if (value === null) return null;
  checkKeys(value, ENTRY_KEYS, path, report, entryIdHint);
  const id = text(value, "id", path, report, entryIdHint, !lenient);
  const evidence: Evidence[] = [];
  if (Array.isArray(value.evidence)) {
    value.evidence.forEach((item, index) => {
      const parsed = parseEvidence(item, `${path}.evidence[${index}]`, report, id || entryIdHint);
      if (parsed !== null) evidence.push(parsed);
    });
  } else {
    report("evidence.empty", `${id || path}: evidence must be a non-empty array`, { path, entryId: id || entryIdHint });
  }
  const legacy = value.legacy === undefined || value.legacy === null ? null : record(value.legacy, `${path}.legacy`, report, id);
  if (legacy !== null) {
    checkKeys(legacy, ["source", "sha", "line"], `${path}.legacy`, report, id);
  }
  return {
    id,
    statement: text(value, "statement", path, report, id || entryIdHint),
    why: text(value, "why", path, report, id || entryIdHint),
    kind: enumValue(value, "kind", ["seen", "open_since"] as const, path, report, id || entryIdHint, "seen"),
    class_key: text(value, "class_key", path, report, id || entryIdHint),
    severity: enumValue(value, "severity", SEVERITIES, path, report, id || entryIdHint, "S3"),
    evidence,
    dates: stringList(value, "dates", path, report, id || entryIdHint),
    since: optionalText(value, "since", path, report, id || entryIdHint),
    last_verified: optionalText(value, "last_verified", path, report, id || entryIdHint),
    last_evidence_at: text(value, "last_evidence_at", path, report, id || entryIdHint, !lenient),
    state: value.state === undefined && lenient
      ? "candidate"
      : enumValue(value, "state", ["candidate", "promoted", "retired"] as const, path, report, id || entryIdHint, "candidate"),
    owner: text(value, "owner", path, report, id || entryIdHint, !lenient),
    shard: text(value, "shard", path, report, id || entryIdHint, !lenient),
    cross_refs: stringList(value, "cross_refs", path, report, id || entryIdHint),
    created_by: text(value, "created_by", path, report, id || entryIdHint, !lenient),
    author_agent: optionalText(value, "author_agent", path, report, id || entryIdHint),
    source: optionalText(value, "source", path, report, id || entryIdHint),
    attested_at_commit: optionalText(value, "attested_at_commit", path, report, id || entryIdHint),
    promoted: parsePromoted(value.promoted, `${path}.promoted`, report, id || entryIdHint),
    retired: parseRetired(value.retired, `${path}.retired`, report, id || entryIdHint),
    supersedes: stringList(value, "supersedes", path, report, id || entryIdHint),
    legacy,
    version: value.version === undefined && lenient ? 1 : integer(value, "version", path, report, id || entryIdHint),
    created_at: text(value, "created_at", path, report, id || entryIdHint, !lenient),
    updated_at: text(value, "updated_at", path, report, id || entryIdHint, !lenient),
  };
}

export function parseShard(raw: unknown, path: string, report: Report, allowRetired = false): ShardDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "shard", "updated_at", "entries"], path, report, null);
  const shard = text(value, "shard", path, report, null);
  const entries: Entry[] = [];
  if (Array.isArray(value.entries)) {
    value.entries.forEach((item, index) => {
      const entry = parseEntry(item, `${path}.entries[${index}]`, report);
      if (entry === null) return;
      if (!allowRetired && entry.state === "retired") {
        report("shard.retired_entry", `${entry.id}: retired entries belong in archive/, not ${path}`, {
          path,
          entryId: entry.id,
          what: `Move ${entry.id} to archive/${entry.id}.yaml; the shard only holds candidate and promoted entries.`,
        });
      }
      entries.push(entry);
    });
  } else {
    report("schema.invalid", `${path}.entries must be an array`, { path });
  }
  return {
    schema_version: 1,
    shard,
    updated_at: text(value, "updated_at", path, report, null),
    entries,
  };
}

export interface ArchiveDoc {
  schema_version: 1;
  archived_at: string;
  shard: string;
  entry: Entry | null;
}

export function parseArchive(raw: unknown, path: string, report: Report): ArchiveDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "archived_at", "shard", "entry"], path, report, null);
  const entry = parseEntry(value.entry, `${path}.entry`, report);
  if (entry !== null && entry.state !== "retired") {
    report("retire.incomplete", `${entry.id}: archive entry must have state=retired`, {
      path,
      entryId: entry.id,
    });
  }
  if (entry !== null && entry.retired === null) {
    report("retire.incomplete", `${entry.id}: tombstone has no retired block (reason, at, by)`, {
      path,
      entryId: entry.id,
      what: `Record the reason, date, and author with \`ratchet ledger retire ${entry.id} --reason <reason> --by <handle>\`.`,
    });
  }
  return {
    schema_version: 1,
    archived_at: text(value, "archived_at", path, report, null),
    shard: text(value, "shard", path, report, null),
    entry,
  };
}

function parsePromotion(raw: unknown, path: string, report: Report, ruleId: string): RulePromotion {
  const value = raw === undefined || raw === null ? {} : record(raw, path, report, null) ?? {};
  checkKeys(value, ["at", "by", "review_basis", "reviewed_by", "verified_by", "pr"], path, report, null);
  const legacy = value.review_basis === undefined || value.review_basis === null;
  const promotion: RulePromotion = {
    at: text(value, "at", path, report, ruleId),
    by: text(value, "by", path, report, ruleId),
    review_basis: parseReviewBasis(value, path, report, ruleId, false),
    review_basis_legacy: legacy || undefined,
    reviewed_by: legacy ? null : optionalText(value, "reviewed_by", path, report, ruleId),
    verified_by: legacy ? null : optionalText(value, "verified_by", path, report, ruleId),
    pr: optionalText(value, "pr", path, report, ruleId),
  };
  if (promotion.at === "" || promotion.by === "") {
    report("promotion.incomplete", `${ruleId}: promotion needs at and by`, { path, entryId: ruleId });
  }
  return promotion;
}

function parseWaiver(raw: unknown, path: string, report: Report, ruleId: string): GuardWaiver | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, ruleId);
  if (value === null) return null;
  checkKeys(value, ["reason", "expires_at", "approved_by"], path, report, ruleId);
  return {
    reason: text(value, "reason", path, report, ruleId),
    expires_at: text(value, "expires_at", path, report, ruleId),
    approved_by: text(value, "approved_by", path, report, ruleId),
  };
}

function parseManual(raw: unknown, path: string, report: Report, ruleId: string): ManualCheck | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, ruleId);
  if (value === null) return null;
  checkKeys(value, ["reason_code", "question", "where"], path, report, ruleId);
  return {
    reason_code: text(value, "reason_code", path, report, ruleId),
    question: text(value, "question", path, report, ruleId),
    where: text(value, "where", path, report, ruleId),
  };
}

export function parseRule(raw: unknown, path: string, report: Report): Rule | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkKeys(value, RULE_KEYS, path, report, null);
  const id = text(value, "id", path, report, null);
  return {
    id,
    statement: text(value, "statement", path, report, id),
    scope: stringList(value, "scope", path, report, id),
    owner: text(value, "owner", path, report, id),
    entry_ids: stringList(value, "entry_ids", path, report, id),
    status: enumValue(value, "status", ["active", "retired"] as const, path, report, id, "active"),
    mechanizable: boolean(value, "mechanizable", path, report, id, false),
    guard_ids: stringList(value, "guard_ids", path, report, id),
    guard_waiver: parseWaiver(value.guard_waiver, `${path}.guard_waiver`, report, id),
    manual_check: parseManual(value.manual_check, `${path}.manual_check`, report, id),
    promotion: parsePromotion(value.promotion, `${path}.promotion`, report, id),
    sunset_at: text(value, "sunset_at", path, report, id),
    version: integer(value, "version", path, report, id),
    created_at: text(value, "created_at", path, report, id),
    updated_at: text(value, "updated_at", path, report, id),
  };
}

export function parseRules(raw: unknown, path: string, report: Report): RulesDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "updated_at", "rules"], path, report, null);
  const rules: Rule[] = [];
  if (Array.isArray(value.rules)) {
    value.rules.forEach((item, index) => {
      const rule = parseRule(item, `${path}.rules[${index}]`, report);
      if (rule !== null) rules.push(rule);
    });
  } else {
    report("schema.invalid", `${path}.rules must be an array`, { path });
  }
  return { schema_version: 1, updated_at: text(value, "updated_at", path, report, null), rules };
}

function parseFailureContract(raw: unknown, path: string, report: Report, guardId: string): FailureContract {
  const value = raw === undefined || raw === null ? {} : record(raw, path, report, guardId) ?? {};
  checkKeys(value, ["rule", "why", "where", "what", "how"], path, report, guardId);
  return {
    rule: boolean(value, "rule", path, report, guardId, false),
    why: boolean(value, "why", path, report, guardId, false),
    where: boolean(value, "where", path, report, guardId, false),
    what: boolean(value, "what", path, report, guardId, false),
    how: boolean(value, "how", path, report, guardId, false),
  };
}

function parseRedProof(raw: unknown, path: string, report: Report, guardId: string): RedProof | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, guardId);
  if (value === null) return null;
  checkKeys(value, ["base_sha", "at", "log_url"], path, report, guardId);
  return {
    base_sha: text(value, "base_sha", path, report, guardId),
    at: text(value, "at", path, report, guardId),
    log_url: text(value, "log_url", path, report, guardId),
  };
}

function parseQuarantine(raw: unknown, path: string, report: Report, guardId: string): Quarantine | null {
  if (raw === undefined || raw === null) return null;
  const value = record(raw, path, report, guardId);
  if (value === null) return null;
  checkKeys(value, ["reason", "at", "review_at"], path, report, guardId);
  return {
    reason: text(value, "reason", path, report, guardId),
    at: text(value, "at", path, report, guardId),
    review_at: text(value, "review_at", path, report, guardId),
  };
}

export function parseGuard(raw: unknown, path: string, report: Report): Guard | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkKeys(value, GUARD_KEYS, path, report, null);
  const id = text(value, "id", path, report, null);
  return {
    id,
    rule_ids: stringList(value, "rule_ids", path, report, id),
    type: enumValue(value, "type", GUARD_TYPES, path, report, id, "unit") as GuardType,
    path: text(value, "path", path, report, id),
    command: text(value, "command", path, report, id),
    status: enumValue(value, "status", ["active", "quarantined", "retired"] as const, path, report, id, "active") as GuardStatus,
    failure_contract: parseFailureContract(value.failure_contract, `${path}.failure_contract`, report, id),
    red_proof: parseRedProof(value.red_proof, `${path}.red_proof`, report, id),
    owner: text(value, "owner", path, report, id),
    timeout_seconds: integer(value, "timeout_seconds", path, report, id),
    slow: boolean(value, "slow", path, report, id, false),
    quarantine: parseQuarantine(value.quarantine, `${path}.quarantine`, report, id),
    version: integer(value, "version", path, report, id),
    created_at: text(value, "created_at", path, report, id),
    updated_at: text(value, "updated_at", path, report, id),
  };
}

export function parseGuards(raw: unknown, path: string, report: Report): GuardsDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "updated_at", "guards"], path, report, null);
  const guards: Guard[] = [];
  if (Array.isArray(value.guards)) {
    value.guards.forEach((item, index) => {
      const guard = parseGuard(item, `${path}.guards[${index}]`, report);
      if (guard !== null) guards.push(guard);
    });
  } else {
    report("schema.invalid", `${path}.guards must be an array`, { path });
  }
  return { schema_version: 1, updated_at: text(value, "updated_at", path, report, null), guards };
}

export function parseAgents(raw: unknown, path: string, report: Report): AgentsDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkKeys(value, ["agents"], path, report, null);
  if (!Array.isArray(value.agents)) {
    report("agent.invalid", `${path}: agents must be an array`, { path });
    return { agents: [] };
  }
  const agents: AgentRegistration[] = [];
  const seen = new Set<string>();
  const handleOwners = new Map<string, string>();
  value.agents.forEach((rawAgent, index) => {
    const item = record(rawAgent, `${path}.agents[${index}]`, report, null);
    if (item === null) return;
    checkKeys(item, ["key", "kind", "owner", "github_handles", "scopes", "added_at"], `${path}.agents[${index}]`, report, null);
    const key = text(item, "key", `${path}.agents[${index}]`, report, null);
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(key)) {
      report("agent.invalid", `${key || `agents[${index}]`}: key must be a lowercase handle`, { path, entryId: key || null });
    }
    if (seen.has(key)) report("agent.duplicate", `duplicate agent key: ${key}`, { path, entryId: key });
    seen.add(key);
    const kind = enumValue(item, "kind", ["agent"] as const, `${path}.agents[${index}]`, report, null, "agent");
    const owner = text(item, "owner", `${path}.agents[${index}]`, report, null);
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) {
      report("agent.invalid", `${key || `agents[${index}]`}: owner must be a GitHub handle`, { path, entryId: key || null });
    }
    const handles = stringList(item, "github_handles", `${path}.agents[${index}]`, report, null);
    if (handles.length === 0) report("agent.invalid", `${key || `agents[${index}]`}: github_handles must not be empty`, { path, entryId: key || null });
    const seenHandles = new Set<string>();
    for (const handle of handles) {
      const normalized = handle.toLowerCase();
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/.test(handle)) {
        report("agent.invalid", `${key || `agents[${index}]`}: ${handle} is not a GitHub login`, { path, entryId: key || null });
        continue;
      }
      if (seenHandles.has(normalized)) {
        report("agent.handle_duplicate", `${key || `agents[${index}]`}: ${handle} is listed twice`, { path, entryId: key || null });
        continue;
      }
      seenHandles.add(normalized);
      const ownerAgent = handleOwners.get(normalized);
      if (ownerAgent !== undefined) {
        report("agent.handle_duplicate", `${handle} is claimed by both ${ownerAgent} and ${key || `agents[${index}]`}`, { path, entryId: key || null });
        continue;
      }
      handleOwners.set(normalized, key || `agents[${index}]`);
    }
    const scopes = stringList(item, "scopes", `${path}.agents[${index}]`, report, null);
    if (scopes.length === 0) report("agent.invalid", `${key || `agents[${index}]`}: scopes must not be empty`, { path, entryId: key || null });
    const addedAt = text(item, "added_at", `${path}.agents[${index}]`, report, null);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(addedAt)) report("agent.invalid", `${key || `agents[${index}]`}: added_at must be a timestamp`, { path, entryId: key || null });
    agents.push({ key, kind, owner, github_handles: handles, scopes, added_at: addedAt });
  });
  return { agents };
}

export function parseWatermarks(raw: unknown, path: string, report: Report): WatermarksDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "repo", "updated_at", "last_tick_id", "reviewed_through", "history_rewritten"], path, report, null);
  const reviewed: Record<string, WatermarkEntry> = {};
  if (isRecord(value.reviewed_through)) {
    for (const [source, item] of Object.entries(value.reviewed_through)) {
      if (!(WATERMARK_SOURCES as readonly string[]).includes(source)) {
        report("watermark.invalid", `${path}.reviewed_through.${source} is not a known source`, { path });
        continue;
      }
      const entry = record(item, `${path}.reviewed_through.${source}`, report, null);
      if (entry === null) continue;
      checkKeys(entry, ["at", "id", "overlap_hours", "lag_minutes", "untrusted", "tag"], `${path}.reviewed_through.${source}`, report, null);
      reviewed[source] = {
        at: text(entry, "at", `${path}.reviewed_through.${source}`, report, null),
        id: entry.id === undefined || entry.id === null ? "" : String(entry.id),
        overlap_hours: integer(entry, "overlap_hours", `${path}.reviewed_through.${source}`, report, null),
        lag_minutes: integer(entry, "lag_minutes", `${path}.reviewed_through.${source}`, report, null),
        untrusted: boolean(entry, "untrusted", `${path}.reviewed_through.${source}`, report, null, false),
        tag: optionalText(entry, "tag", `${path}.reviewed_through.${source}`, report, null),
      };
    }
  } else {
    report("watermark.invalid", `${path}.reviewed_through must be an object`, { path });
  }
  const history: Array<Record<string, unknown>> = [];
  if (Array.isArray(value.history_rewritten)) {
    for (const item of value.history_rewritten) {
      if (isRecord(item)) history.push(item);
      else report("watermark.invalid", `${path}.history_rewritten[] must be an object`, { path });
    }
  } else {
    report("watermark.invalid", `${path}.history_rewritten must be an array`, { path });
  }
  return {
    schema_version: 1,
    repo: text(value, "repo", path, report, null),
    updated_at: text(value, "updated_at", path, report, null),
    last_tick_id: optionalText(value, "last_tick_id", path, report, null),
    reviewed_through: reviewed,
    history_rewritten: history,
  };
}

export interface BreakGlassRecord {
  id: string;
  scope: string;
  target: string;
  reason: string;
  requested_by: string;
  approved_by: string;
  created_at: string;
  expires_at: string;
  status: string;
  pr: string | null;
  close: Record<string, unknown> | null;
}

export interface BreakGlassDoc {
  schema_version: 1;
  updated_at: string;
  records: BreakGlassRecord[];
}

export function parseBreakGlass(raw: unknown, path: string, report: Report): BreakGlassDoc | null {
  const value = record(raw, path, report, null);
  if (value === null) return null;
  checkSchemaVersion(value, path, report);
  checkKeys(value, ["schema_version", "updated_at", "records"], path, report, null);
  const records: BreakGlassRecord[] = [];
  if (Array.isArray(value.records)) {
    value.records.forEach((item, index) => {
      const recordPath = `${path}.records[${index}]`;
      const entry = record(item, recordPath, report, null);
      if (entry === null) return;
      checkKeys(
        entry,
        ["id", "scope", "target", "reason", "requested_by", "approved_by", "created_at", "expires_at", "status", "pr", "evidence", "close"],
        recordPath,
        report,
        null,
      );
      const id = text(entry, "id", recordPath, report, null);
      const close = entry.close === undefined || entry.close === null ? null : record(entry.close, `${recordPath}.close`, report, null);
      records.push({
        id,
        scope: text(entry, "scope", recordPath, report, id),
        target: text(entry, "target", recordPath, report, id),
        reason: text(entry, "reason", recordPath, report, id),
        requested_by: text(entry, "requested_by", recordPath, report, id),
        approved_by: text(entry, "approved_by", recordPath, report, id),
        created_at: text(entry, "created_at", recordPath, report, id),
        expires_at: text(entry, "expires_at", recordPath, report, id),
        status: text(entry, "status", recordPath, report, id),
        pr: optionalText(entry, "pr", recordPath, report, id),
        close,
      });
    });
  } else {
    report("schema.invalid", `${path}.records must be an array`, { path });
  }
  return { schema_version: 1, updated_at: text(value, "updated_at", path, report, null), records };
}

export function serializeEntry(entry: Entry, indent = "  "): string[] {
  const lines: string[] = [];
  lines.push(`${indent}- id: ${yamlScalar(entry.id)}`);
  const field = (key: string, value: string): void => {
    lines.push(value === "" ? `${indent}  ${key}:` : `${indent}  ${key}: ${value}`);
  };
  field("statement", yamlScalar(entry.statement));
  field("why", yamlScalar(entry.why));
  field("kind", entry.kind);
  field("class_key", yamlScalar(entry.class_key));
  field("severity", entry.severity);
  if (entry.evidence.length === 0) {
    field("evidence", "[]");
  } else {
    field("evidence", "");
    for (const evidence of entry.evidence) {
      const entries: Array<[string, string | number | boolean | null]> = [["type", evidence.type], ["repo", evidence.repo]];
      if (evidence.sha !== null && evidence.sha !== undefined) entries.push(["sha", evidence.sha]);
      if (evidence.number !== null && evidence.number !== undefined) entries.push(["number", evidence.number]);
      if (evidence.tag !== null && evidence.tag !== undefined) entries.push(["tag", evidence.tag]);
      if (evidence.run_id !== null && evidence.run_id !== undefined) entries.push(["run_id", evidence.run_id]);
      if (evidence.url !== null && evidence.url !== undefined) entries.push(["url", evidence.url]);
      if (evidence.path !== null && evidence.path !== undefined) entries.push(["path", evidence.path]);
      if (evidence.line !== null && evidence.line !== undefined) entries.push(["line", evidence.line]);
      if (evidence.command !== null && evidence.command !== undefined) entries.push(["command", evidence.command]);
      if (evidence.exit_code !== null && evidence.exit_code !== undefined) entries.push(["exit_code", evidence.exit_code]);
      entries.push(["observed_at", evidence.observed_at]);
      if (evidence.note !== null && evidence.note !== undefined) entries.push(["note", evidence.note]);
      lines.push(`${indent}    - ${yamlFlowMap(entries)}`);
    }
  }
  field("dates", yamlStringList(entry.dates));
  // Omit optional fields that are empty: 7 null/empty lines per entry is 5% of a
  // shard's budget, and the budget is a hard limit on how many entries fit.
  if (entry.since !== null) field("since", yamlScalar(entry.since));
  if (entry.last_verified !== null) field("last_verified", yamlScalar(entry.last_verified));
  field("last_evidence_at", yamlScalar(entry.last_evidence_at));
  field("state", entry.state);
  field("owner", yamlScalar(entry.owner));
  field("shard", yamlScalar(entry.shard));
  if (entry.cross_refs.length > 0) field("cross_refs", yamlStringList(entry.cross_refs));
  field("created_by", yamlScalar(entry.created_by));
  if (entry.author_agent !== null) field("author_agent", yamlScalar(entry.author_agent));
  if (entry.source !== null) field("source", yamlScalar(entry.source));
  if (entry.attested_at_commit !== null) field("attested_at_commit", yamlScalar(entry.attested_at_commit));
  if (entry.promoted === null) {
    // nothing to write; parseEntry treats a missing key as null
  } else {
    field("promoted", "");
    lines.push(`${indent}    rule_id: ${yamlScalar(entry.promoted.rule_id)}`);
    lines.push(`${indent}    at: ${yamlScalar(entry.promoted.at)}`);
    lines.push(`${indent}    by: ${yamlScalar(entry.promoted.by)}`);
    lines.push(`${indent}    review_basis: ${entry.promoted.review_basis}`);
    lines.push(`${indent}    reviewed_by: ${yamlScalar(entry.promoted.reviewed_by)}`);
    lines.push(`${indent}    verified_by: ${yamlScalar(entry.promoted.verified_by)}`);
    lines.push(`${indent}    pr: ${yamlScalar(entry.promoted.pr)}`);
  }
  if (entry.retired === null) {
    // omit
  } else {
    field("retired", "");
    lines.push(`${indent}    reason: ${entry.retired.reason}`);
    lines.push(`${indent}    at: ${yamlScalar(entry.retired.at)}`);
    lines.push(`${indent}    by: ${yamlScalar(entry.retired.by)}`);
  lines.push(`${indent}    reviewed_by: ${yamlScalar(entry.retired.reviewed_by)}`);
  lines.push(`${indent}    replaced_by: ${yamlScalar(entry.retired.replaced_by)}`);
    lines.push(`${indent}    pr: ${yamlScalar(entry.retired.pr)}`);
    lines.push(`${indent}    note: ${yamlScalar(entry.retired.note)}`);
  }
  if (entry.supersedes.length > 0) field("supersedes", yamlStringList(entry.supersedes));
  if (entry.legacy === null) {
    // omit
  } else {
    const entries: Array<[string, string | number | boolean | null]> = [];
    for (const key of ["source", "sha", "line"]) {
      const value = entry.legacy[key];
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
        entries.push([key, value]);
      }
    }
    field("legacy", yamlFlowMap(entries));
  }
  field("version", String(entry.version));
  field("created_at", yamlScalar(entry.created_at));
  field("updated_at", yamlScalar(entry.updated_at));
  return lines;
}

export function serializeShard(doc: ShardDoc): string {
  const lines = [
    "schema_version: 1",
    `shard: ${yamlScalar(doc.shard)}`,
    `updated_at: ${yamlScalar(doc.updated_at)}`,
    "entries: []",
  ];
  if (doc.entries.length === 0) return `${lines.join("\n")}\n`;
  lines[3] = "entries:";
  doc.entries.forEach((entry, index) => {
    if (index > 0) lines.push("");
    lines.push(...serializeEntry(entry));
  });
  return `${lines.join("\n")}\n`;
}

export function serializeArchive(entry: Entry, archivedAt: string): string {
  const body = serializeEntry(entry, "");
  body[0] = `  ${(body[0] ?? "").replace(/^- /, "")}`;
  const lines = [
    "schema_version: 1",
    `archived_at: ${yamlScalar(archivedAt)}`,
    `shard: ${yamlScalar(entry.shard)}`,
    "entry:",
    ...body,
  ];
  return `${lines.join("\n")}\n`;
}

function ruleLines(rule: Rule, indent: string): string[] {
  const lines: string[] = [];
  const field = (key: string, value: string): void => {
    lines.push(value === "" ? `${indent}  ${key}:` : `${indent}  ${key}: ${value}`);
  };
  lines.push(`${indent}- id: ${yamlScalar(rule.id)}`);
  field("statement", yamlScalar(rule.statement));
  field("scope", yamlStringList(rule.scope));
  field("owner", yamlScalar(rule.owner));
  field("entry_ids", yamlStringList(rule.entry_ids));
  field("status", rule.status);
  field("mechanizable", rule.mechanizable ? "true" : "false");
  field("guard_ids", yamlStringList(rule.guard_ids));
  if (rule.guard_waiver === null) {
    field("guard_waiver", "null");
  } else {
    field(
      "guard_waiver",
      yamlFlowMap([
        ["reason", rule.guard_waiver.reason],
        ["expires_at", rule.guard_waiver.expires_at],
        ["approved_by", rule.guard_waiver.approved_by],
      ]),
    );
  }
  if (rule.manual_check === null) {
    field("manual_check", "null");
  } else {
    field(
      "manual_check",
      yamlFlowMap([
        ["reason_code", rule.manual_check.reason_code],
        ["question", rule.manual_check.question],
        ["where", rule.manual_check.where],
      ]),
    );
  }
  field("promotion", "");
  lines.push(`${indent}    at: ${yamlScalar(rule.promotion.at)}`);
  lines.push(`${indent}    by: ${yamlScalar(rule.promotion.by)}`);
  lines.push(`${indent}    review_basis: ${rule.promotion.review_basis}`);
  lines.push(`${indent}    reviewed_by: ${yamlScalar(rule.promotion.reviewed_by)}`);
  lines.push(`${indent}    verified_by: ${yamlScalar(rule.promotion.verified_by)}`);
  lines.push(`${indent}    pr: ${yamlScalar(rule.promotion.pr)}`);
  field("sunset_at", yamlScalar(rule.sunset_at));
  field("version", String(rule.version));
  field("created_at", yamlScalar(rule.created_at));
  field("updated_at", yamlScalar(rule.updated_at));
  return lines;
}

export function renderRule(rule: Rule): string[] {
  return [
    `R ${rule.id} [${rule.status}] ${rule.statement}`,
    `R   scope: ${rule.scope.join(", ")}`,
    `R   owner: ${rule.owner} · mechanizable: ${rule.mechanizable ? "true" : "false"}`,
    `R   promotion: ${rule.promotion.at} by ${rule.promotion.by}, basis ${rule.promotion.review_basis}${rule.promotion.reviewed_by !== null ? `, reviewed_by ${rule.promotion.reviewed_by}` : ""}${rule.promotion.verified_by !== null ? `, verified_by ${rule.promotion.verified_by}` : ""}`,
    `R   guards: ${rule.guard_ids.length > 0 ? rule.guard_ids.join(", ") : "none"}`,
    `R   sunset: ${rule.sunset_at}`,
  ];
}

export function serializeRules(doc: RulesDoc): string {
  const lines = ["schema_version: 1", `updated_at: ${yamlScalar(doc.updated_at)}`, "rules: []"];
  if (doc.rules.length === 0) return `${lines.join("\n")}\n`;
  lines[2] = "rules:";
  doc.rules.forEach((rule, index) => {
    if (index > 0) lines.push("");
    lines.push(...ruleLines(rule, "  "));
  });
  return `${lines.join("\n")}\n`;
}

function guardLines(guard: Guard, indent: string): string[] {
  const lines: string[] = [];
  const field = (key: string, value: string): void => {
    lines.push(value === "" ? `${indent}  ${key}:` : `${indent}  ${key}: ${value}`);
  };
  lines.push(`${indent}- id: ${yamlScalar(guard.id)}`);
  field("rule_ids", yamlStringList(guard.rule_ids));
  field("type", guard.type);
  field("path", yamlScalar(guard.path));
  field("command", yamlScalar(guard.command));
  field("status", guard.status);
  field(
    "failure_contract",
    yamlFlowMap([
      ["rule", guard.failure_contract.rule],
      ["why", guard.failure_contract.why],
      ["where", guard.failure_contract.where],
      ["what", guard.failure_contract.what],
      ["how", guard.failure_contract.how],
    ]),
  );
  if (guard.red_proof === null) {
    field("red_proof", "null");
  } else {
    field("red_proof", "");
    lines.push(`${indent}    base_sha: ${yamlScalar(guard.red_proof.base_sha)}`);
    lines.push(`${indent}    at: ${yamlScalar(guard.red_proof.at)}`);
    lines.push(`${indent}    log_url: ${yamlScalar(guard.red_proof.log_url)}`);
  }
  field("owner", yamlScalar(guard.owner));
  field("timeout_seconds", String(guard.timeout_seconds));
  field("slow", guard.slow ? "true" : "false");
  if (guard.quarantine === null) {
    field("quarantine", "null");
  } else {
    field(
      "quarantine",
      yamlFlowMap([
        ["reason", guard.quarantine.reason],
        ["at", guard.quarantine.at],
        ["review_at", guard.quarantine.review_at],
      ]),
    );
  }
  field("version", String(guard.version));
  field("created_at", yamlScalar(guard.created_at));
  field("updated_at", yamlScalar(guard.updated_at));
  return lines;
}

export function serializeGuards(doc: GuardsDoc): string {
  const lines = ["schema_version: 1", `updated_at: ${yamlScalar(doc.updated_at)}`, "guards: []"];
  if (doc.guards.length === 0) return `${lines.join("\n")}\n`;
  lines[2] = "guards:";
  doc.guards.forEach((guard, index) => {
    if (index > 0) lines.push("");
    lines.push(...guardLines(guard, "  "));
  });
  return `${lines.join("\n")}\n`;
}
