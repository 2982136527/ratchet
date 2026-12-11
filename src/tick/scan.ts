import type { Severity } from "../ledger/model";
import type {
  CheckEvent,
  Classification,
  Finding,
  FindingEvidence,
  IssueEvent,
  PullEvent,
  ReleaseEvent,
  RunEvent,
  ScannerInput,
} from "./model";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export function timeOf(iso: string): number {
  return Date.parse(iso);
}

export function inWindow(iso: string, input: ScannerInput): boolean {
  const value = timeOf(iso);
  return Number.isFinite(value) && value >= input.window.from && value <= input.window.to;
}

export function utcDay(iso: string): string {
  const value = timeOf(iso);
  if (!Number.isFinite(value)) return iso.slice(0, 10);
  return new Date(value).toISOString().slice(0, 10);
}

export function evidenceDate(evidence: FindingEvidence[]): string[] {
  return [...new Set(evidence.map((item) => utcDay(item.observed_at)))].sort();
}

function pullEvidence(pull: PullEvent, note?: string): FindingEvidence {
  return {
    type: "pr",
    repo: "",
    number: pull.number,
    url: pull.url,
    observed_at: pull.mergedAt,
    ...(note === undefined ? {} : { note }),
  };
}

function commitEvidence(sha: string, at: string, note?: string): FindingEvidence {
  return {
    type: "commit",
    repo: "",
    sha,
    observed_at: at,
    ...(note === undefined ? {} : { note }),
  };
}

function issueEvidence(issue: IssueEvent, note?: string): FindingEvidence {
  return {
    type: "issue",
    repo: "",
    number: issue.number,
    url: issue.url,
    observed_at: issue.updatedAt,
    ...(note === undefined ? {} : { note }),
  };
}

function releaseEvidence(release: ReleaseEvent, note?: string): FindingEvidence {
  return {
    type: "release",
    repo: "",
    tag: release.tag,
    url: release.url,
    observed_at: release.at,
    ...(note === undefined ? {} : { note }),
  };
}

function checkEvidence(run: RunEvent | CheckEvent, note?: string): FindingEvidence {
  const url = run.url.replace(/\/job\/\d+$/, "");
  const id = /\/actions\/runs\/(\d+)/.exec(url)?.[1] ?? run.id;
  return {
    type: "check_run",
    repo: "",
    run_id: id,
    url,
    observed_at: run.at,
    ...(note === undefined ? {} : { note }),
  };
}

function withRepo(evidence: FindingEvidence[], repo: string): FindingEvidence[] {
  return evidence.map((item) => ({ ...item, repo }));
}

function finish(
  repo: string,
  signal: Finding["signal"],
  classKey: string,
  severity: Severity,
  statement: string,
  why: string,
  evidence: FindingEvidence[],
  detail: Record<string, unknown>,
): Finding {
  const dated = withRepo(evidence, repo);
  const latest = dated.reduce((max, item) => (timeOf(item.observed_at) > timeOf(max) ? item.observed_at : max), dated[0]?.observed_at ?? "");
  return {
    signal,
    class_key: classKey,
    severity,
    statement,
    why,
    kind: "seen",
    evidence: dated,
    dates: evidenceDate(dated),
    observed_at: latest,
    detail,
  };
}

const REVERT_SHA = /this reverts commit ([0-9a-f]{7,40})/i;
const SHORT_SHA = /^[0-9a-f]{7,40}$/i;

function releasedSha(releases: ReleaseEvent[], sha: string): ReleaseEvent | null {
  const needle = sha.toLowerCase();
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    if (release.sha.toLowerCase() === needle) return release;
  }
  return null;
}

