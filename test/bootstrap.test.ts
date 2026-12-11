import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWatermarkRegression, type Watermark } from "../src/ledger";
import { planWindow } from "../src/tick";
import { verifyExactSha } from "../src/gate";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const packageVersion = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-test-"));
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

function run(args: string[], cwd: string, env: Record<string, string | undefined> = process.env) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
}

function initRepo(repo: string, extra: string[] = []) {
  return run(
    [
      "init",
      "--dir",
      repo,
      "--repo",
      "acme/app",
      "--owner-handle",
      "alice",
      "--shards",
      "release,process",
      ...extra,
    ],
    repo,
  );
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("cli prints help and version", () => {
  const blank = run([], process.cwd());
  expect(blank.exitCode).toBe(0);
  expect(blank.stdout.toString()).toContain("USAGE");

  const version = run(["--version"], process.cwd());
  expect(version.exitCode).toBe(0);
  expect(version.stdout.toString().trim()).toBe(packageVersion);
});

test("a config without a review block keeps the legacy self-signed behavior", () => {
  const repo = tempRepo();
  expect(initRepo(repo).exitCode).toBe(0);
  const configPath = join(repo, "ratchet.yaml");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/review:\s*\n\s*mode: [a-z-]+\n/, ""));
  expect(run(["ledger", "lint"], repo).exitCode).toBe(0);
});

