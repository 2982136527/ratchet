import type { Evidence, Entry } from "./model";
import type { GitHubTransport } from "./github";

export interface VerifyIssue {
  code: string;
  entry_id: string;
  message: string;
  where: string;
}

export interface VerifyReport {
  checked: number;
  self_reported: number;
  failures: VerifyIssue[];
  warnings: VerifyIssue[];
  api_error: string | null;
}

interface VerifyOptions {
  repo: string;
  defaultBranch: string;
  transport: GitHubTransport;
}

function issue(code: string, entry: Entry, message: string, where: string): VerifyIssue {
  return { code, entry_id: entry.id, message, where };
}

function evidencePath(evidence: Evidence): string | null {
  const repo = encodeURIComponent(evidence.repo).replace("%2F", "/");
  switch (evidence.type) {
    case "commit":
      return evidence.sha === undefined || evidence.sha === null ? null : `/repos/${repo}/commits/${evidence.sha}`;
    case "pr":
      return evidence.number === undefined || evidence.number === null ? null : `/repos/${repo}/pulls/${evidence.number}`;
    case "issue":
      return evidence.number === undefined || evidence.number === null ? null : `/repos/${repo}/issues/${evidence.number}`;
    case "release":
      return evidence.tag === undefined || evidence.tag === null ? null : `/repos/${repo}/releases/tags/${encodeURIComponent(evidence.tag)}`;
    case "check_run":
      return evidence.run_id === undefined || evidence.run_id === null ? null : `/repos/${repo}/actions/runs/${evidence.run_id}`;
    default:
      return null;
  }
}

function evidenceRef(evidence: Evidence): string {
  const ref = evidence.sha ?? evidence.number ?? evidence.tag ?? evidence.run_id ?? "unknown";
  return `${evidence.type}:${evidence.repo}@${ref}`;
}

function sameAuthor(commitLogin: string, expected: string): boolean {
  const normalize = (value: string): string => value.toLowerCase().replace(/\[bot\]$/, "");
  return normalize(commitLogin) === normalize(expected);
}

function responseStatus(status: number): string | null {
  if (status === 401 || status === 403) return `GitHub denied access (HTTP ${status}); check the token and rate limit`;
  if (status >= 500) return `GitHub returned HTTP ${status}; retry later`;
  if (status >= 300) return `GitHub returned HTTP ${status}`;
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringField(value: Record<string, unknown> | null, key: string): string | null {
  if (value === null) return null;
  const raw = value[key];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function commitLogin(body: unknown): string | null {
  const root = record(body);
  const author = root === null ? null : record(root.author);
  const login = stringField(author, "login");
  if (login !== null) return login;
  const commit = root === null ? null : record(root.commit);
  const commitAuthor = commit === null ? null : record(commit.author);
  return stringField(commitAuthor, "name");
}

export async function verifyPromotedEntries(entries: Entry[], options: VerifyOptions): Promise<VerifyReport> {
  const failures: VerifyIssue[] = [];
  const warnings: VerifyIssue[] = [];
  let apiError: string | null = null;
  let checked = 0;
  let selfReported = 0;

  const call = async (path: string, label: string): Promise<unknown | null | "failed"> => {
    try {
      const response = await options.transport.get(path);
      if (response.status === 200) {
        return response.body;
      }
      const denied = responseStatus(response.status);
      if (denied !== null && (response.status === 401 || response.status === 403 || response.status >= 500)) {
        apiError = `${denied} while reading ${label}`;
        return "failed";
      }
      if (response.status === 404) return null;
      apiError = `${denied ?? `GitHub returned HTTP ${response.status}`} while reading ${label}`;
      return "failed";
    } catch (caught) {
      apiError = `network error while reading ${label}: ${caught instanceof Error ? caught.message : String(caught)}`;
      return "failed";
    }
  };

  for (const entry of entries) {
    if (entry.state !== "promoted" || entry.promoted === null) continue;
    checked += 1;

    for (const evidence of entry.evidence) {
      if (evidence.type === "command") {
        selfReported += 1;
        continue;
      }
      const path = evidencePath(evidence);
      if (path === null) {
        if (evidence.type === "file") continue;
        failures.push(issue("verify.evidence_incomplete", entry, `${evidenceRef(evidence)} has no ref for its type`, `${entry.id} evidence`));
        continue;
      }
      const result = await call(path, evidenceRef(evidence));
      if (result === "failed") break;
      if (result === null) {
        failures.push(issue("verify.evidence_missing", entry, `${evidenceRef(evidence)} no longer exists`, `${entry.id} evidence`));
      }
    }
    if (apiError !== null) break;

    if (entry.attested_at_commit === null) {
      warnings.push(issue("verify.attestation_missing", entry, "no attested_at_commit; the entry cannot be tied to a commit", entry.id));
      continue;
    }
    if (!/^[0-9a-f]{40}$/.test(entry.attested_at_commit)) {
      failures.push(issue("verify.attestation_invalid", entry, "attested_at_commit is not a 40-character lowercase SHA", entry.id));
      continue;
    }

    const commit = await call(`/repos/${options.repo}/commits/${entry.attested_at_commit}`, `commit ${entry.attested_at_commit}`);
    if (commit === "failed") break;
    if (commit === null) {
      failures.push(issue("verify.attestation_missing", entry, `commit ${entry.attested_at_commit} does not exist`, entry.id));
      continue;
    }
    const expected = entry.author_agent ?? entry.created_by;
    const login = commitLogin(commit);
    if (login === null) {
      failures.push(issue("verify.author_unknown", entry, `commit ${entry.attested_at_commit} has no author login or name`, entry.id));
      continue;
    }
    if (!sameAuthor(login, expected)) {
      failures.push(issue("verify.author_mismatch", entry, `commit author ${login} does not match ${expected}`, entry.id));
    }

    const compare = await call(
      `/repos/${options.repo}/compare/${entry.attested_at_commit}...${encodeURIComponent(options.defaultBranch)}`,
      `ancestry of ${entry.attested_at_commit}`,
    );
    if (compare === "failed") break;
    const status = compare === null ? null : stringField(record(compare), "status");
    if (status !== "ahead" && status !== "identical") {
      failures.push(issue("verify.attestation_not_ancestor", entry, `commit ${entry.attested_at_commit} is not an ancestor of ${options.defaultBranch} (status ${status ?? "unknown"})`, entry.id));
    }
  }

  return { checked, self_reported: selfReported, failures, warnings, api_error: apiError };
}
