export type Severity = "S1" | "S2" | "S3";
export type EntryKind = "seen" | "open_since";
export type EntryState = "candidate" | "promoted" | "retired";
export type EvidenceType = "commit" | "pr" | "issue" | "release" | "check_run" | "file" | "command";
export type RetireReason = "sunset" | "merged" | "superseded" | "rejected" | "duplicate";
export type RuleStatus = "active" | "retired";
export type GuardStatus = "active" | "quarantined" | "retired";
export type GuardType = "unit" | "static" | "lint" | "schema" | "ci_job";

export interface Evidence {
  type: EvidenceType;
  repo: string;
  sha?: string | null;
  number?: number | null;
  tag?: string | null;
  run_id?: string | null;
  url?: string | null;
  path?: string | null;
  line?: number | null;
  command?: string | null;
  exit_code?: number | null;
  observed_at: string;
  note?: string | null;
}

export type ReviewBasis = "second-party" | "agent" | "self";

export interface Promoted {
  rule_id: string;
  at: string;
  by: string;
  review_basis: ReviewBasis;
  review_basis_legacy?: boolean;
  reviewed_by: string | null;
  verified_by: string | null;
  pr: string | null;
}

export interface Retired {
  reason: RetireReason;
  at: string;
  by: string;
  reviewed_by: string | null;
  replaced_by: string | null;
  pr: string | null;
  note: string | null;
}

export interface AgentRegistration {
  key: string;
  kind: "agent";
  owner: string;
  github_handles: string[];
  scopes: string[];
  added_at: string;
}

export interface AgentsDoc {
  agents: AgentRegistration[];
}

export interface Entry {
  id: string;
  statement: string;
  why: string;
  kind: EntryKind;
  class_key: string;
  severity: Severity;
  evidence: Evidence[];
  dates: string[];
  since: string | null;
  last_verified: string | null;
  last_evidence_at: string;
  state: EntryState;
  owner: string;
  shard: string;
  cross_refs: string[];
  created_by: string;
  author_agent: string | null;
  source: string | null;
  attested_at_commit: string | null;
  promoted: Promoted | null;
  retired: Retired | null;
  supersedes: string[];
  legacy: Record<string, unknown> | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ShardIndexEntry {
  name: string;
  path: string;
  owner: string;
}

export interface OwnerEntry {
  role: string;
  handle: string;
  backup: string | null;
}

export interface IndexDoc {
  schema_version: 1;
  repo: string;
  updated_at: string;
  shards: ShardIndexEntry[];
  owners: OwnerEntry[];
}

export interface ShardDoc {
  schema_version: 1;
  shard: string;
  updated_at: string;
  entries: Entry[];
}

export interface GuardWaiver {
  reason: string;
  expires_at: string;
  approved_by: string;
}

export interface ManualCheck {
  reason_code: string;
  question: string;
  where: string;
}

export interface RulePromotion {
  at: string;
  by: string;
  review_basis: ReviewBasis;
  review_basis_legacy?: boolean;
  reviewed_by: string | null;
  verified_by: string | null;
  pr: string | null;
}

export interface Rule {
  id: string;
  statement: string;
  scope: string[];
  owner: string;
  entry_ids: string[];
  status: RuleStatus;
  mechanizable: boolean;
  guard_ids: string[];
  guard_waiver: GuardWaiver | null;
  manual_check: ManualCheck | null;
  promotion: RulePromotion;
  sunset_at: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RulesDoc {
  schema_version: 1;
  updated_at: string;
  rules: Rule[];
}

export interface FailureContract {
  rule: boolean;
  why: boolean;
  where: boolean;
  what: boolean;
  how: boolean;
}

export interface RedProof {
  base_sha: string;
  at: string;
  log_url: string;
}

export interface Quarantine {
  reason: string;
  at: string;
  review_at: string;
}

export interface Guard {
  id: string;
  rule_ids: string[];
  type: GuardType;
  path: string;
  command: string;
  status: GuardStatus;
  failure_contract: FailureContract;
  red_proof: RedProof | null;
  owner: string;
  timeout_seconds: number;
  slow: boolean;
  quarantine: Quarantine | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface GuardsDoc {
  schema_version: 1;
  updated_at: string;
  guards: Guard[];
}

export interface WatermarkEntry {
  at: string;
  id: string;
  overlap_hours: number;
  lag_minutes: number;
  untrusted: boolean;
  tag: string | null;
}

export interface WatermarksDoc {
  schema_version: 1;
  repo: string;
  updated_at: string;
  last_tick_id: string | null;
  reviewed_through: Record<string, WatermarkEntry>;
  history_rewritten: Array<Record<string, unknown>>;
}

export const SEVERITIES: Severity[] = ["S1", "S2", "S3"];
export const EVIDENCE_TYPES: EvidenceType[] = ["commit", "pr", "issue", "release", "check_run", "file", "command"];
export const RETIRE_REASONS: RetireReason[] = ["sunset", "merged", "superseded", "rejected", "duplicate"];
export const GUARD_TYPES: GuardType[] = ["unit", "static", "lint", "schema", "ci_job"];
export const WATERMARK_SOURCES = ["commits", "prs", "issues", "releases", "checks"] as const;

export function emptyEntry(id: string, shard: string, owner: string): Entry {
  return {
    id,
    statement: "",
    why: "",
    kind: "seen",
    class_key: "",
    severity: "S3",
    evidence: [],
    dates: [],
    since: null,
    last_verified: null,
    last_evidence_at: "",
    state: "candidate",
    owner,
    shard,
    cross_refs: [],
    created_by: "",
    author_agent: null,
    source: null,
    attested_at_commit: null,
    promoted: null,
    retired: null,
    supersedes: [],
    legacy: null,
    version: 1,
    created_at: "",
    updated_at: "",
  };
}

export function emptyRulesDoc(now: string): RulesDoc {
  return { schema_version: 1, updated_at: now, rules: [] };
}

export function emptyGuardsDoc(now: string): GuardsDoc {
  return { schema_version: 1, updated_at: now, guards: [] };
}
