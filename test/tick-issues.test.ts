import { expect, test } from "bun:test";
import type { FetchLike } from "../src/gate/http";
import type { Entry } from "../src/ledger/model";
import {
  CANDIDATE_LABEL,
  candidateIssueBody,
  createIssueTracker,
  GitHubIssueTracker,
  syncCandidateIssues,
  TickIssueError,
  type CandidateIssue,
} from "../src/tick/issues";

const SHA = "a".repeat(40);

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "L-release-0123456789ab",
    statement: "a revert removed the queue guard",
    why: "The same guard was reverted once; without a rule it will be re-added and removed again.",
    kind: "seen",
    class_key: "revert-queue-guard",
    severity: "S2",
    evidence: [
      {
        type: "pr",
        repo: "acme/app",
        number: 9,
        url: "https://github.com/acme/app/pull/9",
        observed_at: "2026-12-05T00:00:00Z",
        note: "tick:T-acme_app-20261210T0000Z",
      },
    ],
    dates: ["2026-12-05"],
    since: null,
    last_verified: null,
    last_evidence_at: "2026-12-05T00:00:00Z",
    state: "candidate",
    owner: "role:release-owner",
    shard: "release",
    cross_refs: [],
    created_by: "alice",
    author_agent: null,
    source: null,
    attested_at_commit: null,
    promoted: null,
    retired: null,
    supersedes: [],
    legacy: null,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

interface FakeState {
  issues: CandidateIssue[];
  labels: string[];
  requests: Array<{ method: string; path: string; body: unknown }>;
  next: number;
}

function fakeFetch(state: FakeState): FetchLike {
  return async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    state.requests.push({ method, path: `${url.pathname}${url.search}`, body });
    if (method === "GET" && url.pathname.endsWith("/issues")) {
      return new Response(JSON.stringify(state.issues), { status: 200 });
    }
    if (method === "GET" && url.pathname.endsWith("/labels")) {
      return new Response(JSON.stringify(state.labels.map((name) => ({ name }))), { status: 200 });
    }
    if (method === "POST" && url.pathname.endsWith("/issues")) {
      const issue = {
        number: state.next++,
        state: "open",
        title: String((body as Record<string, unknown> | null)?.title ?? ""),
        body: String((body as Record<string, unknown> | null)?.body ?? ""),
        labels: Array.isArray((body as Record<string, unknown> | null)?.labels)
          ? ((body as Record<string, unknown>).labels as string[])
          : [],
        url: `https://github.com/acme/app/issues/${state.next - 1}`,
      };
      state.issues.push(issue);
      return new Response(JSON.stringify({ number: issue.number, html_url: issue.url }), { status: 201 });
    }
    const match = /\/issues\/(\d+)(?:\/comments)?$/.exec(url.pathname);
    if (match !== null) {
      const number = Number(match[1]);
      const issue = state.issues.find((item) => item.number === number);
      if (method === "POST" && url.pathname.endsWith("/comments")) {
        if (issue !== undefined) issue.body += `\n${String((body as Record<string, unknown> | null)?.body ?? "")}`;
        return new Response("{}", { status: 201 });
      }
      if (method === "PATCH" && issue !== undefined) {
        issue.state = "closed";
        return new Response(JSON.stringify({ state: "closed" }), { status: 200 });
      }
    }
    return new Response("{}", { status: 404 });
  };
}

test("the GitHub client opens two candidates, deduplicates a rerun, and closes a promoted one", async () => {
  const state: FakeState = { issues: [], labels: [CANDIDATE_LABEL, "P0", "P1", "P2"], requests: [], next: 100 };
  const tracker = new GitHubIssueTracker({
    repo: "acme/app",
    token: "test-token",
    apiBase: "https://api.github.test",
    fetchImpl: fakeFetch(state),
  });
  const first = entry();
  const second = entry({ id: "L-verification-aaaaaaaaaaaa", statement: "main stayed red for a day", severity: "S1", class_key: "red-ci" });
  const result = await syncCandidateIssues(tracker, [first, second], {
    tickId: "T-acme_app-20261210T0000Z",
    signals: new Map([
      [first.id, "S1"],
      [second.id, "S3"],
    ]),
  });
  expect(result).toMatchObject({ created: 2, closed: 0, skipped_labels: [] });
  expect(state.issues).toHaveLength(2);
  expect(state.issues[0]?.body).toContain(`<!-- ratchet:candidate:${first.id} -->`);
  expect(state.issues[0]?.body).toContain("pull request #9");
  expect(state.issues[0]?.body).toContain("signal: S1");
  expect(state.issues[1]?.labels).toEqual([CANDIDATE_LABEL, "P0"]);

  const again = await syncCandidateIssues(tracker, [first, second], { tickId: "T-acme_app-20261210T0000Z", signals: new Map() });
  expect(again).toMatchObject({ created: 0, closed: 0 });
  expect(state.issues).toHaveLength(2);

  const promoted = entry({
    state: "promoted",
    promoted: {
      rule_id: "R-release-0123456789ab",
      at: "2026-12-11T00:00:00Z",
      by: "alice",
      review_basis: "agent",
      reviewed_by: null,
      verified_by: "MAGP-1",
      pr: "acme/app#123",
    },
  });
  const closed = await syncCandidateIssues(tracker, [promoted, second], { tickId: "T-acme_app-20261211T0000Z", signals: new Map() });
  expect(closed.closed).toBe(1);
  expect(state.issues[0]?.state).toBe("closed");
  expect(state.issues[0]?.body).toContain("was promoted to rule `R-release-0123456789ab`");

  const retired = entry({
    id: second.id,
    state: "retired",
    retired: {
      reason: "merged",
      at: "2026-12-12T00:00:00Z",
      by: "alice",
      reviewed_by: null,
      replaced_by: null,
      pr: "acme/app#124",
      note: null,
    },
  });
  const closedRetired = await syncCandidateIssues(tracker, [promoted, retired], { tickId: "T-acme_app-20261212T0000Z", signals: new Map() });
  expect(closedRetired.closed).toBe(1);
  expect(state.issues[1]?.state).toBe("closed");
  expect(state.issues[1]?.body).toContain("was retired (merged)");
});

