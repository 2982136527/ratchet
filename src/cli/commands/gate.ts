import { loadConfig, ConfigError } from "../../config";
import { locateGitRoot } from "../../config/git";
import {
  badShaResult,
  createFetchTransport,
  createGitHubEvidence,
  exitCodeFor,
  failureFor,
  normalizeFullSha,
  problemFrom,
  resolveGitHubToken,
  runGate,
  type FailureContext,
  type GateFailure,
  type GateProblem,
  type GateRunInput,
  type GateRunResult,
} from "../../gate";
import type { CommandResult, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";

type GateCommand = Extract<Command, { kind: "gate-verify" }>;

export async function runGateVerify(command: GateCommand, global: GlobalOptions): Promise<CommandResult> {
  const cwd = process.cwd();
  const located = locateGitRoot(cwd);
  const root = located.root ?? cwd;

  let config;
  try {
    config = loadConfig(root, global.config ?? undefined);
  } catch (caught) {
    if (caught instanceof ConfigError) {
      const what = located.missing
        ? "Install git and put it on PATH (the gate uses it to find the repository root), or pass --no-require-ancestor; then run `ratchet init` or fix the reported field."
        : "Run `ratchet init` or fix the reported field; unknown keys are rejected on purpose.";
      return result("gate verify", 3, caught.message, { root }, [
        error(
          "gate.config",
          caught.message,
          "The gate cannot know which repository, workflows, or default branch to check; guessing would make the verdict meaningless.",
          `${root}/ratchet.yaml`,
          what,
          "ratchet init --dry-run",
        ),
      ]);
    }
    throw caught;
  }

  const repo = global.repo ?? config.repo;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return result("gate verify", 2, `invalid repository: ${repo}`, {}, [
      error(
        "usage.repo",
        `--repo must be owner/name (got ${repo})`,
        "A malformed repository cannot be queried, and an empty result must not look like a green one.",
        "--repo global option or ratchet.yaml",
        "Pass owner/name, for example 2982136527/ratchet.",
        "ratchet gate verify --sha <40-hex> --repo owner/name",
      ),
    ]);
  }

  if (command.event === "pull_request" && command.pr === null) {
    return result("gate verify", 2, "--pr is required for --event=pull_request", { repo }, [
      error(
        "gate.pr_missing",
        "--event=pull_request requires --pr <number>",
        "PR runs can be associated with a merge commit; without the PR number the gate could accept a run that never tested the PR head.",
        "gate verify --pr",
        "Pass the pull request number that owns the head SHA.",
        "ratchet gate verify --sha <40-hex> --event pull_request --pr 123",
      ),
    ]);
  }

  if (command.event !== "pull_request" && command.pr !== null) {
    return result("gate verify", 2, "--pr is only valid with --event=pull_request", { repo }, [
      error(
        "usage.conflict",
        "--pr is only valid with --event=pull_request",
        "Mixing a PR number into a push check makes the evidence source ambiguous.",
        "gate verify --event / --pr",
        "Drop --pr, or set --event pull_request.",
        "ratchet gate verify --sha <40-hex>",
      ),
    ]);
  }

  const tagPattern = new RegExp(config.gate.release_tag_pattern);
  if (command.tag !== null && !tagPattern.test(command.tag)) {
    return result("gate verify", 4, `invalid tag: ${command.tag}`, { repo }, [
      error(
        "gate.bad_tag",
        `tag ${command.tag} does not match ${config.gate.release_tag_pattern}`,
        "A tag that does not follow the release pattern cannot be matched by the release workflow or audited later.",
        "gate verify --tag",
        "Use a tag like v0.1.0 or v0.1.0-rc.1.",
        "ratchet gate verify --sha <40-hex> --tag v0.1.0",
      ),
    ]);
  }

  const workflows = command.workflows.length > 0 ? command.workflows : config.gate.required_workflows;
  const defaultBranch = config.default_branch;
  const branch = command.branch ?? defaultBranch;
  const requireAncestor = command.requireAncestor ?? config.gate.require_ancestor;
  const context: FailureContext = {
    repo,
    sha: command.sha,
    workflows,
    event: command.event,
    branch,
    defaultBranch,
    tag: command.tag,
    pr: command.pr,
  };

  const normalized = normalizeFullSha(command.sha);
  if (normalized === null) {
    return finish(
      { ...badShaResult(command.sha), workflows: [], tag: { checked: false } },
      context,
      command,
      repo,
      branch,
      requireAncestor,
    );
  }

  if (located.missing && requireAncestor) {
    const problem: GateProblem = {
      code: "gate.git_missing",
      message: "git is required to locate the repository; install git or pass --no-require-ancestor",
    };
    return finish(
      {
        status: "unknown",
        code: problem.code,
        sha: normalized,
        message: problem.message,
        problem,
        workflows: [],
        tag: command.tag === null ? { checked: false } : { checked: false, name: command.tag },
      },
      context,
      command,
      repo,
      branch,
      requireAncestor,
    );
  }

  let token: { token: string; source: string } | null = null;
  let tokenProblem: GateProblem | null = null;
  try {
    token = resolveGitHubToken();
  } catch (caught) {
    tokenProblem = problemFrom(caught);
  }

  if (token === null) {
    const problem: GateProblem = tokenProblem ?? {
      code: "gate.token_missing",
      message: "no GitHub token: the env vars are unset and `gh auth token` returned nothing",
    };
    return finish(
      {
        status: "unknown",
        code: problem.code,
        sha: normalized,
        message: problem.message,
        problem,
        workflows: [],
        tag: command.tag === null ? { checked: false } : { checked: false, name: command.tag },
      },
      context,
      command,
      repo,
      branch,
      requireAncestor,
    );
  }

  const evidence = createGitHubEvidence({
    repo,
    token: token.token,
    transport: createFetchTransport(),
  });

  const input: GateRunInput = {
    sha: normalized,
    requireAncestor,
    defaultBranch,
    workflows,
    repo,
    event: command.event,
    pr: command.pr,
    branch,
    tag: command.tag,
  };

  return finish(await runGate(input, evidence), context, command, repo, branch, requireAncestor);
}

