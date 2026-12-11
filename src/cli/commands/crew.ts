import { loadConfig, type RatchetConfig } from "../../config";
import { findGitRoot } from "../../config/git";
import { CrewError, serializeYaml } from "../../crew/model";
import { claimTask, planTask, release, status, verifyTask } from "../../crew/tasks";
import { error, result } from "../output";
import type { Command } from "../args";
import type { CommandResult, GlobalOptions } from "../types";

type CrewPlan = Extract<Command, { kind: "crew-plan" }>;
type CrewClaim = Extract<Command, { kind: "crew-claim" }>;
type CrewRelease = Extract<Command, { kind: "crew-release" }>;
type CrewVerify = Extract<Command, { kind: "crew-verify" }>;

function failure(command: string, exitCode: 2 | 3 | 4 | 5 | 6, caught: CrewError): CommandResult {
  const how =
    caught.code.startsWith("crew.lease")
      ? "ratchet crew status"
      : caught.code === "crew.task_exists"
        ? `ratchet crew plan ${caught.message.match(/docs\/crew\/tasks\/([a-z0-9-]+)\.yaml/)?.[1] ?? "<id>"} --force`
        : caught.code === "crew.worktree_exists"
          ? "pick another --worktree path or remove the stale worktree"
          : "ratchet crew status";
  return result(command, exitCode, caught.message, { code: caught.code }, [
    error(
      caught.code,
      caught.message,
      "crew state is the only record of who owns which files; guessing would let two workers edit the same scope.",
      caught.code.startsWith("crew.lease") ? "the lease refs under refs/ratchet/lease/" : "docs/crew/",
      how,
      "ratchet crew status --json",
    ),
  ]);
}

function context(global: GlobalOptions): { root: string; config: RatchetConfig } | CommandResult {
  const root = findGitRoot(process.cwd());
  if (root === null) {
    return result("crew", 3, "not inside a git repository", { code: "crew.git_missing" }, [
      error("crew.git_missing", "not inside a git repository", "crew worktrees and leases are git state.", process.cwd(), "run from a repository checkout.", "git rev-parse --show-toplevel"),
    ]);
  }
  try {
    return { root, config: loadConfig(root, global.config ?? undefined) };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return result("crew", 2, message, { code: "crew.config" }, [
      error("crew.config", message, "an unreadable config chooses the wrong default branch and task paths.", `${root}/ratchet.yaml`, "fix ratchet.yaml or pass --config.", "ratchet doctor --offline"),
    ]);
  }
}

function isFailure(value: unknown): value is CommandResult {
  return typeof value === "object" && value !== null && "exitCode" in value;
}

function exitFor(caught: CrewError): 2 | 3 | 4 | 6 {
  if (caught.code === "crew.lease_held" || caught.code === "crew.lease_conflict" || caught.code === "crew.lease_not_owner" || caught.code === "crew.branch_exists" || caught.code === "crew.worktree_exists" || caught.code === "crew.task_exists") return 6;
  if (caught.code === "crew.task_id" || caught.code === "crew.title" || caught.code === "crew.done" || caught.code === "crew.scope" || caught.code === "crew.depends_on" || caught.code === "crew.owner" || caught.code === "crew.ttl") return 2;
  if (caught.code === "crew.task_missing" || caught.code === "crew.schema" || caught.code === "crew.lease_corrupt" || caught.code === "crew.run_missing" || caught.code === "crew.worktree_missing") return 3;
  return 4;
}

async function runPlan(command: CrewPlan, global: GlobalOptions): Promise<CommandResult> {
  const ctx = context(global);
  if (isFailure(ctx)) return ctx;
  try {
    const planned = planTask(ctx.root, command);
    const yaml = serializeYaml(planned.task);
    return result("crew plan", 0, `planned ${planned.task.id}`, { task: planned.task, path: planned.path, yaml }, [], command.dryRun ? [] : [`ratchet crew claim ${planned.task.id} --owner <thread>`], command.dryRun ? [yaml] : [`planned ${planned.path}`]);
  } catch (caught) {
    if (caught instanceof CrewError) return failure("crew plan", exitFor(caught), caught);
    throw caught;
  }
}

