import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import plugin from "../index";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  name: string;
  version: string;
  private?: boolean;
  type?: string;
  exports?: Record<string, string>;
  files?: string[];
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

test("the manifest follows the published OpenCode plugin package contract", () => {
  expect(manifest.name).toBe("@ratchet-dev/opencode-ratchet");
  expect(manifest.private).toBeUndefined();
  expect(manifest.type).toBe("module");
  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(manifest.exports?.["."]).toBe("./index.ts");
  expect(manifest.files).toContain("index.ts");
  expect(manifest.files).toContain("src");
  expect(existsSync(join(root, "index.ts"))).toBe(true);
  expect(existsSync(join(root, "src"))).toBe(true);
});

test("the CLI dependency names its minimum version and the host SDK stays optional", () => {
  expect(manifest.peerDependencies?.["@ratchet-dev/cli"]).toBe(">=0.3.0");
  expect(manifest.peerDependencies?.["@opencode/plugin"]).toBe(">=2.5.1");
  expect(manifest.peerDependenciesMeta?.["@opencode/plugin"]?.optional).toBe(true);
  expect(manifest.peerDependenciesMeta?.["@ratchet-dev/cli"]?.optional).toBeUndefined();
});

test("the default export is the server part Plugin.define returns", () => {
  expect(plugin.id).toBe("ratchet");
  expect(typeof plugin.setup).toBe("function");
});
