import { loadConfig } from "../../config";
import { findGitRoot } from "../../config/git";
import { signBody } from "../../review/body";
import { defaultReviewClient, ReviewClientError, type ReviewClient } from "../../review/github";
import { mergeConditions, signConditions } from "../../review/policy";
import { error, result } from "../output";
import type { Command } from "../args";
import type { GlobalOptions } from "../types";
import type { CommandResult } from "../types";

type ReviewSignCommand = Extract<Command, { kind: "review-sign" }>;
type MergeCommand = Extract<Command, { kind: "merge" }>;

function failure(command: string, exitCode: 4 | 5 | 2 | 6, code: string, message: string, what: string, how: string): CommandResult {
  return result(command, exitCode, message, {}, [
    error(code, message, "An unreviewed or unverified merge is exactly the failure this command exists to prevent; 1 skipped check makes the review a ceremony.", "the pull request named in the command", what, how),
  ]);
}

function repoFor(global: GlobalOptions): { root: string; repo: string; defaultBranch: string } | CommandResult {
  const root = findGitRoot(process.cwd()) ?? process.cwd();
  let config;
  try {
    config = loadConfig(root, global.config ?? undefined);
  } catch (caught) {
    return failure("review", 2, "review.config", caught instanceof Error ? caught.message : String(caught), "Fix ratchet.yaml or pass --config.", "ratchet doctor --offline");
  }
  return { root, repo: global.repo ?? config.repo, defaultBranch: config.default_branch };
}

function isFailure(value: unknown): value is CommandResult {
  return typeof value === "object" && value !== null && "exitCode" in value;
}

export async function runReviewSign(command: ReviewSignCommand, global: GlobalOptions, client: ReviewClient = defaultReviewClient): Promise<CommandResult> {
  const commandName = "review sign";
  const context = repoFor(global);
  if (isFailure(context)) return context;
  if (!/^[0-9a-f]{40}$/.test(command.head)) {
    return failure(commandName, 2, "review.head", "--head must be a full 40-character lowercase SHA", "Pass the exact PR head you reviewed.", "gh pr view <n> --json headRefOid -q .headRefOid");
  }
  if (!/^[A-Z][A-Z0-9]*-[0-9]{1,6}$/.test(command.by)) {
    return failure(commandName, 2, "review.thread", "--by must be a thread code such as MAGP-22", "Use the reviewing thread's own code, not the author's.", "ratchet review sign --pr <n> --head <sha> --by <thread> --ran '<commands>'");
  }
  if (command.ran.trim().length === 0) {
    return failure(commandName, 2, "review.ran", "--ran must name the commands the reviewer actually ran", "A review that does not say what it checked cannot be audited.", "ratchet review sign ... --ran 'bun test; ratchet gate verify --sha <sha>'");
  }
  try {
    const pull = await client.pull(context.repo, command.pr);
    const checks = await client.checks(context.repo, command.pr);
    const missing = signConditions(pull, checks, command.head, command.by);
    if (missing.length > 0) {
      return result(commandName, 4, `cannot sign PR #${command.pr}: ${missing[0]}`, { missing }, [], [], [`PR #${command.pr} (${context.repo})`, ...missing.map((item) => `missing: ${item}`)]);
    }
    const body = signBody(pull.body, {
      head: command.head,
      by: command.by,
      ran: command.ran,
      broke: command.broke,
      notTried: command.notTried,
    });
    await client.updateBody(context.repo, command.pr, body);
    const human = [
      `review signed: ${context.repo}#${command.pr}`,
      `  Reviewed-head: ${command.head}`,
      `  Reviewed-by: ${command.by}`,
      `  Ran: ${command.ran.split("\n")[0]}`,
      "  ledger promotion must use review_basis: agent and verified_by: '<thread> + what it checked'",
    ];
    return result(commandName, 0, `signed ${context.repo}#${command.pr} at ${command.head.slice(0, 7)} by ${command.by}`, {
      repo: context.repo,
      pr: command.pr,
      head: command.head,
      reviewed_by: command.by,
    }, [], [], human);
  } catch (caught) {
    if (caught instanceof ReviewClientError) return failure(commandName, 5, "review.github", caught.message, "Check `gh auth status` and the token's repo scope, then retry.", "gh auth status");
    throw caught;
  }
}

export async function runMerge(command: MergeCommand, global: GlobalOptions, client: ReviewClient = defaultReviewClient): Promise<CommandResult> {
  const commandName = "merge";
  const context = repoFor(global);
  if (isFailure(context)) return context;
  try {
    const pull = await client.pull(context.repo, command.pr);
    const checks = await client.checks(context.repo, command.pr);
    const missing = mergeConditions(pull, checks, context.defaultBranch);
    if (missing.length > 0) {
      return result(commandName, 4, `refusing to merge ${context.repo}#${command.pr}: ${missing[0]}`, { missing, head: pull.head }, [], [], [`PR #${context.repo}#${command.pr}`, ...missing.map((item) => `blocked: ${item}`)]);
    }
    if (command.dryRun) {
      return result(commandName, 0, `mergeable: ${context.repo}#${command.pr} at ${pull.head.slice(0, 7)}`, { repo: context.repo, pr: command.pr, head: pull.head }, [], []);
    }
    const output = await client.merge(context.repo, command.pr, pull.head);
    return result(commandName, 0, `merged ${context.repo}#${command.pr} at ${pull.head.slice(0, 7)}`, { repo: context.repo, pr: command.pr, head: pull.head, output }, [], []);
  } catch (caught) {
    if (caught instanceof ReviewClientError) return failure(commandName, 5, "merge.github", caught.message, "Check `gh auth status`, the branch protection rules, and the PR state, then retry.", "gh auth status");
    throw caught;
  }
}
