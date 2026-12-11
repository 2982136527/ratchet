import type { LedgerBudget } from "../config";
import type { Entry, Evidence, ShardDoc } from "../ledger/model";
import type { Violation } from "../ledger/messages";
import { evidenceKey } from "../ledger/evidence";
import { contentEntryId, evidenceIdentity } from "../ledger/ids";
import type { Finding, FindingEvidence } from "./model";
import { serializeShard } from "../ledger/docs";

export type ProposalAction = "new_candidate" | "add_evidence" | "verify_open" | "propose_promotion" | "none";

export interface Proposal {
  finding: Finding;
  action: ProposalAction;
  entry_id: string | null;
  new_evidence: FindingEvidence[];
  dates: string[];
  proposed_promotion: { scope: string[] } | null;
}

export interface ActiveEntry {
  entry: Entry;
  shard: string;
}

export interface AuditEventLine {
  id: string;
  at: string;
  actor: string;
  action: "add" | "observe" | "verify" | "promote" | "retire" | "rejustify";
  target: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string;
  pr: string | null;
  tick_id: string | null;
}

export function tickEvidenceTag(tickId: string): string {
  return `tick:${tickId}`;
}

function naturalKey(evidence: FindingEvidence): string {
  return `${evidence.type}:${evidence.repo}:${evidence.sha ?? ""}:${evidence.number ?? ""}:${evidence.tag ?? ""}:${evidence.run_id ?? ""}`;
}

export function findingToEvidence(evidence: FindingEvidence, tickId: string, note?: string): Evidence {
  const base = note ?? evidence.note ?? "";
  const parts = [base, base.includes(tickEvidenceTag(tickId)) ? "" : tickEvidenceTag(tickId)].filter((part) => part.length > 0);
  return {
    type: evidence.type,
    repo: evidence.repo,
    sha: evidence.sha ?? null,
    number: evidence.number ?? null,
    tag: evidence.tag ?? null,
    run_id: evidence.run_id ?? null,
    url: evidence.url ?? null,
    observed_at: evidence.observed_at,
    note: parts.join("; "),
  };
}

function existingKeys(entry: Entry, tickId: string): Set<string> {
  const tag = tickEvidenceTag(tickId);
  const keys = new Set<string>();
  for (const item of entry.evidence) {
    if (item.note?.includes(tag)) continue;
    keys.add(`${item.type}:${item.repo}:${item.sha ?? ""}:${item.number ?? ""}:${item.tag ?? ""}:${item.run_id ?? ""}`);
  }
  return keys;
}

function eligibleForPromotion(entry: Entry, dates: string[], minDates: number, allowS1: boolean): boolean {
  const all = new Set([...entry.dates, ...dates]);
  if (all.size >= minDates) return true;
  return allowS1 && entry.severity === "S1" && entry.evidence.length > 0;
}

