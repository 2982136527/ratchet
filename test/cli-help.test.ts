import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-help-"));
  tempDirs.push(dir);
  return dir;
}

function help(args: string[]): { code: number; out: string } {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd: tempDir(),
    env: { ...process.env, RATCHET_NO_KEYRING: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode ?? -1, out: `${proc.stdout.toString()}${proc.stderr.toString()}` };
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const CASES: Array<{ topic: string; argv: string[]; contains: string[]; excludes: string[] }> = [
  {
    topic: "init",
    argv: ["init"],
    contains: ["--owner-handle", "--ledger-dir", "--github"],
    excludes: ["--offline", "--period", "--max-api-calls", "--statement", "--workflow"],
  },
  {
    topic: "doctor",
    argv: ["doctor"],
    contains: ["--offline", "--online", "--strict"],
    excludes: ["--owner-handle", "--period", "--max-api-calls", "--statement", "--workflow"],
  },
  {
    topic: "gate verify",
    argv: ["gate", "verify"],
    contains: ["--sha", "--workflow", "--require-ancestor"],
    excludes: ["--offline", "--owner-handle", "--period", "--max-api-calls", "--statement", "--releases"],
  },
  {
    topic: "ledger",
    argv: ["ledger", "lint"],
    contains: ["--statement", "--waiver-days", "--class-key"],
    excludes: ["--offline", "--owner-handle", "--period", "--max-api-calls", "--workflow", "--releases"],
  },
  {
    topic: "tick run",
    argv: ["tick", "run"],
    contains: ["--max-api-calls", "--report-dir", "--source", "--issues"],
    excludes: ["--offline", "--owner-handle", "--period", "--workflow", "--statement", "--releases"],
  },
  {
    topic: "audit",
    argv: ["audit"],
    contains: ["--period", "--releases", "--out"],
    excludes: ["--owner-handle", "--max-api-calls", "--statement", "--workflow", "--sha"],
  },
];

for (const item of CASES) {
  test(`ratchet ${item.argv.join(" ")} --help prints ${item.topic} help, not the front page`, () => {
    const { code, out } = help([...item.argv, "--help"]);
    expect(code).toBe(0);
    expect(out).toContain(`ratchet ${item.topic} —`);
    expect(out).toContain("GLOBAL OPTIONS");
    for (const flag of item.contains) expect(out).toContain(flag);
    for (const flag of item.excludes) expect(out).not.toContain(flag);
    expect(out).not.toContain("COMMANDS");
  });
}

test("ratchet help <command> is the same page as <command> --help", () => {
  const viaFlag = help(["tick", "run", "--help"]);
  const viaHelp = help(["help", "tick"]);
  expect(viaHelp.code).toBe(0);
  expect(viaHelp.out).toBe(viaFlag.out);
});

test("the top-level help still lists every command and every option block", () => {
  const { code, out } = help(["--help"]);
  expect(code).toBe(0);
  expect(out).toContain(`ratchet ${version} —`);
  expect(out).toContain("COMMANDS");
  for (const heading of ["INIT OPTIONS", "DOCTOR OPTIONS", "GATE VERIFY OPTIONS", "LEDGER OPTIONS", "TICK RUN OPTIONS", "AUDIT OPTIONS"]) {
    expect(out).toContain(heading);
  }
  expect(out).toContain("EXIT CODES");
});