function finish(
  outcome: GateRunResult,
  context: FailureContext,
  command: GateCommand,
  repo: string,
  branch: string,
  requireAncestor: boolean,
): CommandResult {
  const exitCode = exitCodeFor(outcome);
  const data = buildData(outcome, command, repo, branch, requireAncestor);
  const human = buildHuman(outcome, repo);

  if (outcome.status === "green") {
    return result("gate verify", 0, `release-green: ${repo}@${outcome.sha}`, data, [], [], human);
  }

  const failure = failureFor(outcome, context);
  return result(
    "gate verify",
    exitCode,
    `${verdictName(outcome)}: ${repo}@${outcome.sha}`,
    data,
    [toCliError(failure)],
    [verifyCommand(outcome.sha, command)],
    human,
  );
}

function toCliError(failure: GateFailure): ReturnType<typeof error> {
  return error(failure.code, failure.message, failure.why, failure.where, failure.what, failure.how);
}

function verdictName(outcome: GateRunResult): string {
  if (outcome.status === "green") return "green";
  if (outcome.status === "not_green") return "not_green";
  if (outcome.status === "not_ancestor") return "not_ancestor";
  if (outcome.status === "invalid") return "invalid";
  return outcome.code.replace(/^gate\./, "");
}

function buildData(
  outcome: GateRunResult,
  command: GateCommand,
  repo: string,
  branch: string,
  requireAncestor: boolean,
): Record<string, unknown> {
  const ancestorOk = outcome.ancestor ?? null;
  const ancestorStatus =
    ancestorOk === true ? (outcome.aheadBy === 0 ? "identical" : "ahead") : ancestorOk === false ? "not_ancestor" : "unknown";

  return {
    repo,
    sha: outcome.sha,
    event: command.event,
    branch,
    verdict: verdictName(outcome),
    reason_code: outcome.code,
    workflows: outcome.workflows.map((workflow) => {
      const item: Record<string, unknown> = {
        name: workflow.name,
        workflow_id: workflow.workflowId === 0 ? null : workflow.workflowId,
        path: workflow.path.length === 0 ? null : workflow.path,
        green: workflow.green,
      };
      if (workflow.run) {
        item.run_id = workflow.run.runId ?? null;
        item.run_attempt = workflow.run.runAttempt ?? null;
        item.status = workflow.run.status ?? null;
        item.conclusion = workflow.run.conclusion ?? null;
        item.event = workflow.run.event ?? null;
        item.head_branch = workflow.run.headBranch ?? null;
        item.head_sha = workflow.run.headSha ?? null;
        item.completed_at = workflow.run.completedAt ?? null;
        item.url = workflow.run.url;
      } else {
        item.detail = workflow.detail ?? null;
        item.candidates = (workflow.candidates ?? []).map((candidate) => ({
          run_id: candidate.runId,
          run_attempt: candidate.runAttempt,
          status: candidate.status,
          conclusion: candidate.conclusion,
          event: candidate.event,
          head_branch: candidate.headBranch,
          url: candidate.url,
        }));
      }
      return item;
    }),
    ancestor: {
      checked: requireAncestor,
      ok: ancestorOk,
      status: ancestorStatus,
      ahead_by: outcome.aheadBy ?? null,
      behind_by: outcome.behindBy ?? null,
      detail: outcome.ancestorDetail ?? null,
    },
    tag:
      command.tag === null
        ? { checked: false }
        : {
            checked: outcome.tag.checked,
            name: command.tag,
            valid_format: true,
            exists: outcome.tag.exists ?? null,
            release_exists: outcome.tag.releaseExists ?? null,
          },
    evidence_complete: outcome.status !== "unknown",
  };
}

