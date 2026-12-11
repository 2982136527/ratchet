import { describe, expect, test } from "bun:test";
import {
  GateApiError,
  createFetchTransport,
  createGitHubEvidence,
  resolveToken,
  resolveGitHubToken,
  type GateEvidence,
  type GateReasonCode,
  type HttpTransport,
  type HttpResponse,
  type RunRequest,
  type WorkflowRef,
} from "../src/gate";

const SHA = "9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c";
const REPO = "o/r";

interface Call {
  url: string;
  headers: Record<string, string>;
}

type Reply = {
  match: (url: URL) => boolean;
  response: HttpResponse;
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, body: JSON.stringify(body) };
}

function transportOf(replies: Reply[]): HttpTransport & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async request(request) {
      calls.push({ url: request.url, headers: request.headers ?? {} });
      const url = new URL(request.url);
      const hit = replies.find((reply) => reply.match(url));
      if (hit === undefined) throw new Error(`unexpected request: ${request.url}`);
      return hit.response;
    },
  };
}

function client(replies: Reply[]): { evidence: GateEvidence; calls: Call[] } {
  const transport = transportOf(replies);
  return {
    evidence: createGitHubEvidence({ repo: REPO, token: "test-token", transport }),
    calls: transport.calls,
  };
}

function workflow(id: number, name: string): Record<string, unknown> {
  return { id, name, path: `.github/workflows/${name}.yml`, state: "active" };
}

function runFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    event: "push",
    head_branch: "main",
    head_sha: SHA,
    html_url: "https://github.com/o/r/actions/runs/1",
    created_at: "2026-12-10T18:00:00Z",
    completed_at: "2026-12-10T18:22:41Z",
    pull_requests: [],
    ...overrides,
  };
}

function request(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    sha: SHA,
    workflow: { name: "ci", id: 100, path: ".github/workflows/ci.yml" },
    event: "push",
    branch: "main",
    pr: null,
    createdSince: null,
    ...overrides,
  };
}

async function expectProblem(fn: () => unknown | Promise<unknown>, code: GateReasonCode): Promise<GateApiError> {
  try {
    await fn();
  } catch (caught) {
    expect(caught).toBeInstanceOf(GateApiError);
    const problem = caught as GateApiError;
    expect(problem.problem.code).toBe(code);
    return problem;
  }
  throw new Error(`expected ${code}, nothing was thrown`);
}

