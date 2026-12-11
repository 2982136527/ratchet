import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTickReader } from "../src/tick/github";

const dirs: string[] = [];
const envKeys = ["PATH", "GH_TOKEN", "GITHUB_TOKEN", "RATCHET_GITHUB_TOKEN", "RATCHET_NO_KEYRING"] as const;
const saved = new Map<string, string | undefined>(envKeys.map((key) => [key, process.env[key]]));

afterAll(() => {
  for (const key of envKeys) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fakeGh(stdout: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-gh-"));
  dirs.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const gh = join(bin, "gh");
  writeFileSync(gh, `#!/bin/sh\necho ${stdout}\n`);
  chmodSync(gh, 0o755);
  return bin;
}

function withoutEnvToken(bin: string, noKeyring: boolean): void {
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  delete process.env.RATCHET_GITHUB_TOKEN;
  process.env.PATH = `${bin}:${saved.get("PATH") ?? ""}`;
  if (noKeyring) process.env.RATCHET_NO_KEYRING = "1";
  else delete process.env.RATCHET_NO_KEYRING;
}

test("a real consumer (tick) falls back to gh auth token, and RATCHET_NO_KEYRING=1 restores fail-closed", () => {
  const bin = fakeGh("fake-keyring-token");
  withoutEnvToken(bin, false);
  expect(createTickReader("acme/app", 10)).toBeDefined();

  withoutEnvToken(bin, true);
  expect(() => createTickReader("acme/app", 10)).toThrow(/no GitHub token/);
});
