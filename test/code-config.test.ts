import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultCodeConfig,
  defaultConfig,
  loadConfig,
  serializeConfig,
  type RatchetConfig,
} from "../src/config";

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function root(config: RatchetConfig | Record<string, unknown> | string): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-code-config-"));
  dirs.push(dir);
  writeFileSync(join(dir, "ratchet.yaml"), typeof config === "string" ? config : JSON.stringify(config));
  return dir;
}

function configWithCode(code: Record<string, unknown>): RatchetConfig {
  const base = defaultConfig("acme/app");
  return { ...base, code: { ...base.code, ...code } } as RatchetConfig;
}

function expectConfigError(value: RatchetConfig | Record<string, unknown>, pattern: RegExp): void {
  expect(() => loadConfig(root(value))).toThrow(pattern);
}

test("serializeConfig writes code, and loadConfig reads it back unchanged", () => {
  const base = defaultConfig("acme/app");
  const text = serializeConfig(base);
  expect(text).toContain("code:\n  provider: openai-compatible");
  expect(text).toContain("  gated_commands:\n    - \"git tag\"");
  expect(text).not.toMatch(/^  base_url:/m);

  const dir = root(text);
  const loaded = loadConfig(dir);
  expect(loaded.code).toEqual(base.code);
  expect(loaded.code).toEqual(defaultCodeConfig());
});

test("a config without code gets the documented defaults", () => {
  const base = defaultConfig("acme/app");
  const withoutCode = { ...base } as Record<string, unknown>;
  delete withoutCode.code;
  const loaded = loadConfig(root(withoutCode));
  expect(loaded.code).toEqual(defaultCodeConfig());
});

test("code.base_url is normalized and a key can only live in the environment", () => {
  const loaded = loadConfig(
    root({
      ...configWithCode({ base_url: "http://127.0.0.1:3425/v1/" }),
    }),
  );
  expect(loaded.code.base_url).toBe("http://127.0.0.1:3425/v1");

  expectConfigError(configWithCode({ base_url: "ftp://example.com/v1" }), /must use http or https/);
  expectConfigError(configWithCode({ base_url: "https://user:secret@example.com/v1" }), /must not contain credentials/);
  expectConfigError(configWithCode({ base_url: "https://example.com/v1?key=secret" }), /must not contain credentials/);
});

test("code.provider, model, turn bounds, and permissions are validated", () => {
  expectConfigError(configWithCode({ provider: "openai" }), /code.provider must be/);
  expectConfigError(configWithCode({ model: "" }), /code.model must be a non-empty string/);
  expectConfigError(configWithCode({ max_turns: 0 }), /code.max_turns must be an integer between 1 and 1000/);
  expectConfigError(configWithCode({ compact_at: 999 }), /code.compact_at must be an integer between 1000 and 2000000/);
  expectConfigError(configWithCode({ permissions: { bash: "sometimes" } }), /code.permissions.bash must be allow, ask, or deny/);
  expectConfigError(configWithCode({ gated_commands: [] }), /must contain at least one pattern/);
  expectConfigError(configWithCode({ gated_commands: ["git tag\nrm -rf /"] }), /control characters or newlines/);
  expectConfigError(configWithCode({ unknown: true }), /code has unknown key/);
});

test("a partial permissions block inherits the documented defaults", () => {
  const loaded = loadConfig(
    root({
      ...configWithCode({ permissions: { bash: "deny", note: "ask" } }),
    }),
  );
  expect(loaded.code.permissions.bash).toBe("deny");
  expect(loaded.code.permissions.note).toBe("ask");
  expect(loaded.code.permissions.read).toBe("allow");
  expect(loaded.code.permissions.write).toBe("ask");
});

test("the repository's own ratchet.yaml parses with the code block", () => {
  const loaded = loadConfig(join(import.meta.dir, ".."));
  expect(loaded.code.provider).toBe("openai-compatible");
  expect(loaded.code.gated_commands).toContain("npm publish");
});