function buildHuman(outcome: GateRunResult, repo: string): string[] {
  const lines: string[] = [];
  lines.push(`${outcome.status === "green" ? "release-green ok" : "release-green FAILED"}  ${repo}@${outcome.sha}`);
  for (const workflow of outcome.workflows) {
    if (workflow.run) {
      lines.push(
        `  ${workflow.name.padEnd(16)} ${workflow.run.status ?? "?"}/${workflow.run.conclusion ?? "?"}  ${workflow.run.event ?? "?"}/${workflow.run.headBranch ?? "-"}  ${workflow.run.url}`,
      );
    } else {
      const label = workflow.green === false ? "MISSING" : "unknown";
      lines.push(`  ${workflow.name.padEnd(16)} ${label}${workflow.detail ? `  ${workflow.detail}` : ""}`);
    }
  }
  if (outcome.ancestor === true) {
    lines.push(`  ${"ancestor".padEnd(16)} ok  ${outcome.ancestorDetail ?? ""}`.trimEnd());
  } else if (outcome.ancestor === false) {
    lines.push(`  ${"ancestor".padEnd(16)} NOT ANCESTOR  ${outcome.ancestorDetail ?? ""}`.trimEnd());
  }
  if (outcome.tag.checked) {
    const state = outcome.tag.exists ? "EXISTS" : outcome.tag.releaseExists ? "Release EXISTS" : "absent";
    lines.push(`  ${`tag ${outcome.tag.name ?? ""}`.padEnd(16)} ${state}`);
  }
  return lines;
}

function verifyCommand(sha: string, command: GateCommand): string {
  let value = `ratchet gate verify --sha ${sha}`;
  if (command.event !== "push") value += ` --event ${command.event}`;
  if (command.event === "pull_request" && command.pr !== null) value += ` --pr ${command.pr}`;
  for (const workflow of command.workflows) value += ` --workflow ${workflow}`;
  if (command.branch !== null) value += ` --branch ${command.branch}`;
  if (command.tag !== null) value += ` --tag ${command.tag}`;
  if (command.requireAncestor === false) value += " --no-require-ancestor";
  return value;
}