test("init creates ratchet.yaml and the ledger skeleton, then is idempotent", () => {
  const repo = tempRepo();
  const first = initRepo(repo);
  expect(first.exitCode).toBe(0);
  expect(existsSync(join(repo, "ratchet.yaml"))).toBe(true);
  expect(existsSync(join(repo, "docs/ledger/index.yaml"))).toBe(true);
  expect(existsSync(join(repo, "docs/ledger/shards/release.yaml"))).toBe(true);
  expect(existsSync(join(repo, "docs/ledger/state/watermarks.yaml"))).toBe(true);

  const config = Bun.YAML.parse(readFileSync(join(repo, "ratchet.yaml"), "utf8")) as {
    schema_version: number;
    repo: string;
    review: { mode: string };
    tick: { signals: string[] };
  };
  expect(config.schema_version).toBe(1);
  expect(config.repo).toBe("acme/app");
  expect(config.review.mode).toBe("approval");
  expect(config.tick.signals).toEqual(["S1", "S2", "S3", "S4"]);

  const again = initRepo(repo);
  expect(again.exitCode).toBe(0);
  expect(again.stdout.toString()).toContain("Everything is up to date");

  const dry = tempRepo();
  const preview = initRepo(dry, ["--dry-run"]);
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout.toString()).toContain("create");
  expect(existsSync(join(dry, "ratchet.yaml"))).toBe(false);

  const plain = mkdtempSync(join(tmpdir(), "ratchet-plain-"));
  tempDirs.push(plain);
  const notGit = run(["init", "--dir", plain, "--repo", "acme/app", "--owner-handle", "alice"], plain);
  expect(notGit.exitCode).toBe(3);
  expect(notGit.stderr.toString()).toContain("[ratchet:init.not_git]");

  const noHandleRepo = tempRepo();
  const fakeBin = join(noHandleRepo, "fake-bin");
  mkdirSync(fakeBin);
  const fakeGh = join(fakeBin, "gh");
  writeFileSync(fakeGh, "#!/bin/sh\nexit 1\n");
  chmodSync(fakeGh, 0o755);
  const noHandle = run(
    ["init", "--dir", noHandleRepo, "--repo", "foo.bar/app"],
    noHandleRepo,
    { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` },
  );
  expect(noHandle.exitCode).toBe(3);
  expect(noHandle.stderr.toString()).toContain("[ratchet:init.owner_handle]");
});

test("gate verify treats a missing git executable as gate.git_missing, not internal", () => {
  const repo = tempRepo();
  expect(initRepo(repo).exitCode).toBe(0);

  const emptyBin = mkdtempSync(join(tmpdir(), "ratchet-nogit-"));
  tempDirs.push(emptyBin);
  const env = offlineEnv({ PATH: emptyBin });

  const noGit = run(["gate", "verify", "--sha", "a".repeat(40)], repo, env);
  expect(noGit.exitCode).toBe(5);
  const stderr = noGit.stderr.toString();
  expect(stderr).toContain("[ratchet:gate.git_missing]");
  expect(stderr).toContain("--no-require-ancestor");
  expect(stderr).toContain("How to verify: git --version");

  const skipAncestor = run(["gate", "verify", "--sha", "a".repeat(40), "--no-require-ancestor"], repo, env);
  expect(skipAncestor.exitCode).toBe(5);
  expect(skipAncestor.stderr.toString()).toContain("[ratchet:gate.token_missing]");
});

test("gate verify uses the documented exit codes and fail-closed JSON", () => {
  const repo = tempRepo();
  expect(initRepo(repo).exitCode).toBe(0);

  const short = run(["gate", "verify", "--sha", "1b1bedc"], repo, offlineEnv());
  expect(short.exitCode).toBe(2);
  expect(short.stderr.toString()).toContain("[ratchet:gate.bad_sha]");
  expect(short.stderr.toString()).toContain("Why it is expensive:");

  const missingPr = run(
    ["gate", "verify", "--sha", "a".repeat(40), "--event", "pull_request"],
    repo,
    offlineEnv(),
  );
  expect(missingPr.exitCode).toBe(2);
  expect(missingPr.stderr.toString()).toContain("[ratchet:gate.pr_missing]");

  const unknown = run(
    ["--json", "gate", "verify", "--sha", "a".repeat(40)],
    repo,
    offlineEnv(),
  );
  expect(unknown.exitCode).toBe(5);
  const envelope = JSON.parse(unknown.stdout.toString()) as {
    schema_version: number;
    ok: boolean;
    exit_code: number;
    errors: Array<{ code: string; why: string }>;
    data: { sha: string; reason_code: string; verdict: string; evidence_complete: boolean };
  };
  expect(envelope.schema_version).toBe(1);
  expect(envelope.ok).toBe(false);
  expect(envelope.exit_code).toBe(5);
  expect(envelope.errors[0]?.code).toBe("gate.token_missing");
  expect(envelope.errors[0]?.why.length).toBeGreaterThan(20);
  expect(envelope.data.sha).toBe("a".repeat(40));
  expect(envelope.data.reason_code).toBe("gate.token_missing");
  expect(envelope.data.verdict).toBe("token_missing");
  expect(envelope.data.evidence_complete).toBe(false);

  writeFileSync(
    join(repo, "ratchet.yaml"),
    readFileSync(join(repo, "ratchet.yaml"), "utf8").replace("[S1, S2, S3, S4]", "[S1, S2, S3, S4, S5]"),
  );
  const s5 = run(["gate", "verify", "--sha", "a".repeat(40)], repo, offlineEnv());
  expect(s5.exitCode).toBe(3);
  expect(s5.stderr.toString()).toContain("[ratchet:gate.config]");
});

test("gate verdict is green, not_green, or unknown", () => {
  const input = {
    sha: "b".repeat(40),
    requireAncestor: true,
    defaultBranch: "main",
    workflows: ["ci"],
  };
  const base = {
    commitExists: () => true,
    isAncestorOf: () => ({ state: "ancestor" as const, compareStatus: "ahead", aheadBy: 1, behindBy: 0 }),
    findGreenCi: () => ({ state: "green" as const, runUrl: "https://example.test/run/1" }),
  };

  const green = verifyExactSha(input, base);
  expect(green.status).toBe("green");
  expect(green.runs?.[0]?.runUrl).toBe("https://example.test/run/1");

  const notGreen = verifyExactSha(input, {
    ...base,
    findGreenCi: () => ({ state: "none" as const, detail: "latest: cancelled" }),
  });
  expect(notGreen.status).toBe("not_green");
  expect(notGreen.code).toBe("gate.not_green");

  const unknown = verifyExactSha(input, {
    ...base,
    isAncestorOf: () => ({ state: "unknown" as const, reason: "compare API failed" }),
  });
  expect(unknown.status).toBe("unknown");
  expect(unknown.code).toBe("gate.api_error");
});

test("watermarks reject regression and stale tick windows become gaps", () => {
  const older: Watermark = { at: "2026-10-13T23:30:00Z", id: "1" };
  const newer: Watermark = { at: "2026-10-14T00:00:00Z", id: "2" };
  expect(isWatermarkRegression(newer, older)).toBe(false);
  expect(isWatermarkRegression(older, newer)).toBe(true);
  expect(isWatermarkRegression({ ...older, id: "2" }, older)).toBe(false);

  const fresh = planWindow(older, new Date("2026-10-14T01:00:00Z"), 7);
  expect(fresh.kind).toBe("window");
  const stale = planWindow(older, new Date("2026-12-11T00:00:00Z"), 7);
  expect(stale.kind).toBe("gap");
  expect(planWindow(null, new Date(), 7).kind).toBe("gap");
});