describe("workflow resolution", () => {
  test("matches the workflow name exactly and keeps the requested order", async () => {
    const { evidence } = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/actions/workflows`,
        response: json(200, {
          total_count: 3,
          workflows: [workflow(1, "ci"), workflow(2, "readme-pair"), workflow(3, "ci-extra")],
        }),
      },
    ]);
    const refs = await evidence.resolveWorkflows(["readme-pair", "ci"]);
    expect(refs.map((ref: WorkflowRef) => ref.name)).toEqual(["readme-pair", "ci"]);
    expect(refs[0]?.id).toBe(2);
    expect(refs[1]?.id).toBe(1);
  });

  test("an unknown name fails closed with gate.workflow_unknown", async () => {
    const { evidence } = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/actions/workflows`,
        response: json(200, { total_count: 1, workflows: [workflow(1, "ci")] }),
      },
    ]);
    const error = await expectProblem(() => evidence.resolveWorkflows(["release"]), "gate.workflow_unknown");
    expect(error.problem.message).toContain("release");
  });

  test("two workflows with the same name are ambiguous, not a guess", async () => {
    const { evidence } = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/actions/workflows`,
        response: json(200, { total_count: 2, workflows: [workflow(1, "ci"), workflow(2, "ci")] }),
      },
    ]);
    const error = await expectProblem(() => evidence.resolveWorkflows(["ci"]), "gate.workflow_unknown");
    expect(error.problem.message).toContain("2 workflows");
  });

  test("more than the pagination cap is ambiguous, not a partial match", async () => {
    const pages: Record<string, unknown[]> = {};
    for (let page = 1; page <= 5; page += 1) {
      pages[String(page)] = Array.from({ length: 100 }, (_, index) => workflow(page * 1000 + index, `wf-${page}-${index}`));
    }
    // Page-aware fake: 5 pages of 100 still cannot cover 600 workflows.
    const direct: HttpTransport = {
      async request(input) {
        const page = new URL(input.url).searchParams.get("page") ?? "1";
        return json(200, { total_count: 600, workflows: pages[page] ?? [] });
      },
    };
    const evidence = createGitHubEvidence({ repo: REPO, token: "test-token", transport: direct });
    await expectProblem(() => evidence.resolveWorkflows(["ci"]), "gate.evidence_ambiguous");
  });
});

describe("ancestor compare", () => {
  const reply = (status: string, extra: Record<string, unknown> = {}): Reply => ({
    match: (url) => url.pathname === `/repos/${REPO}/compare/${SHA}...main`,
    response: json(200, { status, ahead_by: 1, behind_by: 0, ...extra }),
  });

  test("ahead and identical are ancestors", async () => {
    expect(await client([reply("ahead")]).evidence.ancestor(SHA, "main")).toMatchObject({
      state: "ancestor",
      compareStatus: "ahead",
      aheadBy: 1,
    });
    expect((await client([reply("identical", { ahead_by: 0 })]).evidence.ancestor(SHA, "main")).state).toBe("ancestor");
  });

  test("behind and diverged are not ancestors", async () => {
    expect((await client([reply("behind")]).evidence.ancestor(SHA, "main")).state).toBe("not_ancestor");
    expect((await client([reply("diverged", { ahead_by: 2, behind_by: 3 })]).evidence.ancestor(SHA, "main")).state).toBe(
      "not_ancestor",
    );
  });

  test("an unknown compare status is ambiguous, exit 5 material", async () => {
    await expectProblem(() => client([reply("sideways")]).evidence.ancestor(SHA, "main"), "gate.evidence_ambiguous");
  });
});

describe("workflow runs", () => {
  const runsReply = (runs: unknown[], total = runs.length): Reply => ({
    match: (url) => url.pathname === `/repos/${REPO}/actions/workflows/100/runs`,
    response: json(200, { total_count: total, workflow_runs: runs }),
  });

  test("finds the exact-SHA completed/success push run on the branch", async () => {
    const { evidence } = client([
      runsReply([
        runFixture({ id: 1, conclusion: "cancelled" }),
        runFixture({ id: 2, url: "https://github.com/o/r/actions/runs/2" }),
      ]),
    ]);
    const found = await evidence.runs(request());
    expect(found.state).toBe("green");
    if (found.state === "green") {
      expect(found.run.runId).toBe(2);
      expect(found.run.event).toBe("push");
      expect(found.run.headBranch).toBe("main");
    }
  });

  test("cancelled-only and failure-only are not green", async () => {
    const cancelled = await client([
      runsReply([runFixture({ conclusion: "cancelled" }), runFixture({ id: 2, conclusion: "cancelled" })]),
    ]).evidence.runs(request());
    expect(cancelled).toMatchObject({ state: "none", kind: "not_success" });
    if (cancelled.state === "none") expect(cancelled.detail).toContain("completed/cancelled ×2");

    const failed = await client([runsReply([runFixture({ conclusion: "failure" })])]).evidence.runs(request());
    expect(failed).toMatchObject({ state: "none", kind: "not_success" });
  });

  test("a green push run on another branch is wrong_branch", async () => {
    const found = await client([runsReply([runFixture({ head_branch: "feat/side" })])]).evidence.runs(request());
    expect(found).toMatchObject({ state: "none", kind: "wrong_branch" });
    if (found.state === "none") expect(found.detail).toContain("feat/side");
  });

  test("a green pull_request run is not a push run", async () => {
    const found = await client([runsReply([runFixture({ event: "pull_request" })])]).evidence.runs(request());
    expect(found).toMatchObject({ state: "none", kind: "wrong_event" });
  });

  test("no runs at all is missing", async () => {
    const found = await client([runsReply([])]).evidence.runs(request());
    expect(found).toMatchObject({ state: "none", kind: "missing" });
  });

  test("an in-progress run is pending, not green", async () => {
    const found = await client([runsReply([runFixture({ status: "in_progress", conclusion: null })])]).evidence.runs(
      request(),
    );
    expect(found).toMatchObject({ state: "none", kind: "pending" });
  });

  test("a push run for a different SHA is not evidence", async () => {
    const found = await client([runsReply([runFixture({ head_sha: "b".repeat(40) })])]).evidence.runs(request());
    expect(found).toMatchObject({ state: "none", kind: "missing" });
  });

  test("more runs than the pagination cap is ambiguous, not green", async () => {
    const pageRuns: Record<string, unknown[]> = {};
    for (let page = 1; page <= 5; page += 1) {
      pageRuns[String(page)] = Array.from({ length: 100 }, (_, index) =>
        runFixture({ id: page * 1000 + index, conclusion: "cancelled" }),
      );
    }
    const direct: HttpTransport = {
      async request(input) {
        const page = new URL(input.url).searchParams.get("page") ?? "1";
        return json(200, { total_count: 600, workflow_runs: pageRuns[page] ?? [] });
      },
    };
    const evidence = createGitHubEvidence({ repo: REPO, token: "test-token", transport: direct });
    await expectProblem(() => evidence.runs(request()), "gate.evidence_ambiguous");
  });

  test("pull_request runs are filtered by pull_requests[].number", async () => {
    const prRequest = request({ event: "pull_request", pr: 7, createdSince: "2026-12-03T18:30:00Z" });
    const associated = await client([
      runsReply([
        runFixture({ id: 1, event: "pull_request", pull_requests: [{ number: 8 }] }),
        runFixture({ id: 2, event: "pull_request", pull_requests: [{ number: 7 }], head_branch: "feat/x" }),
      ]),
    ]).evidence.runs(prRequest);
    expect(associated.state).toBe("green");
    if (associated.state === "green") expect(associated.run.runId).toBe(2);

    const notAssociated = await client([
      runsReply([runFixture({ id: 1, event: "pull_request", pull_requests: [{ number: 8 }] })]),
    ]).evidence.runs(prRequest);
    expect(notAssociated).toMatchObject({ state: "none", kind: "missing" });
  });

  test("the legacy PR fallback accepts a run with no pull_requests[] when head_sha matches", async () => {
    const prRequest = request({ event: "pull_request", pr: 7, createdSince: "2026-12-03T18:30:00Z" });
    const found = await client([
      runsReply([runFixture({ event: "pull_request", pull_requests: [], head_sha: SHA })]),
    ]).evidence.runs(prRequest);
    expect(found.state).toBe("green");
  });

  test("the PR query uses the event and created window, never a merge SHA", async () => {
    const replies: Reply[] = [
      {
        match: (url) =>
          url.pathname === `/repos/${REPO}/actions/workflows/100/runs` &&
          url.searchParams.get("event") === "pull_request" &&
          url.searchParams.get("created") === ">=2026-12-03T18:30:00Z",
        response: json(200, { total_count: 0, workflow_runs: [] }),
      },
    ];
    const transport = transportOf(replies);
    const evidence = createGitHubEvidence({ repo: REPO, token: "test-token", transport });
    const found = await evidence.runs(request({ event: "pull_request", pr: 7, createdSince: "2026-12-03T18:30:00Z" }));
    expect(found.state).toBe("none");
    expect(transport.calls).toHaveLength(1);
    expect(new URL(transport.calls[0]!.url).searchParams.get("head_sha")).toBeNull();
  });
});

describe("tag and release checks", () => {
  test("404 means absent; 200 means present", async () => {
    const tagAbsent = client([
      { match: (url) => url.pathname === `/repos/${REPO}/git/ref/tags/v0.1.0`, response: json(404, { message: "Not Found" }) },
    ]);
    expect(await tagAbsent.evidence.tagExists("v0.1.0")).toBe(false);

    const tagPresent = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/git/ref/tags/v0.1.0`,
        response: json(200, { ref: "refs/tags/v0.1.0" }),
      },
    ]);
    expect(await tagPresent.evidence.tagExists("v0.1.0")).toBe(true);

    const releaseAbsent = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/releases/tags/v0.1.0`,
        response: json(404, { message: "Not Found" }),
      },
    ]);
    expect(await releaseAbsent.evidence.releaseExists("v0.1.0")).toBe(false);

    const releasePresent = client([
      {
        match: (url) => url.pathname === `/repos/${REPO}/releases/tags/v0.1.0`,
        response: json(200, { tag_name: "v0.1.0" }),
      },
    ]);
    expect(await releasePresent.evidence.releaseExists("v0.1.0")).toBe(true);
  });

  test("a 500 while checking a tag is an external error, not absent", async () => {
    const { evidence } = client([
      { match: (url) => url.pathname === `/repos/${REPO}/git/ref/tags/v0.1.0`, response: json(500, { message: "boom" }) },
    ]);
    await expectProblem(() => evidence.tagExists("v0.1.0"), "gate.api_error");
  });
});

describe("GitHub error classification", () => {
  const path = `/repos/${REPO}/actions/workflows`;

  async function classified(status: number, headers: Record<string, string> = {}, body: unknown = { message: "nope" }) {
    const { evidence } = client([{ match: (url) => url.pathname === path, response: json(status, body, headers) }]);
    return expectProblem(() => evidence.resolveWorkflows(["ci"]), statusCodeToReason(status, headers, body));
  }

  test("401 is unauthorized", async () => {
    await classified(401);
  });

  test("403 without a rate-limit signal is forbidden", async () => {
    await classified(403);
  });

  test("403 with x-ratelimit-remaining: 0 is rate_limited and carries the reset time", async () => {
    const reset = Date.UTC(2026, 11, 10, 5, 0, 0) / 1000;
    const error = await classified(403, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(reset),
    });
    expect(error.problem.code).toBe("gate.rate_limited");
    expect(error.problem.resetAt).toBe("2026-12-10T05:00:00Z");
  });

  test("429 with retry-after is rate_limited", async () => {
    const error = await classified(429, { "retry-after": "60" });
    expect(error.problem.code).toBe("gate.rate_limited");
    expect(error.problem.retryAfterSeconds).toBe(60);
  });

  test("500 is api_error", async () => {
    await classified(500);
  });

  test("invalid JSON on 200 is api_error, not an empty list", async () => {
    const { evidence } = client([
      { match: (url) => url.pathname === path, response: { status: 200, headers: {}, body: "<html>nope</html>" } },
    ]);
    await expectProblem(() => evidence.resolveWorkflows(["ci"]), "gate.api_error");
  });

  test("a missing workflows[] is api_error, not zero workflows", async () => {
    const { evidence } = client([{ match: (url) => url.pathname === path, response: json(200, { total_count: 0 }) }]);
    await expectProblem(() => evidence.resolveWorkflows(["ci"]), "gate.api_error");
  });

  test("the token never appears in an error message", async () => {
    const transport = transportOf([
      { match: (url) => url.pathname === path, response: json(401, { message: "Bad credentials" }) },
    ]);
    const evidence = createGitHubEvidence({ repo: REPO, token: "super-secret-token", transport });
    const error = await expectProblem(() => evidence.resolveWorkflows(["ci"]), "gate.unauthorized");
    expect(error.problem.message.includes("super-secret-token")).toBe(false);
    expect(transport.calls[0]?.headers.Authorization).toBe("Bearer super-secret-token");
  });
});

describe("fetch transport", () => {
  test("returns status, lower-cased headers, and the body", async () => {
    const transport = createFetchTransport({
      fetch: async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { "X-RateLimit-Remaining": "9", "Content-Type": "application/json" },
        }),
    });
    const response = await transport.request({ url: "https://api.github.com/x" });
    expect(response.status).toBe(200);
    expect(response.headers["x-ratelimit-remaining"]).toBe("9");
    expect(response.body).toBe('{"ok":true}');
  });

  test("a failed fetch is gate.network", async () => {
    const transport = createFetchTransport({
      fetch: async () => {
        throw new Error("boom");
      },
    });
    const error = await expectProblem(() => transport.request({ url: "https://api.github.com/x" }), "gate.network");
    expect(error.problem.message).toContain("cannot reach api.github.com");
  });
});

function statusCodeToReason(status: number, headers: Record<string, string>, body: unknown): GateReasonCode {
  if (status === 401) return "gate.unauthorized";
  if (status === 429) return "gate.rate_limited";
  if (status === 403) {
    const message =
      typeof body === "object" && body !== null && "message" in body ? String((body as { message: unknown }).message) : "";
    return headers["x-ratelimit-remaining"] === "0" || headers["retry-after"] !== undefined || /rate limit/i.test(message)
      ? "gate.rate_limited"
      : "gate.forbidden";
  }
  if (status === 404) return "gate.not_found";
  return "gate.api_error";
}

describe("token resolution", () => {
  test("RATCHET_GITHUB_TOKEN wins over GH_TOKEN and GITHUB_TOKEN", () => {
    expect(resolveToken({ RATCHET_GITHUB_TOKEN: "a", GH_TOKEN: "b", GITHUB_TOKEN: "c" })).toEqual({
      token: "a",
      source: "RATCHET_GITHUB_TOKEN",
    });
    expect(resolveToken({ GH_TOKEN: "b", GITHUB_TOKEN: "c" })).toEqual({ token: "b", source: "GH_TOKEN" });
    expect(resolveToken({ GITHUB_TOKEN: "c" })).toEqual({ token: "c", source: "GITHUB_TOKEN" });
  });

  test("empty values are skipped; no token is null", () => {
    expect(resolveToken({ GH_TOKEN: "   ", GITHUB_TOKEN: "c" })).toEqual({ token: "c", source: "GITHUB_TOKEN" });
    expect(resolveToken({})).toBeNull();
  });

  test("control characters and quotes are rejected, never sent", async () => {
    await expectProblem(() => resolveToken({ GH_TOKEN: "abc\ndef" }), "gate.token_invalid");
    await expectProblem(() => resolveToken({ GH_TOKEN: 'abc"def' }), "gate.token_invalid");
  });
});

describe("resolveGitHubToken", () => {
  test("an environment token always wins and never calls gh", () => {
    const calls: string[] = [];
    const found = resolveGitHubToken({
      env: { GH_TOKEN: "env-token" },
      readGhAuthToken: () => {
        calls.push("gh");
        return "keyring-token";
      },
    });
    expect(found).toEqual({ token: "env-token", source: "GH_TOKEN" });
    expect(calls).toEqual([]);
  });

  test("falls back to gh auth token when the environment is empty", () => {
    expect(resolveGitHubToken({ env: {}, readGhAuthToken: () => "keyring-token\n" })).toEqual({
      token: "keyring-token",
      source: "gh auth token",
    });
  });

  test("RATCHET_NO_KEYRING=1 disables the fallback; 0 keeps it", () => {
    expect(
      resolveGitHubToken({ env: { RATCHET_NO_KEYRING: "1" }, readGhAuthToken: () => "keyring-token" }),
    ).toBeNull();
    expect(
      resolveGitHubToken({ env: { RATCHET_NO_KEYRING: "0" }, readGhAuthToken: () => "keyring-token" }),
    ).toEqual({ token: "keyring-token", source: "gh auth token" });
  });

  test("allowKeyring=false is the offline doctor path", () => {
    expect(
      resolveGitHubToken({ env: {}, allowKeyring: false, readGhAuthToken: () => "keyring-token" }),
    ).toBeNull();
  });

  test("empty or missing gh output is no token", () => {
    expect(resolveGitHubToken({ env: {}, readGhAuthToken: () => "  \n" })).toBeNull();
    expect(resolveGitHubToken({ env: {}, readGhAuthToken: () => null })).toBeNull();
  });

  test("a gh token with control characters is rejected, never sent", async () => {
    await expectProblem(
      () => resolveGitHubToken({ env: {}, readGhAuthToken: () => "abc\ndef" }),
      "gate.token_invalid",
    );
  });
});

