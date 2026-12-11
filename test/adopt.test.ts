import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const adoptDir = join(import.meta.dir, "..", "docs", "adopt");
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-adopt-"));
  tempDirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  return dir;
}

function offlineEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  delete env.RATCHET_GITHUB_TOKEN;
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  env.RATCHET_NO_KEYRING = "1";
  return env;
}

function run(args: string[], cwd: string, env: Record<string, string | undefined> = offlineEnv()) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
}

function initGithub(repo: string, extra: string[] = []) {
  return run(
    ["init", "--github", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", ...extra],
    repo,
  );
}

function template(path: string): string {
  return readFileSync(join(adoptDir, path), "utf8");
}

function fakeGh(dir: string): string {
  const bin = join(dir, "fake-bin");
  mkdirSync(bin, { recursive: true });
  const gh = join(bin, "gh");
  writeFileSync(gh, "#!/bin/sh\nexit 1\n");
  chmodSync(gh, 0o755);
  return bin;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("init --github writes the workflows, the PR template, and a three-shard ledger, then is idempotent", () => {
  const repo = tempRepo();
  const first = initGithub(repo);
  expect(first.exitCode).toBe(0);
  const stdout = first.stdout.toString();
  expect(stdout).toContain("create    .github/workflows/ratchet-gate.yml");
  expect(stdout).toContain("create    .github/workflows/ratchet-reviewed-head.yml");
  expect(stdout).toContain("create    .github/workflows/ratchet-tick.yml");
  expect(stdout).toContain("create    .github/pull_request_template.md");
  expect(stdout).toContain("Created 17 file(s)");

  for (const workflow of ["ratchet-gate.yml", "ratchet-reviewed-head.yml", "ratchet-tick.yml"]) {
    const generated = readFileSync(join(repo, ".github/workflows", workflow), "utf8");
    expect(generated).toBe(template(`workflows/${workflow}`));
  }
  expect(readFileSync(join(repo, ".github/workflows/ratchet-gate.yml"), "utf8")).toMatch(
    /^\s*RATCHET_REF: [0-9a-f]{40}$/m,
  );
  expect(readFileSync(join(repo, ".github/workflows/ratchet-tick.yml"), "utf8")).toContain("issues: write");
  expect(readFileSync(join(repo, ".github/workflows/ratchet-tick.yml"), "utf8")).toContain("--issues");
  expect(readFileSync(join(repo, ".github/pull_request_template.md"), "utf8")).toBe(
    template("pull_request_template.md"),
  );

  for (const shard of ["release", "verification", "process"]) {
    expect(existsSync(join(repo, "docs/ledger/shards", `${shard}.yaml`))).toBe(true);
  }
  expect(existsSync(join(repo, "docs/ledger/state/watermarks.yaml"))).toBe(true);

  const again = initGithub(repo);
  expect(again.exitCode).toBe(0);
  expect(again.stdout.toString()).toContain("Everything is up to date (17 file(s) unchanged).");
});

test("init --github reuses ratchet.yaml and appends only the missing PR-template sections", () => {
  const repo = tempRepo();
  expect(run(["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", "--ledger-dir", "lessons"], repo).exitCode).toBe(0);
  mkdirSync(join(repo, ".github"), { recursive: true });
  writeFileSync(
    join(repo, ".github/pull_request_template.md"),
    "# House template\n\n## Goal\n\nKeep this line.\n\n## Ran\n\nauthor fills this\n",
  );

  const result = initGithub(repo);
  expect(result.exitCode).toBe(0);
  const stdout = result.stdout.toString();
  expect(stdout).toContain("skip      ratchet.yaml  (exists; reused)");
  expect(stdout).toContain("append    .github/pull_request_template.md  (added 4 missing section(s))");
  expect(stdout).toContain("Created 3 file(s)");

  expect(existsSync(join(repo, ".github/workflows/ratchet-gate.yml"))).toBe(true);
  expect(existsSync(join(repo, "lessons/index.yaml"))).toBe(true);
  expect(existsSync(join(repo, "docs/ledger"))).toBe(false);

  const merged = readFileSync(join(repo, ".github/pull_request_template.md"), "utf8");
  expect(merged).toContain("Keep this line.");
  expect(merged).toContain("## Broke manually");
  expect(merged).toContain("## Not tried");
  expect(merged).toContain("Reviewed-head:");
  expect(merged.match(/^## Ran$/gm)?.length).toBe(1);

  const again = initGithub(repo);
  expect(again.exitCode).toBe(0);
  expect(readFileSync(join(repo, ".github/pull_request_template.md"), "utf8")).toBe(merged);

  const trimmed = merged.replace(/## Not tried[\s\S]*?(?=## Reviewed-head)/, "");
  writeFileSync(join(repo, ".github/pull_request_template.md"), trimmed);
  const forced = initGithub(repo, ["--force"]);
  expect(forced.exitCode).toBe(0);
  const remerged = readFileSync(join(repo, ".github/pull_request_template.md"), "utf8");
  expect(remerged).toContain("Keep this line.");
  expect(remerged).toContain("## Not tried");
});

test("init --github --dry-run prints the plan and writes nothing", () => {
  const repo = tempRepo();
  const preview = initGithub(repo, ["--dry-run"]);
  expect(preview.exitCode).toBe(0);
  const stdout = preview.stdout.toString();
  expect(stdout).toContain("· dry-run");
  expect(stdout).toContain("create    .github/workflows/ratchet-gate.yml");
  expect(stdout).toContain("Would create 17 file(s), skip 0.");
  expect(existsSync(join(repo, "ratchet.yaml"))).toBe(false);
  expect(existsSync(join(repo, ".github"))).toBe(false);
});

test("init --github refuses to overwrite customized workflows without --force and lists what --force overwrites", () => {
  const repo = tempRepo();
  expect(initGithub(repo).exitCode).toBe(0);
  const custom = `${template("workflows/ratchet-gate.yml")}\n# local change\n`;
  writeFileSync(join(repo, ".github/workflows/ratchet-gate.yml"), custom);

  const refused = initGithub(repo);
  expect(refused.exitCode).toBe(6);
  expect(refused.stdout.toString()).toContain("conflict  .github/workflows/ratchet-gate.yml  (differs; rerun with --force)");
  expect(refused.stderr.toString()).toContain("[ratchet:init.conflict]");
  expect(readFileSync(join(repo, ".github/workflows/ratchet-gate.yml"), "utf8")).toBe(custom);

  const forced = initGithub(repo, ["--force"]);
  expect(forced.exitCode).toBe(0);
  expect(forced.stdout.toString()).toContain("overwrite .github/workflows/ratchet-gate.yml  (--force)");
  expect(forced.stdout.toString()).toContain("overwritten 1 (.github/workflows/ratchet-gate.yml)");
  expect(readFileSync(join(repo, ".github/workflows/ratchet-gate.yml"), "utf8")).toBe(
    template("workflows/ratchet-gate.yml"),
  );
});

test("doctor reports a missing git executable as doctor.git_missing", () => {
  const repo = tempRepo();
  expect(initGithub(repo).exitCode).toBe(0);
  const emptyBin = mkdtempSync(join(tmpdir(), "ratchet-no-git-"));
  tempDirs.push(emptyBin);

  const result = run(["doctor", "--offline"], repo, offlineEnv({ PATH: emptyBin }));
  expect(result.exitCode).toBe(4);
  expect(result.stderr.toString()).toContain("[ratchet:doctor.git_missing]");
  expect(result.stderr.toString()).toContain("How to verify: git --version");
});

test("doctor warns about a missing token, exits 0, and fails under --strict", () => {
  const repo = tempRepo();
  expect(initGithub(repo).exitCode).toBe(0);

  const result = run(["doctor", "--offline"], repo);
  expect(result.exitCode).toBe(0);
  const stdout = result.stdout.toString();
  expect(stdout).toContain("warn  token.present");
  expect(stdout).toContain("warn  code.config");
  expect(stdout).toContain("0 errors · 2 warnings · 4 skipped");

  const strict = run(["doctor", "--offline", "--strict"], repo);
  expect(strict.exitCode).toBe(4);
});

test("doctor fails when a generated workflow is missing", () => {
  const repo = tempRepo();
  expect(initGithub(repo).exitCode).toBe(0);
  rmSync(join(repo, ".github/workflows/ratchet-tick.yml"));

  const result = run(["doctor", "--offline"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stdout.toString()).toContain("error workflow.tick");
  const stderr = result.stderr.toString();
  expect(stderr).toContain("[ratchet:doctor.workflow_missing]");
  expect(stderr).toContain("What to write: Run `ratchet init --github` and commit the generated file.");
});

test("doctor fails when the ledger does not satisfy the schema", () => {
  const repo = tempRepo();
  expect(initGithub(repo).exitCode).toBe(0);
  writeFileSync(
    join(repo, "docs/ledger/shards/release.yaml"),
    'schema_version: 1\nshard: release\nupdated_at: "2026-12-11T00:00:00Z"\nentries:\n  - id: L-release-0001\n    statement: an entry without evidence\n',
  );

  const result = run(["doctor", "--offline"], repo);
  expect(result.exitCode).toBe(4);
  expect(result.stdout.toString()).toContain("error ledger.lint");
  expect(result.stderr.toString()).toContain("[ratchet:doctor.ledger]");
});

test("init falls back to the origin owner when gh is unavailable", () => {
  const repo = tempRepo();
  const add = Bun.spawnSync({ cmd: ["git", "remote", "add", "origin", "https://github.com/acme/app.git"], cwd: repo });
  expect(add.exitCode).toBe(0);
  const bin = fakeGh(repo);

  const result = run(["init", "--dir", repo], repo, offlineEnv({ PATH: `${bin}:${process.env.PATH ?? ""}` }));
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("Ratchet init · acme/app");
  expect(readFileSync(join(repo, "docs/ledger/index.yaml"), "utf8")).toContain('handle: "acme"');
});

test("init falls back to the --repo owner when gh and origin are unavailable", () => {
  const repo = tempRepo();
  const bin = fakeGh(repo);

  const result = run(
    ["init", "--dir", repo, "--repo", "acme/app"],
    repo,
    offlineEnv({ PATH: `${bin}:${process.env.PATH ?? ""}` }),
  );
  expect(result.exitCode).toBe(0);
  expect(readFileSync(join(repo, "docs/ledger/index.yaml"), "utf8")).toContain('handle: "acme"');
  expect(readFileSync(join(repo, "ratchet.yaml"), "utf8")).toContain("repo: acme/app");
});
