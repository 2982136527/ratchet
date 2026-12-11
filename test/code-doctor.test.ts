import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-code-doctor-"));
  dirs.push(dir);
  const init = Bun.spawnSync({
    cmd: ["git", "init", "-q", "-b", "main"],
    cwd: dir,
  });
  if (init.exitCode !== 0) throw new Error("git init failed");
  const setup = Bun.spawnSync({
    cmd: [process.execPath, cli, "init", "--github", "--repo", "acme/app", "--owner-handle", "alice"],
    cwd: dir,
    env: offlineEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (setup.exitCode !== 0) throw new Error(setup.stderr.toString());
  return dir;
}

function offlineEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.RATCHET_GITHUB_TOKEN;
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_BASE_URL;
  delete env.ANTHROPIC_API_KEY;
  env.RATCHET_NO_KEYRING = "1";
  return { ...env, ...extra };
}

function doctor(repo: string, env: Record<string, string | undefined>) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, "doctor", "--offline"],
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
}

test("code.config warns when OPENAI_API_KEY is absent and exits 0", () => {
  const repo = fixture();
  const result = doctor(repo, offlineEnv());
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("warn  code.config");
  expect(result.stdout.toString()).toContain("OPENAI_API_KEY not set");
  expect(result.stdout.toString()).toContain("What to write: Export a valid key before starting a session: export OPENAI_API_KEY=<your-key>");
});

test("code.config is ok when the key is present, without making a network call", () => {
  const repo = fixture();
  const result = doctor(repo, offlineEnv({ OPENAI_API_KEY: "test-key" }));
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("ok    code.config");
  expect(result.stdout.toString()).toContain("OPENAI_API_KEY present");
  expect(`${result.stdout.toString()}${result.stderr.toString()}`).not.toContain("test-key");
});

test("code.config rejects a malformed key with exit 3 and never prints it", () => {
  const repo = fixture();
  const key = "bad\nkey";
  const result = doctor(repo, offlineEnv({ OPENAI_API_KEY: key }));
  expect(result.exitCode).toBe(3);
  expect(result.stdout.toString()).toContain("error code.config");
  expect(result.stdout.toString()).toContain("OPENAI_API_KEY is malformed");
  const all = `${result.stdout.toString()}${result.stderr.toString()}`;
  expect(all).toContain("export OPENAI_API_KEY=<your-key>");
  expect(all).not.toContain(key);
});
