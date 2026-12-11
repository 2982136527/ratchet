import { clip } from "./errors";
import type { GateRunResult } from "./run";

export interface GateFailure {
  code: string;
  message: string;
  why: string;
  where: string;
  what: string;
  how: string;
}

export interface FailureContext {
  repo: string;
  sha: string;
  workflows: string[];
  event: string;
  branch: string;
  defaultBranch: string;
  tag: string | null;
  pr: number | null;
}

export function failureFor(result: GateRunResult, context: FailureContext): GateFailure {
  const repoUrl = `https://github.com/${context.repo}`;
  const short = result.sha.length >= 7 ? result.sha.slice(0, 7) : result.sha;
  const workflow = result.workflow ?? context.workflows[0] ?? "ci";
  const verify = `ratchet gate verify --sha ${context.sha}`;

  switch (result.code) {
    case "gate.bad_sha":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "Short SHAs and branch names can resolve to a different tree than the one that was tested; a release must name the exact 40-hex commit.",
        where: "gate verify --sha (src/gate/verify.ts)",
        what: "Pass the full commit SHA from `git rev-parse HEAD`; do not use HEAD, a branch name, or a 7-character prefix.",
        how: "ratchet gate verify --sha <40-hex>",
      };

    case "gate.not_ancestor":
      return {
        code: result.code,
        message: clip(
          `${short} is not on ${context.defaultBranch}: ${result.ancestorDetail ?? "compare failed"}`,
          120,
        ),
        why: `A tag on a side-branch commit ships a tree that never passed ${context.defaultBranch}'s required checks; the default branch has ${result.aheadBy ?? "?"} commit(s) this SHA does not, so no merge tested it.`,
        where: `https://github.com/${context.repo}/compare/${result.sha}...${context.defaultBranch}`,
        what: `Merge or cherry-pick the change into ${context.defaultBranch}, wait for the push run on the merge commit, then verify that commit's full SHA.`,
        how: "ratchet gate verify --sha <merge-commit-sha>",
      };

    case "gate.not_green": {
      const kind = result.detailKind ?? "missing";
      const prefix = `${workflow}: `;
      const detail = clip(result.message.startsWith(prefix) ? result.message.slice(prefix.length) : result.message, 160);
      const what =
        kind === "wrong_branch"
          ? `Make the exact SHA part of ${context.branch}: merge or cherry-pick it, let the push run finish, then verify the resulting commit. A green run on another branch is not evidence for ${context.branch}.`
          : kind === "wrong_event"
            ? `Run ${workflow} on a push to ${context.branch} for this exact SHA; a pull_request or workflow_dispatch run does not prove the released tree.`
            : kind === "pending"
              ? `Wait for the in-progress ${workflow} push run on ${short} to finish, then re-run this command. A pending run is not green.`
              : `Push ${result.sha} to ${context.branch} and let ${workflow} finish (or re-run it on that exact SHA) until the push run is completed/success. Cancelled, skipped, neutral, timed-out, and failure are not green; a green run on a later commit does not cover this SHA.`;
      return {
        code: result.code,
        message: clip(`no release-green ${workflow} run for ${short}: ${detail}`, 120),
        why: `The exact tree is unproven (${detail}). A tag would ship code that ${workflow} did not run against; cancelled or skipped runs test nothing, and a later green commit is not evidence for ${short}.`,
        where: `https://github.com/${context.repo}/actions/workflows/${workflow}.yml`,
        what,
        how: verify,
      };
    }

    case "gate.workflow_unknown":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: `The gate cannot know which workflow proves the tree: ${context.workflows.length} required workflow name(s) did not resolve to exactly one workflow, and guessing would let an unchecked tree pass.`,
        where: `${context.repo}/.github/workflows/ or ratchet.yaml`,
        what: `Add a workflow whose \`name:\` is \`${workflow}\`, or change \`gate.required_workflows\` in ratchet.yaml to the exact workflow name. If two workflows share the name, rename one.`,
        how: `gh api repos/${context.repo}/actions/workflows --jq '.workflows[].name'`,
      };

    case "gate.pr_head_mismatch":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: `A pull_request run proves the PR head, not this SHA; verifying 1 tree while releasing another is how an unverified commit ships.`,
        where: `https://github.com/${context.repo}/pull/${context.pr ?? "?"}`,
        what: "Pass the current PR head SHA, or advance the PR to the SHA you intend to release; never substitute a merge commit for the PR head.",
        how: `gh pr view ${context.pr ?? "<number>"} --repo ${context.repo} --json headRefOid --jq .headRefOid`,
      };

    case "gate.tag_exists":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: `Tags are immutable release records (${context.tag ?? "tag"}); reusing or moving one makes the release unreproducible and the audit wrong.`,
        where: `https://github.com/${context.repo}/releases/tag/${context.tag ?? "tag"}`,
        what: "Pick the next patch version (for example v0.1.2); never delete or force-push an existing release tag.",
        how: `gh api repos/${context.repo}/git/ref/tags/${context.tag ?? "tag"} --jq .ref`,
      };

    case "gate.release_exists":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: `A GitHub Release already exists for ${context.tag ?? "this tag"}; two releases for one tag split downloads and make the release record ambiguous.`,
        where: `https://github.com/${context.repo}/releases/tag/${context.tag ?? "tag"}`,
        what: "Publish the next patch version instead; do not edit or republish the existing Release.",
        how: `gh release view ${context.tag ?? "tag"} --repo ${context.repo} --json tagName --jq .tagName`,
      };

    case "gate.git_missing":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "Without git, gate verify cannot locate the repository root; 1 wrong root reads the wrong ratchet.yaml, checks the wrong repository, and turns an unsafe SHA into a green verdict.",
        where: "PATH (the git executable) and ratchet.yaml at the repository root",
        what: "Install git and put it on PATH, then rerun; if this environment cannot have git, pass --no-require-ancestor to skip the ancestor precondition.",
        how: "git --version",
      };

    case "gate.token_missing":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "Without a token the gate cannot read workflow runs; treating an authentication failure as 0 runs is exactly how a release gate becomes a rubber stamp.",
        where: "RATCHET_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN, or a logged-in `gh` CLI (docs/cli.md §4.6)",
        what: "Export a token with contents:read, actions:read, checks:read, metadata:read, for example: export GH_TOKEN=<token>, or run `gh auth login`. Set RATCHET_NO_KEYRING=1 in CI so a missing token cannot fall back implicitly. Never commit a token or print it in a workflow log.",
        how: verify,
      };

    case "gate.token_invalid":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "A token with control characters or quotes cannot be sent safely in an HTTP header; the adapter refuses rather than silently losing the credential.",
        where: "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN",
        what: "Re-export the token as a single line with no quotes, spaces, or newlines; use the raw token value only.",
        how: verify,
      };

    case "gate.unauthorized":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "GitHub rejected the credential, so the gate read 0 runs; an empty read must never become a green verdict.",
        where: `the token used for https://github.com/${context.repo}`,
        what: `Replace it with a valid token that can read ${context.repo}; confirm with gh auth status or a fresh fine-grained token.`,
        how: `gh api repos/${context.repo} --jq .full_name`,
      };

    case "gate.forbidden":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "Reading workflow runs needs actions:read and contents:read; a 403 read as “no runs” would pass an untested SHA.",
        where: `token scopes for https://github.com/${context.repo} (Settings → Developer settings → tokens)`,
        what: `Grant contents:read, actions:read, checks:read, metadata:read; for fine-grained tokens, select ${context.repo} explicitly.`,
        how: `gh api repos/${context.repo}/actions/workflows --jq '.total_count'`,
      };

    case "gate.rate_limited":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "The gate could not read the run list; this command makes 0 automatic retries, because a retry storm burns the remaining quota without producing evidence.",
        where: `GET /repos/${context.repo}/actions/workflows (rate-limit headers)`,
        what: `Wait until ${result.problem?.resetAt ?? (result.problem?.retryAfterSeconds ? `${result.problem.retryAfterSeconds}s from now` : "the reset window")}, then re-run; or use a token with a higher limit.`,
        how: "gh api rate_limit --jq '.resources.core'",
      };

    case "gate.not_found":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "The repository, workflow, pull request, tag, or commit named by the command does not exist or is not visible to this token; a 404 must not be read as “nothing to check”.",
        where: `${repoUrl} or the API path in the message`,
        what: `Check --repo, ${context.defaultBranch}, the workflow name, and the token's access to ${context.repo}; then re-run.`,
        how: `gh api repos/${context.repo} --jq .full_name`,
      };

    case "gate.network": {
      const detail =
        result.message.startsWith("cannot reach api.github.com") || result.message.startsWith("GitHub request timed out")
          ? result.message
          : `cannot reach api.github.com: ${result.message}`;
      return {
        code: result.code,
        message: clip(detail, 120),
        why: "The exact-SHA rule needs 1 live GitHub API read; a network failure leaves 0 evidence, and unknown is never green.",
        where: "HTTPS transport (Bun fetch) → https://api.github.com",
        what: "Check DNS, proxy, and egress from this machine, then re-run; do not tag while the gate cannot read evidence.",
        how: verify,
      };
    }

    case "gate.evidence_ambiguous":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "The run or workflow list cannot be classified deterministically; picking 1 of 2+ candidates would be a guess, and a guess is not evidence.",
        where: `https://github.com/${context.repo}/actions?query=workflow%3A${workflow}`,
        what: "Narrow the query with --workflow/--event, rename the duplicate workflow, or inspect the runs manually; tag only after the evidence is unique.",
        how: `gh api "repos/${context.repo}/actions/runs?head_sha=${result.sha}" --jq '.total_count'`,
      };

    case "gate.pr_missing":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "PR runs can be associated with a merge commit; without the PR number the gate could accept a run that never tested the PR head.",
        where: "gate verify --pr",
        what: "Pass the pull request number that owns the head SHA.",
        how: `ratchet gate verify --sha ${context.sha} --event pull_request --pr ${context.pr ?? "<number>"}`,
      };

    case "gate.bad_tag":
      return {
        code: result.code,
        message: clip(result.message, 120),
        why: "A tag that does not follow the release pattern cannot be matched by the release workflow or audited later.",
        where: "gate verify --tag (ratchet.yaml gate.release_tag_pattern)",
        what: "Use a tag like v0.1.0 or v0.1.0-rc.1.",
        how: "ratchet gate verify --sha <40-hex> --tag v0.1.0",
      };

    default:
      return {
        code: result.code,
        message: clip(result.problem?.message ?? result.message, 120),
        why: "GitHub returned an unexpected response or invalid JSON; the gate has 0 proof of the predicate, so it fails closed.",
        where: "https://www.githubstatus.com/ and the API path in the message",
        what: "Retry after GitHub recovers; if it repeats, include the message and run id in an issue. Do not tag while the gate is failing.",
        how: verify,
      };
  }
}
