import type { Entry, Guard, Rule } from "./model";
import { derivedSunsetAt, entryAgeDays, type EntryRecord } from "./lint";
import { evidenceRef, instantDate, utcDate } from "./evidence";

export interface ListOptions {
  shard: string | null;
  states: Entry["state"][];
  kind: Entry["kind"] | null;
  owner: string | null;
  classKey: string | null;
  sha: string | null;
  ref: string | null;
  since: string | null;
  until: string | null;
  sort: "severity" | "age" | "last-evidence";
  limit: number | null;
}

export interface ListContext {
  sunsetDays: number;
  today: Date;
  rules: Rule[];
  guards: Guard[];
}

function matchesRef(entry: Entry, ref: string): boolean {
  return entry.evidence.some((evidence) => {
    if (evidenceRef(evidence) === ref) return true;
    const shorthand = `${evidence.repo}#${evidence.number ?? ""}`;
    if ((evidence.type === "pr" || evidence.type === "issue") && shorthand === ref) return true;
    if (evidence.type === "commit" && evidence.sha === ref) return true;
    return false;
  });
}

export function filterEntries(records: EntryRecord[], options: ListOptions): EntryRecord[] {
  return records.filter(({ entry }) => {
    if (!options.states.includes(entry.state)) return false;
    if (options.shard !== null && entry.shard !== options.shard) return false;
    if (options.kind !== null && entry.kind !== options.kind) return false;
    if (options.owner !== null && entry.owner !== options.owner) return false;
    if (options.classKey !== null && entry.class_key !== options.classKey) return false;
    if (options.sha !== null && !entry.evidence.some((evidence) => evidence.sha === options.sha)) return false;
    if (options.ref !== null && !matchesRef(entry, options.ref)) return false;
    const date = entry.state === "retired" && entry.retired !== null ? instantDate(entry.retired.at) : instantDate(entry.last_evidence_at);
    if (options.since !== null && (date === null || date < options.since)) return false;
    if (options.until !== null && (date === null || date > options.until)) return false;
    return true;
  });
}

const SEVERITY_ORDER: Record<Entry["severity"], number> = { S1: 0, S2: 1, S3: 2 };

export function sortEntries(records: EntryRecord[], sort: ListOptions["sort"], context: ListContext): EntryRecord[] {
  return [...records].sort((left, right) => {
    if (sort === "severity") {
      const bySeverity = SEVERITY_ORDER[left.entry.severity] - SEVERITY_ORDER[right.entry.severity];
      if (bySeverity !== 0) return bySeverity;
      const leftTime = Date.parse(left.entry.last_evidence_at);
      const rightTime = Date.parse(right.entry.last_evidence_at);
      if (leftTime !== rightTime) return leftTime - rightTime;
    }
    if (sort === "last-evidence") {
      const leftTime = Date.parse(left.entry.last_evidence_at);
      const rightTime = Date.parse(right.entry.last_evidence_at);
      if (leftTime !== rightTime) return rightTime - leftTime;
    }
    if (sort === "age") {
      const leftAge = entryAgeDays(left.entry, utcDate(context.today));
      const rightAge = entryAgeDays(right.entry, utcDate(context.today));
      if (leftAge !== rightAge) return rightAge - leftAge;
    }
    return left.entry.id < right.entry.id ? -1 : left.entry.id > right.entry.id ? 1 : 0;
  });
}

function ruleFor(entry: Entry, context: ListContext): Rule | null {
  const ruleId = entry.promoted?.rule_id;
  if (ruleId === undefined) return null;
  return context.rules.find((rule) => rule.id === ruleId) ?? null;
}

function guardsFor(rule: Rule | null, context: ListContext): Guard[] {
  if (rule === null) return [];
  return context.guards.filter((guard) => guard.rule_ids.includes(rule.id));
}

function countLine(entry: Entry, context: ListContext): string {
  const sunset = derivedSunsetAt(entry, context.sunsetDays);
  if (entry.kind === "open_since") {
    const age = entry.since === null ? 0 : entryAgeDays(entry, utcDate(context.today));
    return `Open since ${entry.since ?? "?"} (${age}d) · last verified ${entry.last_verified ?? "?"} · Seen 0× · sunset ${sunset}`;
  }
  const dates = entry.dates.join(", ");
  return `Seen ${entry.dates.length}× (${dates}) · last evidence ${instantDate(entry.last_evidence_at) ?? "?"} · sunset ${sunset}`;
}

