import { authorThread, readReviewedBy, readReviewedHead, section, THREAD_CODE } from "./body";

export interface PullSnapshot {
  number: number;
  head: string;
  base: string;
  state: string;
  body: string;
}

export interface CheckInfo {
  name: string;
  status: string;
  conclusion: string;
}

const REVIEW_CHECK = /reviewed-head/i;

export function greenChecks(checks: CheckInfo[], options: { includeReviewCheck: boolean }): string[] {
  const relevant = checks.filter((check) => options.includeReviewCheck || !REVIEW_CHECK.test(check.name));
  if (relevant.length === 0) return ["no completed checks are recorded for the current head"];
  const missing: string[] = [];
  // GitHub gives a job-level `if` skip the conclusion `skipped` (gh's bucket:
  // skipping). It satisfies a required check the same way GitHub does, but a
  // set made only of skips has not proven that anything ran.
  //
  // `conclusion` is the only signal that a check has a verdict. GitHub writes
  // it when the run finishes, but `status` can remain `in_progress` long after
  // (observed with completed_at set and every step successful), so trusting
  // `status` would block a real success forever.
  const accepted = ["success", "pass", "skipping", "skipped", "neutral"];
  let sawSuccess = false;
  for (const check of relevant) {
    const conclusion = check.conclusion.toLowerCase();
    const status = check.status.toLowerCase();
    if (conclusion.length === 0) {
      missing.push(`${check.name} is ${status || "pending"}`);
    } else if (!accepted.includes(conclusion)) {
      missing.push(`${check.name} is ${conclusion}`);
    } else if (conclusion === "success" || conclusion === "pass") {
      sawSuccess = true;
    }
  }
  if (!sawSuccess) missing.push("no non-skipped successful check is recorded for the current head");
  return missing;
}

export function mergeConditions(pull: PullSnapshot, checks: CheckInfo[], defaultBranch: string): string[] {
  const missing: string[] = [];
  if (pull.state !== "OPEN") missing.push(`PR #${pull.number} is ${pull.state}, not open`);
  if (pull.base !== defaultBranch) missing.push(`PR base is ${pull.base}, not ${defaultBranch}`);
  missing.push(...greenChecks(checks, { includeReviewCheck: true }));
  if (!/^[0-9a-f]{40}$/.test(pull.head)) missing.push("PR head is not a full 40-character SHA");
  const reviewedHead = readReviewedHead(pull.body);
  if (reviewedHead === null) missing.push("PR body has no `Reviewed-head: <40-hex>`");
  else if (reviewedHead !== pull.head) missing.push(`Reviewed-head ${reviewedHead} does not match head ${pull.head}`);
  const reviewedBy = readReviewedBy(pull.body);
  const author = authorThread(pull.body);
  if (author === null) missing.push("PR body has no `Agent: ... thread <CODE>` line, so a different agent cannot be proven");
  if (reviewedBy === null) missing.push("PR body has no `Reviewed-by: <thread-code>`");
  else if (!THREAD_CODE.test(reviewedBy)) missing.push(`Reviewed-by ${reviewedBy} is not a thread code`);
  else if (reviewedBy === author) missing.push(`Reviewed-by ${reviewedBy} is the author's own thread`);
  if (section(pull.body, "Ran").length === 0) missing.push("PR body section `## Ran` is empty");
  return missing;
}

export function signConditions(pull: PullSnapshot, checks: CheckInfo[], head: string, by: string): string[] {
  const missing: string[] = [];
  if (pull.state !== "OPEN") missing.push(`PR #${pull.number} is ${pull.state}, not open`);
  if (pull.head !== head) missing.push(`PR head is ${pull.head}, not ${head}`);
  if (!THREAD_CODE.test(by)) missing.push(`--by ${by} is not a thread code`);
  const author = authorThread(pull.body);
  if (author === null) missing.push("PR body has no `Agent: ... thread <CODE>` line; add it so the reviewer can be proven different");
  else if (author === by) missing.push(`--by ${by} is the author's own thread`);
  missing.push(...greenChecks(checks, { includeReviewCheck: false }));
  return missing;
}
