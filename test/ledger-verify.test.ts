import { expect, test } from "bun:test";
import type { GitHubResponse, GitHubTransport } from "../src/ledger/github";
import type { Entry } from "../src/ledger/model";
import { verifyPromotedEntries } from "../src/ledger/verify";

const REPO = "acme/app";
const ATTESTED = "c".repeat(40);

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "L-release-0001",
    statement: "Tag only exact green SHAs.",
    why: "170 tags shipped unverified trees; rollback took 40 minutes.",
    kind: "seen",
    class_key: "release-exact-sha",
    severity: "S2",
    evidence: [
      { type: "check_run", repo: REPO, run_id: "12345", observed_at: "2026-10-01T12:00:00Z" },
      { type: "pr", repo: REPO, number: 42, observed_at: "2026-10-02T12:00:00Z" },
    ],
    dates: ["2026-10-01", "2026-10-02"],
    since: null,
    last_verified: null,
    last_evidence_at: "2026-10-02T12:00:00Z",
    state: "promoted",
    owner: "role:release-owner",
    shard: "release",
    cross_refs: [],
    created_by: "alice",
    author_agent: null,
    source: null,
    attested_at_commit: ATTESTED,
    promoted: {
      rule_id: "R-release-0001",
      at: "2026-10-03T12:00:00Z",
      by: "alice",
      review_basis: "self",
      reviewed_by: null,
      verified_by: null,
      pr: "acme/app#42",
    },
    retired: null,
    supersedes: [],
    legacy: null,
    version: 2,
    created_at: "2026-10-01T12:00:00Z",
    updated_at: "2026-10-03T12:00:00Z",
    ...overrides,
  };
}

function transport(routes: Record<string, GitHubResponse>): GitHubTransport {
  return {
    async get(path: string): Promise<GitHubResponse> {
      return routes[path] ?? { status: 404, body: null };
    },
  };
}

function healthy(): Record<string, GitHubResponse> {
  return {
    [`/repos/${REPO}/actions/runs/12345`]: { status: 200, body: { id: 12345 } },
    [`/repos/${REPO}/pulls/42`]: { status: 200, body: { number: 42 } },
    [`/repos/${REPO}/commits/${ATTESTED}`]: { status: 200, body: { author: { login: "alice" } } },
    [`/repos/${REPO}/compare/${ATTESTED}...main`]: { status: 200, body: { status: "ahead" } },
  };
}

function verify(routes: Record<string, GitHubResponse>, target = entry()) {
  return verifyPromotedEntries([target], { repo: REPO, defaultBranch: "main", transport: transport(routes) });
}

test("passes when every promoted evidence item still exists and the attestation is an ancestor by its author", async () => {
  const report = await verify(healthy());
  expect(report.failures).toEqual([]);
  expect(report.warnings).toEqual([]);
  expect(report.checked).toBe(1);
  expect(report.api_error).toBeNull();
});

test("fails with verify.evidence_missing when a referenced check run was deleted", async () => {
  const routes = healthy();
  delete routes[`/repos/${REPO}/actions/runs/12345`];
  const report = await verify(routes);
  expect(report.failures.map((item) => item.code)).toEqual(["verify.evidence_missing"]);
  expect(report.failures[0]?.message).toContain("check_run:acme/app@12345");
});

test("fails with verify.attestation_not_ancestor when the attestation is not on the default branch", async () => {
  const routes = healthy();
  routes[`/repos/${REPO}/compare/${ATTESTED}...main`] = { status: 200, body: { status: "diverged" } };
  const report = await verify(routes);
  expect(report.failures.map((item) => item.code)).toEqual(["verify.attestation_not_ancestor"]);
});

test("fails with verify.author_mismatch when the attestation commit was authored by someone else", async () => {
  const routes = healthy();
  routes[`/repos/${REPO}/commits/${ATTESTED}`] = { status: 200, body: { author: { login: "bob" } } };
  const report = await verify(routes);
  expect(report.failures.map((item) => item.code)).toEqual(["verify.author_mismatch"]);
});

test("accepts an agent login with the [bot] suffix and compares it to author_agent", async () => {
  const routes = healthy();
  routes[`/repos/${REPO}/commits/${ATTESTED}`] = { status: 200, body: { author: { login: "capy-ai[bot]" } } };
  const report = await verify(routes, entry({ author_agent: "capy-ai" }));
  expect(report.failures).toEqual([]);
});

test("warns with verify.attestation_missing when the entry has no attested_at_commit", async () => {
  const report = await verify(healthy(), entry({ attested_at_commit: null }));
  expect(report.failures).toEqual([]);
  expect(report.warnings.map((item) => item.code)).toEqual(["verify.attestation_missing"]);
});

test("fails closed with verify.api_error when GitHub denies the token", async () => {
  const routes = healthy();
  routes[`/repos/${REPO}/actions/runs/12345`] = { status: 403, body: { message: "rate limited" } };
  const report = await verify(routes);
  expect(report.failures).toEqual([]);
  expect(report.api_error).toContain("HTTP 403");
});

test("skips entries that are not promoted", async () => {
  const report = await verify(healthy(), entry({ state: "candidate", promoted: null }));
  expect(report.checked).toBe(0);
  expect(report.failures).toEqual([]);
});