function ruleLine(entry: Entry, context: ListContext): string {
  const rule = ruleFor(entry, context);
  if (rule === null) return `Rule — · guards — · version ${entry.version}`;
  const guards = guardsFor(rule, context);
  const guardText =
    guards.length > 0
      ? guards.map((guard) => `${guard.id} (${guard.status})`).join(", ")
      : rule.guard_waiver !== null
        ? `waiver until ${rule.guard_waiver.expires_at}`
        : "none";
  const basis =
    rule.promotion.review_basis === "second-party"
      ? `reviewed by ${rule.promotion.reviewed_by}`
      : rule.promotion.review_basis === "agent"
        ? "agent-verified"
        : "self-recorded";
  return `Rule ${rule.id} · ${basis} · guard${guards.length === 1 ? "" : "s"} ${guardText} · version ${entry.version}`;
}

export function renderEntryCard(entry: Entry, context: ListContext): string[] {
  return [
    `${entry.id}  [${entry.severity}] ${entry.state}  ${entry.shard}  owner=${entry.owner}`,
    `  ${countLine(entry, context)}`,
    `  ｜${entry.statement}`,
    `  ｜Why: ${entry.why}`,
    `  ｜${ruleLine(entry, context)}`,
  ];
}

export function renderEntryShort(entry: Entry): string {
  const count =
    entry.kind === "seen"
      ? `seen=${entry.dates.length}  last=${instantDate(entry.last_evidence_at) ?? "?"}`
      : `open_since=${entry.since ?? "?"}  verified=${entry.last_verified ?? "?"}`;
  return `${entry.id}  ${entry.severity}  ${entry.state}  ${count}  ${entry.shard}`;
}

export function entryJson(entry: Entry, context: ListContext): Record<string, unknown> {
  const rule = ruleFor(entry, context);
  const guards = guardsFor(rule, context);
  const sunset = derivedSunsetAt(entry, context.sunsetDays);
  const date = entry.state === "retired" && entry.retired !== null ? instantDate(entry.retired.at) : instantDate(entry.last_evidence_at);
  return {
    id: entry.id,
    kind: entry.kind,
    state: entry.state,
    statement: entry.statement,
    why: entry.why,
    severity: entry.severity,
    class_key: entry.class_key,
    shard: entry.shard,
    owner: entry.owner,
    version: entry.version,
    dates: entry.dates,
    since: entry.since,
    last_verified: entry.last_verified,
    last_evidence_at: entry.last_evidence_at,
    sunset_at: sunset,
    age_days: entryAgeDays(entry, utcDate(context.today)),
    seen: entry.kind === "seen" ? { count: entry.dates.length, dates: entry.dates } : null,
    open: entry.kind === "open_since" ? { since: entry.since, last_verified: entry.last_verified, days: entryAgeDays(entry, utcDate(context.today)) } : null,
    evidence: entry.evidence.map((evidence) => ({
      type: evidence.type,
      repo: evidence.repo,
      ref: evidenceRef(evidence),
      observed_at: evidence.observed_at,
      note: evidence.note ?? null,
      url: evidence.url ?? null,
    })),
    rule_id: rule?.id ?? null,
    guard_ids: guards.map((guard) => guard.id),
    guard_status: guards.map((guard) => ({ id: guard.id, status: guard.status })),
    promoted: entry.promoted,
    retired: entry.retired,
    created_by: entry.created_by,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    archive_date: date,
  };
}

export function parseStates(value: string | null): Entry["state"][] | null {
  if (value === null) return ["candidate", "promoted"];
  if (value === "all") return ["candidate", "promoted", "retired"];
  const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
  const allowed = new Set<Entry["state"]>(["candidate", "promoted", "retired"]);
  const states: Entry["state"][] = [];
  for (const part of parts) {
    if (!allowed.has(part as Entry["state"])) return null;
    states.push(part as Entry["state"]);
  }
  return states.length === 0 ? null : states;
}
