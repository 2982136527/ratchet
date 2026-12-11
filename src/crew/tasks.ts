import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { RatchetConfig } from "../config";
import { runGit } from "../config/git";
import { spawnSync } from "../runtime";
import { LeaseStore, type LeaseRecord } from "./lease";
import { clearClaimState, loadClaimedRun, readClaimState, writeClaimState } from "./state";
import {
  CREW_DIR,
  CrewError,
  loadRun,
  loadTask,
  TASK_ID,
  taskPath,
  THREAD_CODE,
  validateScope,
  writeRun,
  writeTask,
  type CrewRun,
  type CrewTask,
} from "./model";

export interface PlanInput {
  id: string;
  title: string;
  issue: number | null;
  done: string[];
  scope: string[];
  outOfScope: string[];
  dependsOn: string[];
  force: boolean;
  dryRun?: boolean;
}

export interface ClaimInput {
  id: string;
  owner: string;
  base: string | null;
  worktree: string | null;
  ttlMinutes: number;
}

export interface VerifyInput {
  id: string;
  worktree: string | null;
  noRun: boolean;
  timeoutMs: number;
}

export function planTask(root: string, input: PlanInput, now = new Date()): { task: CrewTask; path: string } {
  if (!TASK_ID.test(input.id)) throw new CrewError("crew.task_id", `task id must match ${TASK_ID}`);
  if (input.title.trim().length === 0) throw new CrewError("crew.title", "--title must not be empty");
  if (input.done.length === 0) throw new CrewError("crew.done", "at least one --done command is required");
  if (input.scope.length === 0) throw new CrewError("crew.scope", "at least one --scope is required");
  for (const scope of input.scope) validateScope(scope, "--scope");
  for (const dep of input.dependsOn) if (!TASK_ID.test(dep)) throw new CrewError("crew.depends_on", `${dep} is not a task id`);
  const path = taskPath(root, input.id);
  if (existsSync(path) && !input.force) throw new CrewError("crew.task_exists", `${path} already exists; pass --force to replace it`);
  const done = input.done.map((value) => value.trim()).filter((value) => value.length > 0);
  if (done.length === 0) throw new CrewError("crew.done", "at least one non-empty --done command is required");
  const task: CrewTask = {
    schema_version: 1,
    id: input.id,
    title: input.title.trim(),
    issue: input.issue,
    status: "planned",
    done_when: done,
    scope: input.scope.map((value) => value.trim()),
    out_of_scope: input.outOfScope.map((value) => value.trim()).filter((value) => value.length > 0),
    depends_on: input.dependsOn,
    created_at: now.toISOString(),
  };
  if (input.dryRun !== true) writeTask(root, task);
  return { task, path };
}

function ensureThread(owner: string): void {
  if (!THREAD_CODE.test(owner)) throw new CrewError("crew.owner", `--owner must be a thread code such as MAGP-22 (got ${owner})`);
}

function ensureBranchFree(root: string, branch: string): void {
  const found = runGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (found.ok && found.stdout.length > 0) throw new CrewError("crew.branch_exists", `branch ${branch} already exists`);
}

function baseSha(root: string, base: string): string {
  const found = runGit(root, ["rev-parse", "--verify", base]);
  if (!found.ok || !/^[0-9a-f]{40}$/.test(found.stdout)) throw new CrewError("crew.base", `base ref ${base} is not a readable commit`);
  return found.stdout;
}

export function claimTask(root: string, config: RatchetConfig, input: ClaimInput): { task: CrewTask; worktree: string; branch: string; leases: LeaseRecord[] } {
  ensureThread(input.owner);
  if (!Number.isFinite(input.ttlMinutes) || input.ttlMinutes < 1) throw new CrewError("crew.ttl", "--ttl must be at least 1 minute");
  const task = loadTask(root, input.id);
  if (task.status !== "planned" && task.status !== "claimed") throw new CrewError("crew.task_state", `task ${task.id} is ${task.status}; only planned/claimed tasks can be claimed`);
  const base = input.base ?? config.default_branch;
  const head = baseSha(root, base);
  const branch = `crew/${task.id}`;
  ensureBranchFree(root, branch);
  const worktree = resolve(root, input.worktree ?? join("..", `${basename(root)}-${task.id}`));
  if (existsSync(worktree)) throw new CrewError("crew.worktree_exists", `worktree path ${worktree} already exists`);
  if (worktree === root) throw new CrewError("crew.worktree", "worktree must differ from the main checkout");
  mkdirSync(dirname(worktree), { recursive: true });
  const leases = new LeaseStore(root).acquireMany(task.scope, input.owner, task.id, input.ttlMinutes * 60_000);
  try {
    const created = runGit(root, ["worktree", "add", "-b", branch, worktree, base]);
    if (!created.ok) throw new CrewError("crew.worktree", `git worktree add failed: ${created.stderr || created.stdout || "unknown error"}`);
    const run: CrewRun = {
      schema_version: 1,
      task: task.id,
      head,
      worktree,
      branch,
      owner: input.owner,
      verified: "claimed",
      verified_at: new Date().toISOString(),
      commands: [],
    };
    writeRun(worktree, run);
    writeClaimState(root, { schema_version: 1, task: task.id, worktree, branch, owner: input.owner, head });
    return { task, worktree, branch, leases: new LeaseStore(root).forTask(task.id) };
  } catch (caught) {
    try {
      new LeaseStore(root).releaseTask(task.id, input.owner, true);
    } catch {
      // The acquisition error is the one the caller needs.
    }
    throw caught;
  }
}