export function planProposals(
  findings: Finding[],
  entries: ActiveEntry[],
  createdByThisTick: Set<string>,
  tickId: string,
  promotion: { min_distinct_dates: number; allow_s1_single_event: boolean },
): Proposal[] {
  const byClass = new Map<string, ActiveEntry>();
  for (const record of entries) {
    if (record.entry.state === "retired") continue;
    if (!byClass.has(record.entry.class_key)) byClass.set(record.entry.class_key, record);
  }

  const proposals: Proposal[] = [];
  for (const finding of findings) {
    const existing = byClass.get(finding.class_key);
    const virtualNew = existing !== undefined && createdByThisTick.has(existing.entry.id);
    if (existing === undefined || virtualNew) {
      proposals.push({
        finding,
        action: "new_candidate",
        entry_id: virtualNew ? existing.entry.id : null,
        new_evidence: finding.evidence,
        dates: finding.dates,
        proposed_promotion: null,
      });
      continue;
    }

    const keys = existingKeys(existing.entry, tickId);
    const newEvidence: FindingEvidence[] = [];
    const seen = new Set<string>();
    for (const item of finding.evidence) {
      const key = naturalKey(item);
      if (keys.has(key) || seen.has(key)) continue;
      seen.add(key);
      newEvidence.push(item);
    }

    if (
      existing.entry.state === "candidate" &&
      eligibleForPromotion(existing.entry, finding.dates, promotion.min_distinct_dates, promotion.allow_s1_single_event)
    ) {
      const scope = Array.isArray(finding.detail.same_files)
        ? (finding.detail.same_files as string[]).filter((item) => typeof item === "string" && item.length > 0)
        : [];
      proposals.push({
        finding,
        action: "propose_promotion",
        entry_id: existing.entry.id,
        new_evidence: newEvidence,
        dates: finding.dates,
        proposed_promotion: scope.length > 0 ? { scope } : null,
      });
      continue;
    }

    if (newEvidence.length > 0) {
      proposals.push({
        finding,
        action: "add_evidence",
        entry_id: existing.entry.id,
        new_evidence: newEvidence,
        dates: finding.dates,
        proposed_promotion: null,
      });
      continue;
    }

    proposals.push({
      finding,
      action: existing.entry.kind === "open_since" ? "verify_open" : "none",
      entry_id: existing.entry.id,
      new_evidence: [],
      dates: finding.dates,
      proposed_promotion: null,
    });
  }
  return proposals;
}


/**
 * Which pipeline a red check belongs to. Namespaced shards (`verification/ci`,
 * `verification/release`) are only useful if a new candidate lands in the half
 * that owns the failing check, so the check name decides, not the signal.
 */
export function pipelineOf(finding: Finding): string | null {
  const check = typeof finding.detail.check === "string" ? finding.detail.check : "";
  if (check.length === 0) return null;
  return /publish|release|verify|tag/i.test(check) ? "release" : "ci";
}

type ShardChoice = { name: string; owner: string; handle: string };

function shardChoices(finding: Finding, shards: ShardChoice[]): ShardChoice[] {
  if (shards.length === 0) return [];
  const hints: Record<Finding["signal"], string[]> = {
    S1: ["release"],
    S2: ["process"],
    S3: ["verification", "release"],
    S4: ["release"],
  };
  const pipeline = pipelineOf(finding);
  for (const hint of hints[finding.signal]) {
    const candidates = shards.filter((shard) => shard.name.toLowerCase().includes(hint));
    if (candidates.length === 0) continue;
    const primary = candidates.filter(
      (shard) => shard.name === hint || shard.name.startsWith(`${hint}/`) || shard.name.startsWith(`${hint}-`),
    );
    const pool = primary.length > 0 ? primary : candidates.slice(0, 1);
    // `verification` is split by pipeline; without a pipeline, prefer the first
    // shard so a finding never falls into the unrelated discipline shard.
    if (pipeline === null) return hint === "verification" ? pool.slice(0, 1) : pool;
    const narrowed = pool.filter((shard) => shard.name.toLowerCase().includes(pipeline));
    return narrowed.length > 0 ? narrowed : pool.slice(0, 1);
  }
  const sorted = shards.slice().sort((left, right) => left.name.localeCompare(right.name));
  return sorted[0] === undefined ? [] : [sorted[0]];
}

export function chooseShard(finding: Finding, shards: ShardChoice[]): ShardChoice | null {
  return shardChoices(finding, shards)[0] ?? null;
}

export interface ApplyResult {
  shardDocs: Map<string, ShardDoc>;
  events: AuditEventLine[];
  applied: Array<{ proposal: Proposal; entry_id: string | null }>;
}