async function runClaim(command: CrewClaim, global: GlobalOptions): Promise<CommandResult> {
  const ctx = context(global);
  if (isFailure(ctx)) return ctx;
  try {
    const claimed = claimTask(ctx.root, ctx.config, command);
    return result(
      "crew claim",
      0,
      `claimed ${claimed.task.id} on ${claimed.branch}`,
      { task: claimed.task, worktree: claimed.worktree, branch: claimed.branch, leases: claimed.leases },
      [],
      [`cd ${claimed.worktree}`, `ratchet crew verify ${claimed.task.id} --worktree ${claimed.worktree}`],
      [`claimed ${claimed.task.id}`, `  worktree ${claimed.worktree}`, `  branch   ${claimed.branch}`, ...claimed.leases.map((record) => `  lease    ${record.lease.scope} generation ${record.lease.generation}`)],
    );
  } catch (caught) {
    if (caught instanceof CrewError) return failure("crew claim", exitFor(caught), caught);
    throw caught;
  }
}

async function runVerify(command: CrewVerify, global: GlobalOptions): Promise<CommandResult> {
  const ctx = context(global);
  if (isFailure(ctx)) return ctx;
  try {
    const verified = verifyTask(ctx.root, ctx.config, command);
    const failed = verified.run.commands.filter((item) => item.exit_code !== 0);
    const exitCode = verified.run.verified === "failed" ? 4 : 0;
    return result(
      "crew verify",
      exitCode,
      failed.length === 0 ? `verified ${verified.task.id} (${verified.run.verified})` : `verified ${verified.task.id}: ${failed.length} command(s) failed`,
      { task: verified.task, run: verified.run, path: verified.path },
      failed.slice(0, 5).map((item) =>
        error(
          "crew.command_failed",
          `done_when command exited ${item.exit_code}: ${item.command}`,
          "a task is not done when its own acceptance command fails.",
          verified.path,
          "fix the command or the implementation; do not edit done_when to hide the failure.",
          item.command,
        ),
      ),
      [`ratchet crew verify ${verified.task.id} --worktree ${verified.run.worktree}`, `git -C ${verified.run.worktree} diff --check`],
      [`verified ${verified.task.id}`, `  head     ${verified.run.head}`, `  evidence ${verified.path}`, `  mode     ${verified.run.verified}`, ...verified.run.commands.map((item) => `  ${item.exit_code === 0 ? "ok" : "FAIL"} ${item.command}`)],
    );
  } catch (caught) {
    if (caught instanceof CrewError) return failure("crew verify", exitFor(caught), caught);
    throw caught;
  }
}

async function runRelease(command: CrewRelease, global: GlobalOptions): Promise<CommandResult> {
  const ctx = context(global);
  if (isFailure(ctx)) return ctx;
  try {
    const released = release(ctx.root, command.id, command.owner, command.force);
    return result("crew release", 0, `released ${released.leases.length} lease(s) for ${released.task.id}`, { task: released.task, leases: released.leases }, [], [], released.leases.map((lease) => `released ${lease.scope}`));
  } catch (caught) {
    if (caught instanceof CrewError) return failure("crew release", exitFor(caught), caught);
    throw caught;
  }
}

async function runStatus(global: GlobalOptions): Promise<CommandResult> {
  const ctx = context(global);
  if (isFailure(ctx)) return ctx;
  try {
    const values = status(ctx.root);
    const human = values.length === 0 ? ["no crew tasks"] : values.flatMap((entry) => [
      `${entry.task.id}  ${entry.task.status}`,
      `  ${entry.task.title}`,
      `  scope ${entry.task.scope.join(", ")}`,
      ...entry.leases.map((record) => `  lease ${record.lease.scope} ${record.lease.owner} generation ${record.lease.generation} until ${record.lease.expires_at}`),
      ...(entry.run === null ? [] : [`  run ${entry.run.verified} at ${entry.run.head}`]),
    ]);
    return result("crew status", 0, `${values.length} task(s)`, { tasks: values }, [], [`ratchet crew plan <id>`], human);
  } catch (caught) {
    if (caught instanceof CrewError) return failure("crew status", exitFor(caught), caught);
    throw caught;
  }
}

export async function runCrew(command: Command, global: GlobalOptions): Promise<CommandResult> {
  switch (command.kind) {
    case "crew-plan":
      return runPlan(command, global);
    case "crew-claim":
      return runClaim(command, global);
    case "crew-verify":
      return runVerify(command, global);
    case "crew-release":
      return runRelease(command, global);
    case "crew-status":
      return runStatus(global);
    default:
      throw new Error(`not a crew command: ${command.kind}`);
  }
}
