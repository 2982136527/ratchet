import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LeaseStore } from "../src/crew/lease";
import { CrewError } from "../src/crew/model";

const dirs: string[] = [];
let clock = Date.parse("2026-12-11T10:00:00Z");

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-crew-lease-"));
  dirs.push(dir);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: dir });
  if (init.exitCode !== 0) throw new Error("git init failed");
  return dir;
}

function store(root: string): LeaseStore {
  return new LeaseStore(root, () => clock);
}

function expectCrewError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (caught) {
    expect(caught).toBeInstanceOf(CrewError);
    expect((caught as CrewError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

test("lease acquisition, overlap, expiry takeover, and release", () => {
  const root = repo();
  const leases = store(root);
  const first = leases.acquire("src/crew/**", "MAGP-22", "crew-lease", 60_000);
  expect(first.generation).toBe(1);
  expect(first.scope).toBe("src/crew/**");

  expectCrewError(() => leases.acquire("src/crew/**", "MAGP-23", "crew-other", 60_000), "crew.lease_held");
  expectCrewError(() => leases.acquire("src/crew/lease.ts", "MAGP-23", "crew-other", 60_000), "crew.lease_conflict");
  expect(leases.acquire("src/review/**", "MAGP-23", "crew-other", 60_000).generation).toBe(1);

  clock += 120_000;
  const takeover = leases.acquire("src/crew/**", "MAGP-23", "crew-other", 60_000);
  expect(takeover.generation).toBe(2);
  expect(takeover.owner).toBe("MAGP-23");

  leases.release("src/crew/**", "MAGP-23", "crew-other", false);
  expect(leases.list().some((record) => record.lease.scope === "src/crew/**")).toBe(false);
  expect(leases.acquire("src/crew/**", "MAGP-22", "crew-lease", 60_000).generation).toBe(1);
});

test("a lease cannot be released by a different owner", () => {
  const root = repo();
  const leases = store(root);
  leases.acquire("src/a/**", "MAGP-22", "task-a", 60_000);
  expectCrewError(() => leases.release("src/a/**", "MAGP-23", "task-a", false), "crew.lease_not_owner");
  leases.release("src/a/**", "MAGP-22", "task-a", false);
});

test("scope overlap is prefix-based and fails closed on wildcards", () => {
  const root = repo();
  const leases = store(root);
  leases.acquire("src/crew/*.ts", "MAGP-22", "task-a", 60_000);
  expectCrewError(() => leases.acquire("src/crew", "MAGP-23", "task-b", 60_000), "crew.lease_conflict");
  expect(leases.acquire("src/crew-other/**", "MAGP-23", "task-b", 60_000).scope).toBe("src/crew-other/**");
});
