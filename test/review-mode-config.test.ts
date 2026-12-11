import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, loadConfig, serializeConfig, type RatchetConfig } from "../src/config";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function root(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-review-mode-"));
  dirs.push(dir);
  writeFileSync(join(dir, "ratchet.yaml"), text);
  return dir;
}

test("review.mode agent-pair is accepted and round-trips through serializeConfig", () => {
  const config: RatchetConfig = { ...defaultConfig("acme/app"), review: { mode: "agent-pair" } };
  const text = serializeConfig(config);
  expect(text).toContain("review:\n  mode: agent-pair");
  expect(loadConfig(root(text)).review.mode).toBe("agent-pair");
});

test("an unknown review.mode is still rejected", () => {
  const text = serializeConfig(defaultConfig("acme/app")).replace("review:\n  mode: approval", "review:\n  mode: agent-pairs");
  expect(() => loadConfig(root(text))).toThrow(/review.mode must be approval, self-signed, or agent-pair/);
});