export function scanReverts(input: ScannerInput): Finding[] {
  const groups = new Map<
    string,
    { sha: string | null; pulls: PullEvent[]; commits: Array<{ sha: string; at: string; message: string }>; release: ReleaseEvent | null }
  >();

  const remember = (
    key: string,
    sha: string | null,
    pull: PullEvent | null,
    commit: { sha: string; at: string; message: string } | null,
  ): void => {
    const group = groups.get(key) ?? { sha, pulls: [], commits: [], release: null };
    if (pull && !group.pulls.some((item) => item.number === pull.number)) group.pulls.push(pull);
    if (commit && !group.commits.some((item) => item.sha === commit.sha)) group.commits.push(commit);
    if (sha) group.release = group.release ?? releasedSha(input.releases, sha);
    groups.set(key, group);
  };

  for (const pull of input.pulls) {
    if (!inWindow(pull.mergedAt, input)) continue;
    const title = pull.title.trim();
    const isRevertTitle = /^revert\b/i.test(title);
    const shaMatch = REVERT_SHA.exec(pull.body);
    if (!isRevertTitle && !shaMatch) continue;
    const sha = shaMatch?.[1]?.toLowerCase() ?? null;
    const key = sha === null ? `revert-pr-${pull.number}` : `revert-${sha}`;
    remember(key, sha, pull, null);
  }

  for (const commit of input.commits) {
    if (!inWindow(commit.at, input)) continue;
    const firstLine = commit.message.split("\n")[0] ?? "";
    const shaMatch = REVERT_SHA.exec(commit.message);
    if (!/^revert\b/i.test(firstLine) && !shaMatch) continue;
    const sha = shaMatch?.[1]?.toLowerCase() ?? null;
    const key = sha === null ? `revert-commit-${commit.sha.slice(0, 12)}` : `revert-${sha}`;
    remember(key, sha, null, commit);
  }

  const findings: Finding[] = [];
  for (const [key, group] of groups) {
    const evidence: FindingEvidence[] = [];
    for (const pull of group.pulls) evidence.push(pullEvidence(pull, `revert PR #${pull.number}`));
    for (const commit of group.commits) {
      if (SHORT_SHA.test(commit.sha) && commit.sha.length === 40) {
        evidence.push(commitEvidence(commit.sha, commit.at, "revert commit"));
      }
    }
    if (group.sha && SHORT_SHA.test(group.sha) && group.sha.length === 40) {
      evidence.push(commitEvidence(group.sha, group.pulls[0]?.mergedAt ?? group.commits[0]?.at ?? input.window.from.toString(), "reverted commit"));
    }
    if (group.release) evidence.push(releaseEvidence(group.release, "release contained the reverted commit"));
    if (evidence.length === 0) continue;
    const target = group.sha ? `commit ${group.sha.slice(0, 12)}` : `PR #${group.pulls[0]?.number ?? "?"}`;
    const severity: Severity = group.release === null ? "S2" : "S1";
    const count = group.pulls.length + group.commits.length;
    const refs = [
      ...group.pulls.map((pull) => `#${pull.number}`),
      ...(group.sha ? [group.sha.slice(0, 12)] : []),
      ...group.commits.map((commit) => commit.sha.slice(0, 12)),
    ].slice(0, 3);
    findings.push(
      finish(
        input.repo,
        "S1",
        key,
        severity,
        `Revert of ${target} landed in ${count} event${count === 1 ? "" : "s"}; the original change passed review without exposing this failure.`,
        group.release
          ? `The reverted commit was released as ${group.release.tag}; a revert after release forces a new release and leaves users on the broken build until it ships.`
          : `A revert means the original review missed the failure; the same class appears in ${count} event${count === 1 ? "" : "s"} (${refs.join(", ")}), so it can be re-approved and shipped again.`,
        evidence,
        {
          dedup_key: group.sha
            ? `revert:${group.sha}`
            : group.pulls[0]
              ? `revert:pr:${group.pulls[0].number}`
              : `revert:commit:${group.commits[0]?.sha ?? "?"}`,
          reverted_sha: group.sha,
          revert_prs: group.pulls.map((pull) => pull.number),
          released: group.release?.tag ?? null,
        },
      ),
    );
  }
  return findings;
}

const FIX_REF = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?)\s*:?\s*#(\d+)\b/gi;

export function closingRefs(body: string): number[] {
  const found = new Set<number>();
  for (const match of body.matchAll(FIX_REF)) {
    const number = Number(match[1]);
    if (Number.isInteger(number) && number > 0) found.add(number);
  }
  return [...found].sort((left, right) => left - right);
}

