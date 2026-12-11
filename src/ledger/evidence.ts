import type { Evidence, EvidenceType } from "./model";
import { EVIDENCE_TYPES } from "./model";

export function nowIso(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseInstant(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function instantDate(value: string): string | null {
  const parsed = parseInstant(value);
  return parsed === null ? null : new Date(parsed).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed + days * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

export function hasCostMarker(text: string): boolean {
  return /(\d|#|https?:\/\/|用户|发布|数据|回滚|崩溃|资损)/.test(text);
}

const BANNED_PHRASES = ["很重要", "影响不好", "注意一下", "最佳实践"];

export function bannedPhrase(text: string): string | null {
  return BANNED_PHRASES.find((phrase) => text.includes(phrase)) ?? null;
}

export function evidenceRef(evidence: Evidence): string {
  switch (evidence.type) {
    case "commit":
      return `commit:${evidence.repo}@${evidence.sha ?? ""}`;
    case "pr":
      return `pr:${evidence.repo}#${evidence.number ?? ""}`;
    case "issue":
      return `issue:${evidence.repo}#${evidence.number ?? ""}`;
    case "release":
      return `release:${evidence.repo}@${evidence.tag ?? ""}`;
    case "check_run":
      return `check:${evidence.repo}@${evidence.run_id ?? ""}`;
    case "file":
      return `file:${evidence.repo}@${evidence.path ?? ""}:${evidence.line ?? ""}`;
    case "command":
      return `command:${evidence.repo}@${evidence.command ?? ""}#${evidence.exit_code ?? ""}`;
  }
}

export function evidenceKey(evidence: Evidence): string {
  return `${evidence.type}|${evidence.repo}|${evidence.sha ?? ""}|${evidence.number ?? ""}|${evidence.tag ?? ""}|${evidence.run_id ?? ""}|${evidence.path ?? ""}|${evidence.line ?? ""}|${evidence.command ?? ""}|${evidence.exit_code ?? ""}`;
}

export function evidenceTarget(evidence: Evidence): string {
  switch (evidence.type) {
    case "commit":
      return evidence.sha ?? "";
    case "pr":
    case "issue":
      return String(evidence.number ?? "");
    case "release":
      return evidence.tag ?? "";
    case "check_run":
      return evidence.run_id ?? "";
    case "file":
      return `${evidence.path ?? ""}:${evidence.line ?? ""}`;
    case "command":
      return `${evidence.command ?? ""} (exit ${evidence.exit_code ?? "?"})`;
  }
}

export interface GitHubUrlRef {
  type: EvidenceType;
  repo: string;
  sha?: string;
  number?: number;
  tag?: string;
  run_id?: string;
}

export function parseGitHubUrl(input: string): GitHubUrlRef | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 4) return null;
  const [owner, repo, kind, ...rest] = parts;
  if (!owner || !repo || !kind) return null;
  const base = `${owner}/${repo}`;
  if (kind === "commit" && rest.length === 1 && /^[0-9a-fA-F]{40}$/.test(rest[0] ?? "")) {
    return { type: "commit", repo: base, sha: (rest[0] as string).toLowerCase() };
  }
  if ((kind === "pull" || kind === "issues") && rest.length >= 1 && /^\d+$/.test(rest[0] ?? "")) {
    return { type: kind === "pull" ? "pr" : "issue", repo: base, number: Number(rest[0]) };
  }
  if (kind === "releases" && rest[0] === "tag" && rest.length >= 2) {
    return { type: "release", repo: base, tag: decodeURIComponent(rest.slice(1).join("/")) };
  }
  if (kind === "actions" && rest[0] === "runs" && rest.length === 2 && /^\d+$/.test(rest[1] ?? "")) {
    return { type: "check_run", repo: base, run_id: rest[1] as string };
  }
  return null;
}

export function validateEvidenceUrl(evidence: Evidence): string | null {
  if (evidence.url === null || evidence.url === undefined) return null;
  const ref = parseGitHubUrl(evidence.url);
  if (ref === null) {
    return `url is not a resolvable GitHub link: ${evidence.url}`;
  }
  if (ref.type !== evidence.type) {
    return `url points at a ${ref.type}, but evidence.type is ${evidence.type}`;
  }
  if (ref.repo.toLowerCase() !== evidence.repo.toLowerCase()) {
    return `url points at ${ref.repo}, but evidence.repo is ${evidence.repo}`;
  }
  if (ref.sha !== undefined && ref.sha !== evidence.sha) {
    return `url names commit ${ref.sha}, but evidence.sha is ${evidence.sha ?? "missing"}`;
  }
  if (ref.number !== undefined && ref.number !== evidence.number) {
    return `url names #${ref.number}, but evidence.number is ${evidence.number ?? "missing"}`;
  }
  if (ref.tag !== undefined && ref.tag !== evidence.tag) {
    return `url names tag ${ref.tag}, but evidence.tag is ${evidence.tag ?? "missing"}`;
  }
  if (ref.run_id !== undefined && ref.run_id !== evidence.run_id) {
    return `url names run ${ref.run_id}, but evidence.run_id is ${evidence.run_id ?? "missing"}`;
  }
  return null;
}

export type EvidenceSpecResult =
  | { ok: true; evidence: Evidence }
  | { ok: false; code: string; message: string };

export function parseEvidenceSpec(spec: string, observedAt: string): EvidenceSpecResult {
  const trimmed = spec.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const ref = parseGitHubUrl(trimmed);
    if (ref === null) {
      return {
        ok: false,
        code: "evidence.ref_missing",
        message: `cannot parse evidence URL: ${trimmed}`,
      };
    }
    return {
      ok: true,
      evidence: {
        type: ref.type,
        repo: ref.repo,
        sha: ref.sha,
        number: ref.number,
        tag: ref.tag,
        run_id: ref.run_id,
        url: trimmed,
        observed_at: observedAt,
        note: null,
      },
    };
  }

  const separator = trimmed.indexOf(":");
  if (separator <= 0) {
    return {
      ok: false,
      code: "evidence.ref_missing",
      message: `evidence must be <type>:<owner/repo>@<ref> or a GitHub URL (got ${trimmed})`,
    };
  }
  const rawType = trimmed.slice(0, separator);
  const type = rawType === "check" ? "check_run" : rawType;
  if (!EVIDENCE_TYPES.includes(type as EvidenceType)) {
    return {
      ok: false,
      code: "evidence.ref_missing",
      message: `unknown evidence type ${rawType}; use commit, pr, issue, release, or check`,
    };
  }
  const rest = trimmed.slice(separator + 1);
  const repoMatch = rest.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)([@#])(.+)$/);
  if (repoMatch === null) {
    return {
      ok: false,
      code: "evidence.ref_missing",
      message: `evidence must name owner/repo and a ref: ${trimmed}`,
    };
  }
  const repo = repoMatch[1] as string;
  const sigil = repoMatch[2] as string;
  const target = repoMatch[3] as string;
  const evidence: Evidence = { type: type as EvidenceType, repo, observed_at: observedAt, note: null };

  if (type === "commit") {
    if (sigil !== "@" || !/^[0-9a-f]{40}$/.test(target)) {
      return { ok: false, code: "evidence.sha_short", message: `commit evidence needs @<40 lowercase hex> (got ${target})` };
    }
    evidence.sha = target;
  } else if (type === "pr" || type === "issue") {
    if (sigil !== "#" || !/^\d+$/.test(target)) {
      return { ok: false, code: "evidence.ref_missing", message: `${type} evidence needs #<number> (got ${target})` };
    }
    evidence.number = Number(target);
  } else if (type === "release") {
    if (sigil !== "@" || target.length === 0) {
      return { ok: false, code: "evidence.ref_missing", message: `release evidence needs @<tag> (got ${target})` };
    }
    evidence.tag = target;
  } else if (type === "check_run") {
    if (sigil !== "@" || !/^\d+$/.test(target)) {
      return { ok: false, code: "evidence.ref_missing", message: `check evidence needs @<run id> (got ${target})` };
    }
    evidence.run_id = target;
  }
  return { ok: true, evidence };
}
