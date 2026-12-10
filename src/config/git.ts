export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface GitRootLookup {
  root: string | null;
  missing: boolean;
}

export function runGit(cwd: string, args: string[]): GitResult {
  const result = Bun.spawnSync({
    cmd: ["git", ...args],
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
}

function isMissingExecutable(caught: unknown): boolean {
  return typeof caught === "object" && caught !== null && (caught as { code?: unknown }).code === "ENOENT";
}

export function locateGitRoot(start: string): GitRootLookup {
  try {
    const result = Bun.spawnSync({
      cmd: ["git", "rev-parse", "--show-toplevel"],
      cwd: start,
      stdout: "pipe",
      stderr: "pipe",
    });
    const root = result.exitCode === 0 ? result.stdout.toString().trim() : "";
    return { root: root.length > 0 ? root : null, missing: false };
  } catch (caught) {
    if (!isMissingExecutable(caught)) throw caught;
    return { root: null, missing: true };
  }
}

export function findGitRoot(start: string): string | null {
  const result = runGit(start, ["rev-parse", "--show-toplevel"]);
  return result.ok && result.stdout.length > 0 ? result.stdout : null;
}

export function currentBranch(root: string): string | null {
  const result = runGit(root, ["symbolic-ref", "--short", "HEAD"]);
  return result.ok && result.stdout.length > 0 ? result.stdout : null;
}

export function defaultRemoteBranch(root: string): string | null {
  const result = runGit(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (!result.ok || result.stdout.length === 0) return null;
  return result.stdout.replace(/^origin\//, "");
}

export function detectGitHubRepo(root: string): string | null {
  const result = runGit(root, ["remote", "get-url", "origin"]);
  if (!result.ok) return null;
  const match = result.stdout.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}
