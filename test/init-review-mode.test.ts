import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInit } from "../src/cli/commands/init";
import type { GlobalOptions } from "../src/cli/types";

const dirs: string[] = [];
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.GH_TOKEN;
  delete process.env.RATCHET_NO_KEYRING;
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-init-review-"));
  dirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  process.env.GH_TOKEN = "test-token";
  process.env.RATCHET_NO_KEYRING = "1";
  return dir;
}

function mockWriters(writers: number | null, calls?: { count: number }): void {
  globalThis.fetch = (async (_input: string | URL | Request) => {
    if (calls !== undefined) calls.count += 1;
    if (writers === null) return new Response("", { status: 500 });
    return new Response(
      JSON.stringify(
        Array.from({ length: writers }, (_, index) => ({
          login: index === 0 ? "alice" : `writer${index}`,
          permissions: { admin: index === 0, maintain: false, push: true, triage: false, pull: true },
        })),
      ),
      { status: 200 },
    );
  }) as typeof fetch;
}

async function init(repo: string) {
  const global: GlobalOptions = { json: true, quiet: true, config: null, repo: "acme/app" };
  return runInit(
    {
      kind: "init",
      dir: repo,
      ledgerDir: null,
      shards: null,
      ownerHandle: "alice",
      preset: "minimal",
      github: true,
      crew: false,
      force: false,
      dryRun: false,
    },
    global,
  );
}

function mode(repo: string): string {
  const config = Bun.YAML.parse(readFileSync(join(repo, "ratchet.yaml"), "utf8")) as {
    review: { mode: string };
  };
  return config.review.mode;
}

test("one writer selects self-signed and explains why", async () => {
  const repo = fixture();
  mockWriters(1);
  const result = await init(repo);
  expect(result.exitCode).toBe(0);
  expect(result.data.review_mode).toBe("self-signed");
  expect(String(result.data.review_reason)).toContain("only 1 account has write access");
  expect(mode(repo)).toBe("self-signed");
});

test("more than one writer keeps approval", async () => {
  const repo = fixture();
  mockWriters(3);
  const result = await init(repo);
  expect(result.exitCode).toBe(0);
  expect(result.data.review_mode).toBe("approval");
  expect(String(result.data.review_reason)).toContain("3 accounts have write access");
  expect(mode(repo)).toBe("approval");
});

test("an unreadable collaborator list keeps approval as the safe default", async () => {
  const repo = fixture();
  mockWriters(null);
  const result = await init(repo);
  expect(result.exitCode).toBe(0);
  expect(result.data.review_mode).toBe("approval");
  expect(String(result.data.review_reason)).toContain("HTTP 500");
  expect(mode(repo)).toBe("approval");
});

test("an existing review.mode is not changed by a later init", async () => {
  const repo = fixture();
  mockWriters(1);
  expect((await init(repo)).data.review_mode).toBe("self-signed");

  const calls = { count: 0 };
  mockWriters(3, calls);
  const again = await init(repo);
  expect(again.data.review_mode).toBe("self-signed");
  expect(String(again.data.review_reason)).toContain("existing ratchet.yaml");
  expect(calls.count).toBe(0);
  expect(mode(repo)).toBe("self-signed");
});