export function scanRepeatFixes(input: ScannerInput): Finding[] {
  const lookbackStart = input.window.to - input.config.repeat_window_days * DAY_MS;
  const byIssue = new Map<number, PullEvent[]>();
  for (const pull of input.lookbackPulls) {
    const merged = timeOf(pull.mergedAt);
    if (!Number.isFinite(merged) || merged < lookbackStart || merged > input.window.to) continue;
    for (const issue of closingRefs(pull.body)) {
      const list = byIssue.get(issue) ?? [];
      if (!list.some((item) => item.number === pull.number)) list.push(pull);
      byIssue.set(issue, list);
    }
  }

  const touched = new Map<number, PullEvent[]>();
  for (const pull of input.pulls) {
    if (!inWindow(pull.mergedAt, input)) continue;
    for (const issue of closingRefs(pull.body)) {
      const list = touched.get(issue) ?? [];
      list.push(pull);
      touched.set(issue, list);
    }
  }

  const findings: Finding[] = [];
  for (const [issueNumber, touching] of touched) {
    const closing = (byIssue.get(issueNumber) ?? []).slice().sort((left, right) => timeOf(left.mergedAt) - timeOf(right.mergedAt));
    if (closing.length < 2) continue;
    const recent = closing.filter((pull) => timeOf(pull.mergedAt) >= input.window.to - 7 * DAY_MS);
    const severity: Severity = recent.length >= 3 ? "S1" : "S2";
    const evidence: FindingEvidence[] = [];
    const issue = input.issues.find((item) => item.number === issueNumber);
    if (issue) evidence.push(issueEvidence(issue, `repeatedly fixed issue #${issueNumber}`));
    for (const pull of closing.slice(-4)) evidence.push(pullEvidence(pull, `fix attempt #${pull.number}`));
    const spanDays = Math.max(
      1,
      Math.round((timeOf(closing[closing.length - 1]?.mergedAt ?? "") - timeOf(closing[0]?.mergedAt ?? "")) / DAY_MS),
    );
    findings.push(
      finish(
        input.repo,
        "S2",
        `repeat-issue-${issueNumber}`,
        severity,
        `Issue #${issueNumber} was closed by ${closing.length} different PRs within ${spanDays} days; each fix was reviewed and released separately.`,
        `${closing.length} fixes in ${spanDays} days means reviewers re-approved the same failure class ${closing.length} times and users received ${closing.length} releases for one problem.`,
        evidence,
        { dedup_key: `repeat:${input.repo.toLowerCase()}:${issueNumber}`, issue: issueNumber, closing_prs: closing.map((pull) => pull.number), window_days: spanDays },
      ),
    );
  }
  return findings;
}

