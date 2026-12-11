import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../config/git";
import { parseYamlText } from "../ledger/yaml";
import { CrewError, parseLease, scopesOverlap, serializeYaml, type CrewLease } from "./model";

const PREFIX = "refs/ratchet/lease/";
const ZERO = "0".repeat(40);

export interface LeaseRecord {
  ref: string;
  sha: string;
  lease: CrewLease;
}

function slug(scope: string): string {
  return createHash("sha256").update(scope).digest("hex").slice(0, 16);
}

function refFor(scope: string): string {
  return `${PREFIX}${slug(scope)}`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export class LeaseStore {
  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  list(): LeaseRecord[] {
    const result = runGit(this.root, ["for-each-ref", "--format=%(refname)%00%(objectname)", PREFIX]);
    if (!result.ok) throw new CrewError("crew.lease_git", `cannot list leases: ${result.stderr || "git for-each-ref failed"}`);
    if (result.stdout.length === 0) return [];
    const records: LeaseRecord[] = [];
    for (const line of result.stdout.split("\n")) {
      if (line.length === 0) continue;
      const [ref, sha] = line.split("\0");
      if (ref === undefined || sha === undefined) throw new CrewError("crew.lease_corrupt", `unreadable lease ref ${line}`);
      const content = runGit(this.root, ["cat-file", "-p", sha]);
      if (!content.ok) throw new CrewError("crew.lease_corrupt", `cannot read ${ref}: ${content.stderr || "git cat-file failed"}`);
      records.push({ ref, sha, lease: parseLease(parseYamlText(content.stdout), ref) });
    }
    return records;
  }

  forTask(task: string): LeaseRecord[] {
    return this.list().filter((record) => record.lease.task === task);
  }

  acquire(scope: string, owner: string, task: string, ttlMs: number): CrewLease {
    const ref = refFor(scope);
    const nowMs = this.now();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const records = this.list();
      const existing = records.find((record) => record.ref === ref);
      const expired = existing !== undefined && Date.parse(existing.lease.expires_at) <= nowMs;
      if (existing !== undefined && !expired && !(existing.lease.owner === owner && existing.lease.task === task)) {
        throw new CrewError(
          "crew.lease_held",
          `${existing.lease.scope} is leased to ${existing.lease.owner} (${existing.lease.task}) until ${existing.lease.expires_at}`,
        );
      }
      const conflict = records.find(
        (record) =>
          record.ref !== ref &&
          record.lease.task !== task &&
          Date.parse(record.lease.expires_at) > nowMs &&
          scopesOverlap(scope, record.lease.scope),
      );
      if (conflict !== undefined) {
        throw new CrewError(
          "crew.lease_conflict",
          `${scope} overlaps ${conflict.lease.scope}, leased to ${conflict.lease.owner} (${conflict.lease.task}) until ${conflict.lease.expires_at}`,
        );
      }
      const lease: CrewLease = {
        schema_version: 1,
        scope,
        owner,
        task,
        generation: existing === undefined ? 1 : existing.lease.generation + 1,
        acquired_at: iso(nowMs),
        expires_at: iso(nowMs + ttlMs),
      };
      const temporary = mkdtempSync(join(tmpdir(), "ratchet-lease-"));
      let content: string;
      try {
        const path = join(temporary, "lease.yaml");
        writeFileSync(path, `${serializeYaml(lease)}\n`);
        const hashed = runGit(this.root, ["hash-object", "-w", path]);
        if (!hashed.ok || hashed.stdout.length === 0) throw new CrewError("crew.lease_git", `cannot write lease object: ${hashed.stderr || "git hash-object failed"}`);
        content = hashed.stdout;
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
      const updated = runGit(this.root, ["update-ref", ref, content, existing?.sha ?? ZERO]);
      if (updated.ok) return lease;
      // A concurrent writer changed the ref; re-read and decide again.
    }
    throw new CrewError("crew.lease_conflict", `could not acquire ${scope}: another writer changed the lease`);
  }

  acquireMany(scopes: string[], owner: string, task: string, ttlMs: number): CrewLease[] {
    const unique = [...new Set(scopes)].sort();
    const acquired: Array<{ scope: string; generation: number }> = [];
    try {
      const leases: CrewLease[] = [];
      for (const scope of unique) {
        const lease = this.acquire(scope, owner, task, ttlMs);
        leases.push(lease);
        acquired.push({ scope, generation: lease.generation });
      }
      return leases;
    } catch (caught) {
      for (const item of acquired) {
        if (item.generation === 1) {
          try {
            this.release(item.scope, owner, task, false);
          } catch {
            // Keep the original acquisition error; a leftover lease expires.
          }
        }
      }
      throw caught;
    }
  }

  release(scope: string, owner: string, task: string, force: boolean): void {
    const record = this.list().find((item) => item.ref === refFor(scope));
    if (record === undefined) throw new CrewError("crew.lease_missing", `no lease for ${scope}`);
    if (!force && (record.lease.owner !== owner || record.lease.task !== task)) {
      throw new CrewError("crew.lease_not_owner", `${scope} is leased to ${record.lease.owner} (${record.lease.task}), not ${owner} (${task})`);
    }
    const result = runGit(this.root, ["update-ref", "-d", record.ref, record.sha]);
    if (!result.ok) throw new CrewError("crew.lease_conflict", `could not release ${scope}: ${result.stderr || "lease changed"}`);
  }

  releaseTask(task: string, owner: string, force: boolean): CrewLease[] {
    const leases = this.forTask(task);
    if (leases.length === 0) throw new CrewError("crew.lease_missing", `task ${task} holds no leases`);
    for (const record of leases) {
      if (!force && record.lease.owner !== owner) {
        throw new CrewError("crew.lease_not_owner", `${record.lease.scope} is leased to ${record.lease.owner}, not ${owner}`);
      }
    }
    for (const record of leases) this.release(record.lease.scope, owner, task, true);
    return leases.map((record) => record.lease);
  }
}
