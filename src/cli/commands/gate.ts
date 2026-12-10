import { loadConfig, ConfigError } from "../../config";
import { findGitRoot, runGit } from "../../config/git";
import { verifyExactSha, type CiLookup, type GateDeps, type GateResult } from "../../gate";
import type { CommandResult, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";

type GateCommand = Extract<Command, { kind: "gate-verify" }>;

export function runGateVerify(
  command: GateCommand,
  global: GlobalOptions,
): CommandResult {
  const cwd = process.cwd();
  const root = findGitRoot(cwd) ?? cwd;

  let config;
  try {
    config = loadConfig(root, global.config ?? undefined);
  } catch (caught) {
    if (caught instanceof ConfigError) {
      return result("gate verify", 3, caught.message, { root }, [
        error(
          "gate.config",
          caught.message,
          "The gate cannot know which repository, workflows, or default branch to check; guessing would make the verdict meaningless.",
          `${root}/ratchet.yaml`,
          "Run `ratchet init` or fix the reported field; unknown keys are rejected on purpose.",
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

  const localTag = command.tag === null
    ? false
    : runGit(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${command.tag}`]).ok;
  if (localTag && command.tag !== null) {
    return result("gate verify", 6, `tag already exists: ${command.tag}`, { repo }, [
      error(
        "gate.tag_exists",
        `tag ${command.tag} already exists locally`,
        "Moving or reusing a tag makes the release record unreproducible; a published tag must never be overwritten.",
        `refs/tags/${command.tag}`,
        "Pick the next patch version; do not delete or move the existing tag.",
        `git tag -l ${command.tag}`,
      ),
    ]);
  }

  const workflows =
    command.workflows.length > 0 ? command.workflows : config.gate.required_workflows;
  const branch = command.branch ?? config.default_branch;
  const requireAncestor = command.requireAncestor ?? config.gate.require_ancestor;

  const deps: GateDeps = {
    commitExists: (sha) => runGit(root, ["cat-file", "-e", `${sha}^{commit}`]).ok,
    isAncestorOf: (sha, ref) => {
      for (const candidate of [ref, `origin/${ref}`]) {
        const exists = runGit(root, ["rev-parse", "--verify", "--quiet", candidate]).ok;
        if (!exists) continue;
        return runGit(root, ["merge-base", "--is-ancestor", sha, candidate]).ok;
      }
      return null;
    },
    findGreenCi: (sha, workflow): CiLookup => ({
      state: "unknown",
      reason:
        `GitHub Actions evidence for \`${workflow}\` is not wired up in the bootstrap ` +
        `(looked for ${sha}; see src/cli/commands/gate.ts)`,
    }),
  };

  const verdict = verifyExactSha(
    {
      sha: command.sha,
      requireAncestor,
      defaultBranch: branch,
      workflows,
    },
    deps,
  );

  const exitCode = exitFor(verdict);
  const data = {
    repo,
    sha: verdict.sha,
    event: command.event,
    branch,
    verdict: verdictName(verdict),
    workflows: workflows.map((name) => {
      const run = verdict.runs?.find((item) => item.workflow === name);
      if (run) {
        return { name, green: true, status: "completed", conclusion: "success", url: run.runUrl };
      }
      if (verdict.workflow === name) {
        return {
          name,
          green: false,
          status: "unknown",
          conclusion: verdict.status === "not_green" ? "not success" : "unknown",
        };
      }
      return { name, green: null, status: "unknown", conclusion: "unknown" };
    }),
    ancestor: {
      checked: requireAncestor,
      ok: verdict.ancestor ?? null,
      status:
        verdict.ancestor === null || verdict.ancestor === undefined
          ? "unknown"
          : verdict.ancestor
            ? "ancestor"
            : "not_ancestor",
    },
    tag:
      command.tag === null
        ? { checked: false }
        : {
            checked: true,
            name: command.tag,
            valid_format: true,
            exists: false,
            release_exists: "unknown",
            note: "local tag check only; the GitHub adapter is not wired up",
          },
    evidence_complete: verdict.status === "green" || verdict.status === "not_green",
  };

  if (verdict.status === "green") {
    return result(
      "gate verify",
      0,
      `release-green: ${repo}@${verdict.sha}`,
      data,
      [],
      [],
    );
  }

  return result(
    "gate verify",
    exitCode,
    `${verdictName(verdict)}: ${repo}@${verdict.sha}`,
    data,
    [toCliError(verdict, repo, workflows, command)],
    [verifyCommand(verdict.sha)],
  );
}

function exitFor(verdict: GateResult): 2 | 4 | 5 {
  if (verdict.status === "invalid") return 2;
  if (verdict.status === "not_green" || verdict.status === "not_ancestor") return 4;
  return 5;
}

function verdictName(verdict: GateResult): string {
  if (verdict.status === "invalid") return "invalid";
  if (verdict.status === "green") return "green";
  if (verdict.status === "not_green") return "not_green";
  if (verdict.status === "not_ancestor") return "not_ancestor";
  return "unknown";
}

function verifyCommand(sha: string): string {
  return `ratchet gate verify --sha ${sha}`;
}

function toCliError(
  verdict: GateResult,
  repo: string,
  workflows: string[],
  command: GateCommand,
): ReturnType<typeof error> {
  if (verdict.code === "gate.bad_sha") {
    return error(
      "gate.bad_sha",
      verdict.message,
      "Short SHAs and branch names are ambiguous; a release must name the exact tree that was tested.",
      "gate verify --sha",
      "Pass the full 40-character commit SHA, lowercase or uppercase hex.",
      verifyCommand(verdict.sha),
    );
  }

  if (verdict.code === "gate.not_ancestor") {
    return error(
      "gate.not_ancestor",
      verdict.message,
      "A release must come from the default branch history; a commit on a side branch has not passed the branch's merge checks.",
      `${verdict.sha} vs the default branch`,
      "Merge or cherry-pick the change onto the default branch, then verify the resulting commit.",
      verifyCommand(verdict.sha),
    );
  }

  if (verdict.code === "gate.not_green") {
    return error(
      "gate.not_green",
      verdict.message,
      "The exact tree was not tested; a tag on this SHA would ship unverified code, and a later green commit is not evidence for this tree.",
      `GitHub Actions → ${verdict.workflow ?? workflows.join(", ")} → ${verdict.sha}`,
      "Produce a completed/success push run on the default branch for the exact SHA. Cancelled, skipped, neutral, and timed-out are not green.",
      verifyCommand(verdict.sha),
    );
  }

  return error(
    "gate.api_error",
    verdict.message,
    "The exact-SHA rule depends on a completed green run; guessing would turn the release gate into a rubber stamp.",
    "src/cli/commands/gate.ts (findGreenCi adapter); wire the GitHub API before using this as a release gate.",
    "Implement the GitHub evidence adapter, or attach the run URL from Actions manually. Do not tag based on local checks alone.",
    "bun test test/bootstrap.test.ts",
  );
}