function redSignature(run: RunEvent | CheckEvent): string {
  if ("failedStep" in run) {
    return run.failedStep ?? run.failedJob ?? run.conclusion;
  }
  return run.title ?? run.summary?.slice(0, 80) ?? run.conclusion;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function issueClaims(issue: IssueEvent, needles: string[]): boolean {
  const text = `${issue.title}\n${issue.body}`.toLowerCase();
  return needles.some((needle) => needle.length >= 4 && text.includes(needle.toLowerCase()));
}

export function scanRedOnMain(input: ScannerInput): Finding[] {
  const entries: Array<{
    name: string;
    signature: string;
    at: string;
    sha: string;
    branch: string;
    url: string;
    id: string;
    onMain: boolean;
    pull: PullEvent | null;
    conclusion: string;
    source: "run" | "check";
  }> = [];

  const mergedByHead = new Map<string, PullEvent>();
  const mergedByBranch = new Map<string, PullEvent>();
  for (const pull of input.pulls) {
    if (!inWindow(pull.mergedAt, input)) continue;
    mergedByHead.set(pull.headSha.toLowerCase(), pull);
    mergedByBranch.set(pull.headRef, pull);
  }

  for (const run of input.runs) {
    if (!inWindow(run.at, input)) continue;
    if (!["failure", "timed_out", "cancelled"].includes(run.conclusion)) continue;
    const onMain = run.branch === input.defaultBranch;
    const pull = onMain ? null : (mergedByHead.get(run.sha.toLowerCase()) ?? mergedByBranch.get(run.branch) ?? null);
    if (!onMain && pull === null) continue;
    entries.push({
      name: run.name,
      signature: redSignature(run),
      at: run.at,
      sha: run.sha,
      branch: run.branch,
      url: run.url,
      id: run.id,
      onMain,
      pull,
      conclusion: run.conclusion,
      source: "run",
    });
  }

  for (const check of input.checks) {
    if (!inWindow(check.at, input)) continue;
    if (!["failure", "timed_out", "cancelled"].includes(check.conclusion)) continue;
    const onMain = check.branch === input.defaultBranch;
    const pull = onMain ? null : (mergedByHead.get(check.sha.toLowerCase()) ?? null);
    if (!onMain && pull === null) continue;
    entries.push({
      name: check.name,
      signature: redSignature(check),
      at: check.at,
      sha: check.sha,
      branch: check.branch,
      url: check.url,
      id: check.id,
      onMain,
      pull,
      conclusion: check.conclusion,
      source: "check",
    });
  }

  const byUrl = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const url = entry.url.replace(/\/job\/\d+$/, "");
    const existing = byUrl.get(url);
    if (existing === undefined || (existing.source === "run" && entry.source === "check")) byUrl.set(url, entry);
  }

  const hasLaterSuccess = (entry: (typeof entries)[number]): boolean => {
    const at = timeOf(entry.at);
    const succeeded = (items: Array<{ name: string; sha: string; conclusion: string; at: string }>): boolean =>
      items.some(
        (item) =>
          item.name === entry.name &&
          item.sha.toLowerCase() === entry.sha.toLowerCase() &&
          item.conclusion === "success" &&
          timeOf(item.at) > at,
      );
    return succeeded(input.runs) || succeeded(input.checks);
  };

  const lastGreenBefore = (name: string, before: number): number | null => {
    let latest: number | null = null;
    const consider = (item: { name: string; conclusion: string; at: string }): void => {
      if (item.name !== name || item.conclusion !== "success") return;
      const time = timeOf(item.at);
      if (!Number.isFinite(time) || time >= before) return;
      if (latest === null || time > latest) latest = time;
    };
    for (const run of input.runs) consider(run);
    for (const check of input.checks) consider(check);
    return latest;
  };

  const emit = (kind: "red" | "unverified", list: Array<(typeof entries)[number]>): Finding[] => {
    const groups = new Map<string, Array<(typeof entries)[number]>>();
    for (const entry of list) {
      const key =
        kind === "red"
          ? `red-${slug(entry.name)}-${slug(entry.signature)}`.slice(0, 64)
          : `unverified-${slug(entry.name)}-${slug(entry.signature)}`.slice(0, 64);
      const group = groups.get(key) ?? [];
      group.push(entry);
      groups.set(key, group);
    }

    const findings: Finding[] = [];
    for (const [key, group] of groups) {
      const sorted = group.slice().sort((left, right) => timeOf(left.at) - timeOf(right.at));
      const first = sorted[0];
      if (first === undefined) continue;
      const claimed = input.issuesReadable
        ? input.issues.some((issue) =>
            issueClaims(issue, sorted.flatMap((entry) => [entry.url, entry.sha, entry.name])),
          )
        : true;
      if (claimed) continue;

      const onMain = sorted.some((entry) => entry.onMain);
      const firstAt = timeOf(first.at);
      const ageHours = Math.max(0, (input.window.to - firstAt) / HOUR_MS);
      const severity: Severity = kind === "unverified" ? "S3" : onMain ? (ageHours > 24 ? "S1" : "S2") : "S3";
      const pulls = [
        ...new Set(sorted.map((entry) => entry.pull?.number).filter((value): value is number => typeof value === "number")),
      ].sort((left, right) => left - right);
      const where = onMain
        ? input.defaultBranch
        : pulls.length > 0
          ? `merged PR${pulls.length === 1 ? "" : "s"} ${pulls.map((number) => `#${number}`).join(", ")}`
          : `branch ${first.branch}`;
      const evidence: FindingEvidence[] = [];
      for (const entry of sorted.slice(-3)) {
        const note =
          kind === "unverified"
            ? `cancelled without a later green run on ${entry.sha.slice(0, 12)}`
            : entry.onMain
              ? `red on ${input.defaultBranch}`
              : `failed on PR #${entry.pull?.number ?? "?"} head`;
        const runUrl = entry.url.replace(/\/job\/\d+$/, "");
        const runId = /\/actions\/runs\/(\d+)/.exec(runUrl)?.[1] ?? entry.id;
        evidence.push({ type: "check_run", repo: "", run_id: runId, url: runUrl, observed_at: entry.at, note });
      }
      for (const number of pulls.slice(-3).reverse()) {
        const merged = sorted.find((entry) => entry.pull?.number === number)?.pull;
        if (merged) {
          evidence.push(
            pullEvidence(
              merged,
              kind === "unverified" ? "PR merged without a verified run" : "PR merged despite the failed check",
            ),
          );
        }
      }

      if (kind === "unverified") {
        findings.push(
          finish(
            input.repo,
            "S3",
            key,
            severity,
            `${first.name} was cancelled on ${where} (${first.signature}) and no later run on ${first.sha.slice(0, 12)} succeeded; that tree was never verified.`,
            `A cancelled run is not green and not red: it proves nothing about the tree. ${sorted.length} cancelled run${sorted.length === 1 ? "" : "s"} on ${first.sha.slice(0, 12)} with no later success means the merged tree shipped without a completed check, so reviewers and the release gate cannot claim it passed.`,
            evidence,
            {
              dedup_key: `unverified:${first.name}:${first.signature}`,
              kind: "unverified",
              check: first.name,
              signature: first.signature,
              sha: first.sha,
              on_main: onMain,
              first_cancelled_at: first.at,
              last_green_at: null,
              pull_numbers: pulls,
              runs: sorted.map((entry) => ({ id: entry.id, url: entry.url, conclusion: entry.conclusion, branch: entry.branch })),
            },
          ),
        );
        continue;
      }

      const lastGreen = lastGreenBefore(first.name, firstAt);
      findings.push(
        finish(
          input.repo,
          "S3",
          key,
          severity,
          `${first.name} failed ${sorted.length} time${sorted.length === 1 ? "" : "s"} on ${where} (${first.signature}); no issue owns the red.`,
          `${sorted.length} ${first.conclusion} run${sorted.length === 1 ? "" : "s"} with no issue means nobody is accountable for the fix; red on ${input.defaultBranch} blocks releases, and red on a merged PR means the required check was repaired by rerunning rather than by changing the code.`,
          evidence,
          {
            dedup_key: `red:${first.name}:${first.signature}`,
            kind: "red",
            check: first.name,
            signature: first.signature,
            on_main: onMain,
            first_red_at: first.at,
            last_green_at: lastGreen === null ? null : new Date(lastGreen).toISOString(),
            pull_numbers: pulls,
            runs: sorted.map((entry) => ({ id: entry.id, url: entry.url, conclusion: entry.conclusion, branch: entry.branch })),
          },
        ),
      );
    }
    return findings;
  };

  const red = [...byUrl.values()].filter((entry) => entry.conclusion !== "cancelled");
  const unverified = [...byUrl.values()].filter(
    (entry) => entry.conclusion === "cancelled" && !hasLaterSuccess(entry),
  );
  return [...emit("red", red), ...emit("unverified", unverified)].sort((left, right) =>
    left.class_key.localeCompare(right.class_key),
  );
}