export function applyProposals(
  proposals: Proposal[],
  shardDocs: Map<string, ShardDoc>,
  shards: Array<{ name: string; owner: string; handle: string }>,
  allIds: Set<string>,
  tickId: string,
  atIso: string,
  budget: LedgerBudget,
  startSequence = 0,
): ApplyResult {
  const docs = new Map<string, ShardDoc>();
  for (const [name, doc] of shardDocs) docs.set(name, { ...doc, entries: doc.entries.map((entry) => ({ ...entry, evidence: entry.evidence.slice(), dates: entry.dates.slice() })) });
  const events: AuditEventLine[] = [];
  const applied: ApplyResult["applied"] = [];
  const sequence = { value: startSequence };
  const epoch = Date.parse(atIso);

  const record = (
    action: AuditEventLine["action"],
    target: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    reason: string,
  ): void => {
    sequence.value += 1;
    events.push({
      id: `A-${epoch}-${String(sequence.value).padStart(2, "0")}`,
      at: atIso,
      actor: "bot:ratchet-tick",
      action,
      target,
      before,
      after,
      reason: reason.slice(0, 500),
      pr: null,
      tick_id: tickId,
    });
  };

  for (const proposal of proposals) {
    const finding = proposal.finding;
    if (proposal.action === "new_candidate") {
      if (proposal.entry_id !== null && allIds.has(proposal.entry_id)) {
        applied.push({ proposal, entry_id: proposal.entry_id });
        continue;
      }
      const choices = shardChoices(finding, shards).filter((shard) => docs.has(shard.name));
      if (choices.length === 0) {
        applied.push({ proposal, entry_id: null });
        continue;
      }
      const first = finding.evidence[0];
      const id = contentEntryId(
        (choices[0] as ShardChoice).name,
        finding.class_key,
        first === undefined ? finding.class_key : evidenceIdentity(first),
      );
      if (allIds.has(id)) {
        applied.push({ proposal, entry_id: id });
        continue;
      }
      allIds.add(id);
      const evidence = finding.evidence.slice(0, budget.evidence_max).map((item) => findingToEvidence(item, tickId));
      const lastEvidenceAt = evidence.reduce((max, item) => (Date.parse(item.observed_at) > Date.parse(max) ? item.observed_at : max), evidence[0]?.observed_at ?? atIso);
      const build = (shard: ShardChoice): Entry => ({
        id,
        statement: finding.statement.slice(0, 200),
        why: finding.why,
        kind: finding.kind,
        class_key: finding.class_key,
        severity: finding.severity,
        evidence,
        dates: finding.dates,
        since: null,
        last_verified: null,
        last_evidence_at: lastEvidenceAt,
        state: "candidate",
        owner: shard.owner,
        shard: shard.name,
        cross_refs: [],
        created_by: shard.handle,
        author_agent: null,
        source: null,
        attested_at_commit: null,
        promoted: null,
        retired: null,
        supersedes: [],
        legacy: null,
        version: 1,
        created_at: atIso,
        updated_at: atIso,
      });
      let selected: { shard: ShardChoice; entry: Entry; bytes: number } | null = null;
      for (const shard of choices) {
        const doc = docs.get(shard.name);
        if (doc === undefined) continue;
        const entry = build(shard);
        const bytes = serializeShard({ ...doc, entries: [...doc.entries, entry] }).length;
        if (selected === null || bytes < selected.bytes) selected = { shard, entry, bytes };
      }
      if (selected === null) {
        applied.push({ proposal, entry_id: null });
        continue;
      }
      const doc = docs.get(selected.shard.name);
      if (doc === undefined) {
        applied.push({ proposal, entry_id: null });
        continue;
      }
      doc.entries.push(selected.entry);
      doc.updated_at = atIso;
      record("add", id, null, { state: "candidate", class_key: finding.class_key }, `tick ${tickId} found ${finding.class_key}`);
      applied.push({ proposal, entry_id: id });
      continue;
    }

    if (proposal.entry_id === null) {
      applied.push({ proposal, entry_id: null });
      continue;
    }
    let found: { doc: ShardDoc; entry: Entry } | null = null;
    for (const doc of docs.values()) {
      const entry = doc.entries.find((item) => item.id === proposal.entry_id);
      if (entry) {
        found = { doc, entry };
        break;
      }
    }
    if (found === null) {
      applied.push({ proposal, entry_id: proposal.entry_id });
      continue;
    }
    const { doc, entry } = found;
    const before = { state: entry.state, evidence: entry.evidence.length, dates: entry.dates.length };

    if (proposal.action === "add_evidence" || proposal.action === "propose_promotion") {
      const existing = new Set(entry.evidence.map((item) => evidenceKey({ ...item, repo: item.repo })));
      const addition: Evidence[] = [];
      for (const item of proposal.new_evidence) {
        if (entry.evidence.length + addition.length >= budget.evidence_max) break;
        const candidate = findingToEvidence(item, tickId);
        const key = evidenceKey(candidate);
        if (existing.has(key)) continue;
        existing.add(key);
        addition.push(candidate);
      }
      if (addition.length > 0) {
        entry.evidence.push(...addition);
        entry.dates = [...new Set([...entry.dates, ...proposal.dates])].sort();
        const latest = addition.reduce((max, item) => (Date.parse(item.observed_at) > Date.parse(max) ? item.observed_at : max), entry.last_evidence_at);
        entry.last_evidence_at = latest;
        entry.updated_at = atIso;
        doc.updated_at = atIso;
        record("observe", entry.id, before, { evidence: entry.evidence.length, dates: entry.dates.length }, `tick ${tickId} added evidence for ${finding.class_key}`);
      }
      if (proposal.action === "propose_promotion" && proposal.proposed_promotion !== null) {
        record("rejustify", entry.id, before, { proposed_promotion: proposal.proposed_promotion.scope }, `tick ${tickId} proposes promotion; a human must run ledger promote`);
      }
      applied.push({ proposal, entry_id: entry.id });
      continue;
    }

    if (proposal.action === "verify_open" && entry.kind === "open_since") {
      entry.last_verified = atIso;
      entry.updated_at = atIso;
      doc.updated_at = atIso;
      record("verify", entry.id, before, { last_verified: atIso }, `tick ${tickId} observed the issue still open`);
    }
    applied.push({ proposal, entry_id: entry.id });
  }

  return { shardDocs: docs, events, applied };
}

