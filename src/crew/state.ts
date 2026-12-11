import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runGit } from "../config/git";
import { CrewError, loadRun, type CrewRun } from "./model";

export interface ClaimState {
  schema_version: 1;
  task: string;
  worktree: string;
  branch: string;
  owner: string;
  head: string;
}

function gitDir(root: string): string {
  const result = runGit(root, ["rev-parse", "--git-dir"]);
  if (!result.ok || result.stdout.length === 0) throw new CrewError("crew.git_missing", `cannot find the git directory for ${root}`);
  return resolve(root, result.stdout);
}

function pathFor(root: string, id: string): string {
  return join(gitDir(root), "ratchet", "crew", `${id}.json`);
}

export function writeClaimState(root: string, state: ClaimState): string {
  const path = pathFor(root, state.task);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state)}\n`);
  return path;
}

export function readClaimState(root: string, id: string): ClaimState | null {
  const path = pathFor(root, id);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ClaimState;
    if (parsed.schema_version !== 1 || parsed.task !== id || typeof parsed.worktree !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearClaimState(root: string, id: string): void {
  rmSync(pathFor(root, id), { force: true });
}

export function loadClaimedRun(root: string, id: string): CrewRun | null {
  const state = readClaimState(root, id);
  if (state === null) return null;
  try {
    return loadRun(state.worktree, id);
  } catch {
    return null;
  }
}
