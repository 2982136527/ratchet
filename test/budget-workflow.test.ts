import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, serializeConfig } from "../src/config";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const root = join(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

test("this repository builds the budget CLI from the checkout, not a pinned release", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ratchet-budget.yml"), "utf8");
  expect(workflow).not.toContain("RATCHET_REF:");
  expect(workflow).not.toContain("git clone");
  expect(workflow).toContain("bun install --frozen-lockfile");
  expect(workflow).toContain("bun run build");
  expect(workflow).toContain('echo "$GITHUB_WORKSPACE/dist" >> "$GITHUB_PATH"');
  expect(workflow).toContain("builds the current checkout");
});

test("adopter templates keep the pin and name the upgrade remedy", () => {
  const workflow = readFileSync(join(root, "docs/adopt/workflows/ratchet-budget.yml"), "utf8");
  expect(workflow).toContain("RATCHET_REF:");
  expect(workflow).toContain("e.g. v0.4.0");
});

test("an unknown config key tells an old pinned binary to bump RATCHET_REF", () => {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-budget-hint-"));
  dirs.push(dir);
  const yaml = `${serializeConfig(defaultConfig("acme/app"))}\nfuture_key: true\n`;
  writeFileSync(join(dir, "ratchet.yaml"), yaml);
  const result = Bun.spawnSync({
    cmd: [process.execPath, cli, "ledger", "lint"],
    cwd: dir,
    env: { ...process.env, RATCHET_USER: "alice", RATCHET_NO_KEYRING: "1", NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  expect(result.exitCode).toBe(3);
  expect(output).toContain("unknown key(s): future_key");
  expect(output).toContain("RATCHET_REF");
  expect(output).toContain("v0.4.0 or newer");
});