const FIX_MESSAGE = /\b(fix|revert|hotfix|regression)\b/i;

export function scanFixReleases(input: ScannerInput): Finding[] {
  const releases = input.releases
    .filter((release) => !release.draft && !release.prerelease && inWindow(release.at, input))
    .slice()
    .sort((left, right) => timeOf(left.at) - timeOf(right.at));
  const findings: Finding[] = [];

  for (let index = 1; index < releases.length; index += 1) {
    const previous = releases[index - 1];
    const next = releases[index];
    if (previous === undefined || next === undefined) continue;
    const gapHours = (timeOf(next.at) - timeOf(previous.at)) / HOUR_MS;
    if (gapHours >= input.config.hotfix_window_hours) continue;

    const pair = input.compares.find(
      (compare) =>
        compare.baseSha.toLowerCase() === previous.sha.toLowerCase() &&
        compare.headSha.toLowerCase() === next.sha.toLowerCase(),
    );
    if (pair === undefined) continue;
    const previousPair = input.compares.find(
      (compare) => compare.headSha.toLowerCase() === previous.sha.toLowerCase(),
    );
    const previousFiles = new Set((previousPair?.files ?? []).map((file) => file.toLowerCase()));
    const sameFile = pair.files.some((file) => previousFiles.has(file.toLowerCase()));
    if (!sameFile) continue;

    const fixCommits = pair.commits.filter((commit) => FIX_MESSAGE.test(commit.message));
    const fixPulls = input.pulls.filter(
      (pull) =>
        timeOf(pull.mergedAt) > timeOf(previous.at) &&
        timeOf(pull.mergedAt) <= timeOf(next.at) &&
        FIX_MESSAGE.test(pull.title),
    );
    if (fixCommits.length === 0 && fixPulls.length === 0) continue;

    const referencedIssues = new Set<number>();
    for (const pull of fixPulls) for (const issue of closingRefs(pull.body)) referencedIssues.add(issue);
    const bugIssues = input.issues.filter(
      (issue) =>
        referencedIssues.has(issue.number) &&
        issue.labels.some((label) => /^(bug|regression)$/i.test(label)),
    );
    const regression = bugIssues.length > 0;

    const evidence: FindingEvidence[] = [releaseEvidence(previous), releaseEvidence(next)];
    for (const pull of fixPulls.slice(0, 3)) evidence.push(pullEvidence(pull, "fix PR in the hotfix window"));
    if (bugIssues[0]) evidence.push(issueEvidence(bugIssues[0], "bug/regression label"));

    findings.push(
      finish(
        input.repo,
        "S4",
        `hotfix-${slug(previous.tag)}-${slug(next.tag)}`.slice(0, 64),
        regression ? "S1" : "S2",
        `${next.tag} shipped ${gapHours.toFixed(1)}h after ${previous.tag} and touched the same files with a fix; the release check let the defect through.`,
        `A fix release inside ${input.config.hotfix_window_hours}h costs a second build, tag, and user-visible update; the original release was not tested against this path.`,
        evidence,
        {
          dedup_key: `hotfix:${previous.tag}:${next.tag}`,
          releases: [previous.tag, next.tag],
          gap_hours: Number(gapHours.toFixed(2)),
          same_files: pair.files.filter((file) => previousFiles.has(file.toLowerCase())).slice(0, 10),
          fix_commits: fixCommits.map((commit) => commit.sha).slice(0, 5),
          fix_prs: fixPulls.map((pull) => pull.number),
        },
      ),
    );
  }
  return findings;
}

