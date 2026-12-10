import type { TickConfig, TickSignal } from "../config";
import type { EntryKind, EvidenceType, Severity } from "../ledger/model";

export interface CommitEvent {
  sha: string;
  at: string;
  message: string;
  author: string;
}

export interface PullEvent {
  number: number;
  title: string;
  body: string;
  mergedAt: string;
  mergeCommitSha: string | null;
  headSha: string;
  headRef: string;
  baseRef: string;
  author: string;
  labels: string[];
  url: string;
}

export interface IssueEvent {
  number: number;
  title: string;
  body: string;
  state: string;
  updatedAt: string;
  labels: string[];
  url: string;
}

export interface ReleaseEvent {
  id: string;
  tag: string;
  at: string;
  sha: string;
  draft: boolean;
  prerelease: boolean;
  body: string;
  url: string;
}

export interface RunEvent {
  id: string;
  name: string;
  event: string;
  branch: string;
  sha: string;
  status: string;
  conclusion: string;
  at: string;
  url: string;
  failedJob: string | null;
  failedStep: string | null;
}

export interface CheckEvent {
  id: string;
  name: string;
  conclusion: string;
  at: string;
  sha: string;
  branch: string;
  title: string | null;
  summary: string | null;
  url: string;
}

export interface CompareEvent {
  baseSha: string;
  headSha: string;
  files: string[];
  commits: CommitEvent[];
}

export interface TickWindow {
  from: number;
  to: number;
}

export interface ScannerInput {
  repo: string;
  window: TickWindow;
  config: TickConfig;
  defaultBranch: string;
  requiredWorkflows: string[];
  commits: CommitEvent[];
  pulls: PullEvent[];
  lookbackPulls: PullEvent[];
  issues: IssueEvent[];
  releases: ReleaseEvent[];
  runs: RunEvent[];
  checks: CheckEvent[];
  filesByPr: Map<number, string[]>;
  compares: CompareEvent[];
  issuesReadable: boolean;
}

export interface FindingEvidence {
  type: EvidenceType;
  repo: string;
  sha?: string;
  number?: number;
  tag?: string;
  run_id?: string;
  url?: string;
  observed_at: string;
  note?: string;
}

export interface Finding {
  signal: TickSignal;
  class_key: string;
  severity: Severity;
  statement: string;
  why: string;
  kind: EntryKind;
  evidence: FindingEvidence[];
  dates: string[];
  observed_at: string;
  detail: Record<string, unknown>;
}

export type ClassificationVerdict = "reviewed" | "excluded";

export interface Classification {
  pr: number;
  verdict: ClassificationVerdict;
  reason: string | null;
}

export interface TickWatermarkState {
  at: string;
  id: string;
  overlap_hours: number;
  lag_minutes: number;
  untrusted: boolean;
  tag: string | null;
}

export interface TickReport {
  schema_version: 1;
  tick_id: string;
  repo: string;
  status: "complete" | "partial" | "failed";
  started_at: string;
  finished_at: string;
  window: { from: string; to: string; manual: boolean };
  watermarks: Record<string, { before: string | null; after: string | null }>;
  scanners: Array<{ id: TickSignal; version: string }>;
  stats: {
    merged_prs: number;
    classified_prs: number;
    excluded_prs: number;
    findings: number;
    new_candidates: number;
    updated_entries: number;
    promotions_proposed: number;
    skipped_candidates: number;
    api_calls: number;
  };
  coverage: number;
  classifications: Classification[];
  findings: Array<{
    signal: TickSignal;
    class_key: string;
    entry_id: string | null;
    severity: Severity;
    proposal: "new_candidate" | "add_evidence" | "verify_open" | "propose_promotion" | "none";
    evidence: FindingEvidence[];
    proposed_promotion: { scope: string[] } | null;
  }>;
  skipped: Array<{
    signal: TickSignal;
    class_key: string;
    entry_id: string | null;
    proposal: "new_candidate" | "add_evidence" | "verify_open" | "propose_promotion" | "none";
    violations: Array<{ code: string; message: string }>;
  }>;
  errors: Array<{ source: string; code: string; message: string; retryable: boolean }>;
  cost: { model: null; tokens_in: 0; tokens_out: 0; usd: 0; api_calls: number };
}

export const SCANNER_VERSION = "0.2.0";

export const SIGNAL_SOURCES: Record<TickSignal, string[]> = {
  S1: ["commits", "prs"],
  S2: ["prs", "issues"],
  S3: ["checks", "runs", "issues"],
  S4: ["releases", "commits", "prs"],
};
