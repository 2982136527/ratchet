export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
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