test("missing labels skip the label and warn instead of failing", async () => {
  const state: FakeState = { issues: [], labels: [CANDIDATE_LABEL], requests: [], next: 200 };
  const tracker = new GitHubIssueTracker({
    repo: "acme/app",
    token: "test-token",
    apiBase: "https://api.github.test",
    fetchImpl: fakeFetch(state),
  });
  const result = await syncCandidateIssues(tracker, [entry()], { tickId: "T-acme_app-20261210T0000Z" });
  expect(result.created).toBe(1);
  expect(result.skipped_labels).toEqual(["P1"]);
  expect(state.issues[0]?.labels).toEqual([CANDIDATE_LABEL]);
  expect(state.issues[0]?.body).toContain("Labels not applied");
});

test("a missing token fails before any issue API call", () => {
  const saved = { token: process.env.RATCHET_GITHUB_TOKEN, gh: process.env.GH_TOKEN, github: process.env.GITHUB_TOKEN, noKeyring: process.env.RATCHET_NO_KEYRING };
  delete process.env.RATCHET_GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  process.env.RATCHET_NO_KEYRING = "1";
  try {
    let code = "";
    try {
      createIssueTracker("acme/app");
    } catch (caught) {
      code = caught instanceof TickIssueError ? caught.code : String(caught);
    }
    expect(code).toBe("tick.issues_token_missing");
  } finally {
    if (saved.token === undefined) delete process.env.RATCHET_GITHUB_TOKEN; else process.env.RATCHET_GITHUB_TOKEN = saved.token;
    if (saved.gh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = saved.gh;
    if (saved.github === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = saved.github;
    if (saved.noKeyring === undefined) delete process.env.RATCHET_NO_KEYRING; else process.env.RATCHET_NO_KEYRING = saved.noKeyring;
  }
});

test("a malformed token fails with an instruction instead of an internal error", () => {
  const saved = { token: process.env.RATCHET_GITHUB_TOKEN, noKeyring: process.env.RATCHET_NO_KEYRING };
  process.env.RATCHET_GITHUB_TOKEN = "bad\ttoken";
  try {
    let code = "";
    try {
      createIssueTracker("acme/app");
    } catch (caught) {
      code = caught instanceof TickIssueError ? caught.code : String(caught);
    }
    expect(code).toBe("tick.issues_token_invalid");
  } finally {
    if (saved.token === undefined) delete process.env.RATCHET_GITHUB_TOKEN; else process.env.RATCHET_GITHUB_TOKEN = saved.token;
    if (saved.noKeyring === undefined) delete process.env.RATCHET_NO_KEYRING; else process.env.RATCHET_NO_KEYRING = saved.noKeyring;
  }
});

test("candidateIssueBody includes the marker, evidence, scanner, and why", () => {
  const base = entry();
  const body = candidateIssueBody(
    {
      ...base,
      evidence: [
        ...base.evidence,
        { type: "check_run", repo: "acme/app", run_id: "123", sha: SHA, url: "https://github.com/acme/app/actions/runs/123", observed_at: "2026-12-05T00:00:00Z" },
      ],
    },
    { signal: "S1", labels: [CANDIDATE_LABEL, "P1"] },
  );
  expect(body).toContain(`<!-- ratchet:candidate:${base.id} -->`);
  expect(body).toContain("pull request #9");
  expect(body).toContain(`check run \`123\` on \`${SHA}\``);
  expect(body).toContain("signal: S1");
  expect(body).not.toContain("no evidence");
  expect(body).toContain(base.why);
});