function replay(worktree: string, command: string, timeoutMs: number): CrewRun["commands"][number] {
  const started = Date.now();
  const result = spawnSync(["bash", "-lc", command], { cwd: worktree, timeout: timeoutMs });
  const tail = (value: Buffer): string => value.toString().slice(-2000);
  return {
    command,
    exit_code: result.exitCode,
    duration_ms: Date.now() - started,
    stdout_tail: tail(result.stdout),
    stderr_tail: tail(result.stderr),
  };
}

export function verifyTask(root: string, config: RatchetConfig, input: VerifyInput): { task: CrewTask; run: CrewRun; path: string } {
  const task = loadTask(root, input.id);
  const worktree = input.worktree === null ? worktreeFromRun(root, task.id) : resolve(root, input.worktree);
  const currentRun = loadRun(worktree, task.id);
  const head = runGit(worktree, ["rev-parse", "HEAD"]);
  if (!head.ok || !/^[0-9a-f]{40}$/.test(head.stdout)) throw new CrewError("crew.head", `cannot resolve HEAD in ${worktree}`);
  const base = runGit(worktree, ["merge-base", "--is-ancestor", config.default_branch, head.stdout]);
  if (!base.ok) throw new CrewError("crew.base", `${config.default_branch} is not an ancestor of ${head.stdout}; rebase the worker branch before verifying`);
  if (input.noRun) {
    if (currentRun.head !== head.stdout) throw new CrewError("crew.head", `run evidence is for ${currentRun.head}, but HEAD is ${head.stdout}`);
    if (currentRun.commands.length === 0 || currentRun.commands.some((command) => command.exit_code !== 0)) {
      throw new CrewError("crew.evidence", "--no-run needs a previous run with every command at exit 0");
    }
    const run: CrewRun = { ...currentRun, head: head.stdout, verified: "evidence-only", verified_at: new Date().toISOString() };
    const path = writeRun(worktree, run);
    return { task, run, path };
  }
  const commands = task.done_when.map((command) => replay(worktree, command, input.timeoutMs));
  const run: CrewRun = {
    schema_version: 1,
    task: task.id,
    head: head.stdout,
    worktree,
    branch: runGit(worktree, ["branch", "--show-current"]).stdout || currentRun.branch,
    owner: currentRun.owner,
    verified: commands.every((command) => command.exit_code === 0) ? "replay" : "failed",
    verified_at: new Date().toISOString(),
    commands,
  };
  const path = writeRun(worktree, run);
  return { task, run, path };
}

function worktreeFromRun(root: string, id: string): string {
  const state = readClaimState(root, id);
  if (state === null) throw new CrewError("crew.worktree_missing", `pass --worktree; no claim record exists for ${id}`);
  return state.worktree;
}

export interface StatusEntry {
  task: CrewTask;
  leases: LeaseRecord[];
  run: CrewRun | null;
}

export function status(root: string): StatusEntry[] {
  const dir = join(root, CREW_DIR, "tasks");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yaml"))
    .sort()
    .map((name) => {
      const task = loadTask(root, name.slice(0, -5));
      const leases = new LeaseStore(root).forTask(task.id);
      const run = loadClaimedRun(root, task.id);
      return { task, leases, run };
    });
}

export function release(root: string, id: string, owner: string, force: boolean, now = new Date()) {
  const task = loadTask(root, id);
  const leases = new LeaseStore(root, () => now.getTime()).releaseTask(task.id, owner, force);
  clearClaimState(root, task.id);
  return { task, leases };
}