function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        source += ".*";
        index += 1;
        if (pattern[index + 1] === "/") index += 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char?.replace(/[.+^${}()|[\]\\]/g, "\\$&") ?? "";
    }
  }
  return new RegExp(`^${source}$`);
}

export function pathExcluded(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

export function classifyPulls(input: ScannerInput): Classification[] {
  const classifications: Classification[] = [];
  const excludedAuthors = new Set(input.config.exclude.authors.map((author) => author.toLowerCase()));
  const excludedLabels = new Set(input.config.exclude.labels.map((label) => label.toLowerCase()));

  for (const pull of input.pulls) {
    if (!inWindow(pull.mergedAt, input)) continue;
    if (pull.baseRef !== input.defaultBranch) continue;
    const author = pull.author.toLowerCase();
    if (excludedAuthors.has(author)) {
      classifications.push({ pr: pull.number, verdict: "excluded", reason: "bot" });
      continue;
    }
    const label = pull.labels.find((item) => excludedLabels.has(item.toLowerCase()));
    if (label !== undefined) {
      classifications.push({
        pr: pull.number,
        verdict: "excluded",
        reason: /dependen/i.test(label) ? "dependency" : "label:skip-tick",
      });
      continue;
    }
    const files = input.filesByPr.get(pull.number);
    if (files !== undefined) {
      if (files.length === 0) {
        classifications.push({ pr: pull.number, verdict: "excluded", reason: "no_code" });
        continue;
      }
      if (files.every((file) => pathExcluded(file, input.config.exclude.paths))) {
        classifications.push({ pr: pull.number, verdict: "excluded", reason: "docs_only" });
        continue;
      }
    }
    classifications.push({ pr: pull.number, verdict: "reviewed", reason: null });
  }
  return classifications.sort((left, right) => left.pr - right.pr);
}

export function scanAll(input: ScannerInput): Finding[] {
  const findings = [...scanReverts(input), ...scanRepeatFixes(input), ...scanRedOnMain(input), ...scanFixReleases(input)];
  return findings.sort((left, right) => {
    const signal = left.signal.localeCompare(right.signal);
    return signal !== 0 ? signal : left.class_key.localeCompare(right.class_key);
  });
}
