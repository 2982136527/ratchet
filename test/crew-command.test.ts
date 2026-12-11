import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { defaultConfig, serializeConfig } from "../src/config";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface Repo {
  dir: string;
  worktree: string;
}

function repo(): Repo {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-crew-"));
  dirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  const config = serializeConfig(defaultConfig("acme/app"));
  writeFileSync(join(dir, "ratchet.yaml"), config);
  const commit = Bun.spawnSync({
    cmd: ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-q", "-m", "init"],
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
  });
  if (commit.exitCode !== 0) throw new Error(`git commit failed: ${commit.stderr.toString()}`);
  return { dir, worktree: join(dirname(dir), `${basename(dir)}-wt`) };
}

function run(args: string[], cwd: string) {
  return Bun.spawnSync({ cmd: [process.execPath, cli, ...args], cwd, stdout: "pipe", stderr: "pipe" });
}

function output(result: ReturnType<typeof run>): { code: number; text: string } {
  return { code: result.exitCode, text: `${result.stdout.toString()}${result.stderr.toString()}` };
}

function cleanupWorktree(root: string, worktree: string): void {
  Bun.spawnSync({ cmd: ["git", "worktree", "remove", "--force", worktree], cwd: root });
}

test("plan writes a task; claim creates a worktree and lease; verify replays commands", () => {
  const fixture = repo();
  const plan = output(run(["crew", "plan", "demo", "--title", "Demo task", "--done", "true", "--scope", "src/**"], fixture.dir));
  expect(plan.code).toBe(0);
  expect(plan.text).toContain("planned");

  const claim = output(run(["crew", "claim", "demo", "--owner", "MAGP-22", "--worktree", fixture.worktree], fixture.dir));
  expect(claim.code).toBe(0);
  expect(claim.text).toContain("claimed demo");
  expect(existsSync(fixture.worktree)).toBe(true);
  expect(existsSync(join(fixture.worktree, "docs/crew/runs/demo.yaml"))).toBe(true);

  const status = output(run(["crew", "status", "--json"], fixture.dir));
  expect(status.code).toBe(0);
  const parsed = JSON.parse(status.text) as { data: { tasks: Array<{ task: { id: string }; leases: unknown[] }> } };
  expect(parsed.data.tasks[0]?.task.id).toBe("demo");
  expect(parsed.data.tasks[0]?.leases.length).toBe(1);

  const verify = output(run(["crew", "verify", "demo"], fixture.dir));
  expect(verify.code).toBe(0);
  expect(verify.text).toContain("verified demo");
  const runFile = readFileSync(join(fixture.worktree, "docs/crew/runs/demo.yaml"), "utf8");
  expect(runFile).toContain("verified: replay");
  expect(runFile).toContain("exit_code: 0");

  const evidence = output(run(["crew", "verify", "demo", "--no-run"], fixture.dir));
  expect(evidence.code).toBe(0);
  expect(readFileSync(join(fixture.worktree, "docs/crew/runs/demo.yaml"), "utf8")).toContain("verified: evidence-only");

  const release = output(run(["crew", "release", "demo", "--owner", "MAGP-22"], fixture.dir));
  expect(release.code).toBe(0);
  expect(release.text).toContain("released 1 lease");
  cleanupWorktree(fixture.dir, fixture.worktree);
});

test("crew plan --dry-run prints the task and writes nothing", () => {
  const fixture = repo();
  const plan = output(run(["crew", "plan", "draft", "--title", "Draft", "--done", "true", "--scope", "src/**", "--dry-run"], fixture.dir));
  expect(plan.code).toBe(0);
  expect(plan.text).toContain("id: draft");
  expect(existsSync(join(fixture.dir, "docs/crew/tasks/draft.yaml"))).toBe(false);
});

test("verify writes a failed run and exits 4 when done_when fails", () => {
  const fixture = repo();
  expect(output(run(["crew", "plan", "bad", "--title", "Bad task", "--done", "false", "--scope", "src/**"], fixture.dir)).code).toBe(0);
  expect(output(run(["crew", "claim", "bad", "--owner", "MAGP-22", "--worktree", fixture.worktree], fixture.dir)).code).toBe(0);
  const verify = output(run(["crew", "verify", "bad", "--worktree", fixture.worktree], fixture.dir));
  expect(verify.code).toBe(4);
  expect(readFileSync(join(fixture.worktree, "docs/crew/runs/bad.yaml"), "utf8")).toContain("verified: failed");
  cleanupWorktree(fixture.dir, fixture.worktree);
});

test("claim refuses a second owner when the scope is leased", () => {
  const fixture = repo();
  const second = join(dirname(fixture.dir), `${basename(fixture.dir)}-wt2`);
  expect(output(run(["crew", "plan", "one", "--title", "One", "--done", "true", "--scope", "src/**"], fixture.dir)).code).toBe(0);
  expect(output(run(["crew", "plan", "two", "--title", "Two", "--done", "true", "--scope", "src/crew/**"], fixture.dir)).code).toBe(0);
  expect(output(run(["crew", "claim", "one", "--owner", "MAGP-22", "--worktree", fixture.worktree], fixture.dir)).code).toBe(0);
  const claim = output(run(["crew", "claim", "two", "--owner", "MAGP-23", "--worktree", second], fixture.dir));
  expect(claim.code).toBe(6);
  expect(claim.text).toContain("lease");
  expect(existsSync(second)).toBe(false);
  cleanupWorktree(fixture.dir, fixture.worktree);
});