export interface SkippedProposal {
  proposal: Proposal;
  entry_id: string | null;
  violations: Violation[];
}

export interface IsolatedApplyResult {
  result: ApplyResult;
  skipped: SkippedProposal[];
}

export type ProposalValidator = (result: ApplyResult) => Violation[];

/**
 * Apply proposals one at a time and drop a proposal only when the validator
 * reports an error for the ledger after that proposal. Kept proposals stay in
 * order; discarded proposals do not reserve an entry id or write audit events.
 */
export function applyProposalsIsolated(
  proposals: Proposal[],
  shardDocs: Map<string, ShardDoc>,
  shards: Array<{ name: string; owner: string; handle: string }>,
  allIds: Set<string>,
  tickId: string,
  atIso: string,
  budget: LedgerBudget,
  validate: ProposalValidator,
): IsolatedApplyResult {
  let currentDocs = shardDocs;
  let currentIds = new Set(allIds);
  const events: AuditEventLine[] = [];
  const applied: ApplyResult["applied"] = [];
  const skipped: SkippedProposal[] = [];

  for (const proposal of proposals) {
    const candidateIds = new Set(currentIds);
    const candidate = applyProposals(
      [proposal],
      currentDocs,
      shards,
      candidateIds,
      tickId,
      atIso,
      budget,
      events.length,
    );
    const candidateResult: ApplyResult = {
      shardDocs: candidate.shardDocs,
      events: [...events, ...candidate.events],
      applied: [...applied, ...candidate.applied],
    };
    const violations = validate(candidateResult).filter((item) => item.severity === "error");
    if (violations.length > 0) {
      skipped.push({
        proposal,
        entry_id: candidate.applied.find((item) => item.proposal === proposal)?.entry_id ?? null,
        violations,
      });
      continue;
    }
    currentDocs = candidate.shardDocs;
    currentIds = candidateIds;
    events.push(...candidate.events);
    applied.push(...candidate.applied);
  }

  return { result: { shardDocs: currentDocs, events, applied }, skipped };
}
