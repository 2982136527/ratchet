import { describe, expect, test } from "bun:test";
import {
  GateApiError,
  exitCodeFor,
  failureFor,
  runGate,
  type FailureContext,
  type GateEvidence,
  type GateFailure,
  type GateRunInput,
  type GateRunResult,
} from "../src/gate";
import { renderError } from "../src/cli/output";
import type { CliError } from "../src/cli/types";

const SHA = "9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c";
const OTHER_SHA = "1b1bedc667a14fdb0e36a12c38a95fc93e18f5e1";
const RUN_URL = "https://github.com/2982136527/ratchet/actions/runs/48632599253";

const CONTEXT: FailureContext = {
  repo: "2982136527/ratchet",
  sha: SHA,
  workflows: ["ci"],
  event: "push",
  branch: "main",
  defaultBranch: "main",
  tag: null,
  pr: null,
};

function runInput(overrides: Partial<GateRunInput> = {}): GateRunInput {
  return {
    sha: SHA,
    requireAncestor: true,
    defaultBranch: "main",
    workflows: ["ci"],
    repo: "2982136527/ratchet",
    event: "push",
    pr: null,
    branch: "main",
    tag: null,
    ...overrides,
  };
}

function fakeEvidence(overrides: Partial<GateEvidence> = {}): GateEvidence {
  return {
    resolveWorkflows: async (names) =>
      names.map((name, index) => ({ name, id: 448871855 + index, path: `.github/workflows/${name}.yml` })),
    ancestor: async () => ({ state: "ancestor", compareStatus: "ahead", aheadBy: 1, behindBy: 0 }),
    pullRequest: async () => ({ sha: SHA, updatedAt: "2026-12-10T18:30:00Z" }),
    runs: async () => ({
      state: "green",
      run: {
        workflow: "ci",
        workflowId: 448871855,
        runId: 48632599253,
        runAttempt: 1,
        status: "completed",
        conclusion: "success",
        event: "push",
        headBranch: "main",
        headSha: SHA,
        completedAt: "2026-12-10T18:22:41Z",
        url: RUN_URL,
      },
    }),
    tagExists: async () => false,
    releaseExists: async () => false,
    ...overrides,
  };
}

function problemResult(
  code: GateReasonCode,
  message: string,
  problem?: GateRunResult["problem"],
): GateRunResult {
  return {
    status: "unknown",
    code,
    sha: SHA,
    message,
    problem: problem ?? { code, message },
    workflows: [],
    tag: { checked: false },
  };
}

type GateReasonCode = Exclude<GateRunResult["code"], "ok">;

describe("runGate verdicts", () => {
  test("green: an exact-SHA completed/success push run on the default branch", async () => {
    const outcome = await runGate(runInput(), fakeEvidence());
    expect(outcome.status).toBe("green");
    expect(outcome.code).toBe("ok");
    expect(exitCodeFor(outcome)).toBe(0);
    expect(outcome.runs?.[0]?.runId).toBe(48632599253);
    expect(outcome.runs?.[0]?.url).toBe(RUN_URL);
    expect(outcome.workflows[0]?.green).toBe(true);
  });

  test("cancelled-only: a cancelled run is not green", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({
          state: "none",
          kind: "not_success",
          detail: "push runs on main: completed/cancelled ×2",
          candidates: [
            {
              runId: 1,
              runAttempt: 1,
              status: "completed",
              conclusion: "cancelled",
              event: "push",
              headBranch: "main",
              url: "https://github.com/2982136527/ratchet/actions/runs/1",
            },
          ],
        }),
      }),
    );
    expect(outcome.status).toBe("not_green");
    expect(outcome.code).toBe("gate.not_green");
    expect(outcome.detailKind).toBe("not_success");
    expect(exitCodeFor(outcome)).toBe(4);
    expect(outcome.message).toContain("cancelled");
  });

  test("failure: a completed/failure run is not green", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({
          state: "none",
          kind: "not_success",
          detail: "push runs on main: completed/failure ×1",
          candidates: [],
        }),
      }),
    );
    expect(outcome.status).toBe("not_green");
    expect(outcome.detailKind).toBe("not_success");
    expect(exitCodeFor(outcome)).toBe(4);
  });

  test("not-on-default-branch: a green run on another branch is not evidence", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({
          state: "none",
          kind: "wrong_branch",
          detail: "a completed/success push run exists only on feat/side, not main",
          candidates: [],
        }),
      }),
    );
    expect(outcome.status).toBe("not_green");
    expect(outcome.detailKind).toBe("wrong_branch");
    expect(exitCodeFor(outcome)).toBe(4);
    expect(outcome.message).toContain("feat/side");
  });

  test("missing-run: no run at all for the exact SHA", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({ state: "none", kind: "missing", detail: "no workflow run exists for this SHA", candidates: [] }),
      }),
    );
    expect(outcome.status).toBe("not_green");
    expect(outcome.detailKind).toBe("missing");
    expect(exitCodeFor(outcome)).toBe(4);
  });

  test("ambiguous: duplicate workflow names are refused, not guessed", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        resolveWorkflows: async () => {
          throw new GateApiError({
            code: "gate.workflow_unknown",
            message: "2 workflows in 2982136527/ratchet are named `ci` (ids 1, 2); refusing to guess which one is the gate",
          });
        },
      }),
    );
    expect(outcome.status).toBe("unknown");
    expect(outcome.code).toBe("gate.workflow_unknown");
    expect(exitCodeFor(outcome)).toBe(3);
  });

  test("ambiguity in the evidence stream fails closed with exit 5", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        runs: async () => {
          throw new GateApiError({
            code: "gate.evidence_ambiguous",
            message: "GitHub reported 700 runs for ci but only 500 could be read; refusing to classify a partial list",
          });
        },
      }),
    );
    expect(outcome.status).toBe("unknown");
    expect(outcome.code).toBe("gate.evidence_ambiguous");
    expect(exitCodeFor(outcome)).toBe(5);
  });

  test("not an ancestor: exit 4 with the compare status", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        ancestor: async () => ({ state: "not_ancestor", compareStatus: "behind", aheadBy: 0, behindBy: 2 }),
      }),
    );
    expect(outcome.status).toBe("not_ancestor");
    expect(outcome.code).toBe("gate.not_ancestor");
    expect(exitCodeFor(outcome)).toBe(4);
    expect(outcome.ancestorDetail).toContain("behind");
  });

  test("ancestor API failure is unknown, exit 5", async () => {
    const outcome = await runGate(
      runInput(),
      fakeEvidence({
        ancestor: async () => {
          throw new GateApiError({ code: "gate.rate_limited", message: "GitHub rate limit hit (HTTP 403)" });
        },
      }),
    );
    expect(outcome.status).toBe("unknown");
    expect(outcome.code).toBe("gate.rate_limited");
    expect(exitCodeFor(outcome)).toBe(5);
  });

  test("a green SHA with an existing tag is a conflict, exit 6", async () => {
    const outcome = await runGate(runInput({ tag: "v0.1.0" }), fakeEvidence({ tagExists: async () => true }));
    expect(outcome.status).toBe("conflict");
    expect(outcome.code).toBe("gate.tag_exists");
    expect(exitCodeFor(outcome)).toBe(6);
    expect(outcome.tag.exists).toBe(true);
  });

  test("a green SHA with an existing release is a conflict, exit 6", async () => {
    const outcome = await runGate(runInput({ tag: "v0.1.0" }), fakeEvidence({ releaseExists: async () => true }));
    expect(outcome.status).toBe("conflict");
    expect(outcome.code).toBe("gate.release_exists");
    expect(exitCodeFor(outcome)).toBe(6);
  });

  test("pull_request: the PR head must equal --sha", async () => {
    const outcome = await runGate(
      runInput({ event: "pull_request", pr: 7 }),
      fakeEvidence({ pullRequest: async () => ({ sha: OTHER_SHA, updatedAt: "2026-12-10T18:30:00Z" }) }),
    );
    expect(outcome.status).toBe("conflict");
    expect(outcome.code).toBe("gate.pr_head_mismatch");
    expect(exitCodeFor(outcome)).toBe(6);
  });

  test("pull_request: a green run associated with the PR is accepted", async () => {
    const outcome = await runGate(
      runInput({ event: "pull_request", pr: 7 }),
      fakeEvidence({
        pullRequest: async () => ({ sha: SHA, updatedAt: "2026-12-10T18:30:00Z" }),
        runs: async () => ({
          state: "green",
          run: {
            workflow: "ci",
            runId: 42,
            runAttempt: 1,
            status: "completed",
            conclusion: "success",
            event: "pull_request",
            headBranch: "feat/x",
            headSha: SHA,
            completedAt: "2026-12-10T18:22:41Z",
            url: "https://github.com/2982136527/ratchet/actions/runs/42",
          },
        }),
      }),
    );
    expect(outcome.status).toBe("green");
    expect(outcome.code).toBe("ok");
  });
});

test("a missing git prerequisite is exit 5, not an internal error", () => {
  expect(exitCodeFor(problemResult("gate.git_missing", "git is required"))).toBe(5);
});

describe("failure messages are repair instructions", () => {
  const cases: Array<{
    snapshot: string;
    outcome: () => Promise<GateRunResult>;
    context?: Partial<FailureContext>;
  }> = [];

  function add(snapshot: string, outcome: () => Promise<GateRunResult>, context: Partial<FailureContext> = {}): void {
    cases.push({ snapshot, outcome, context });
  }

  add("gate gate.not_green cancelled", () =>
    runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({
          state: "none",
          kind: "not_success",
          detail: "push runs on main: completed/cancelled ×2",
          candidates: [],
        }),
      }),
    ),
  );

  add("gate gate.not_green missing", () =>
    runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({ state: "none", kind: "missing", detail: "no workflow run exists for this SHA", candidates: [] }),
      }),
    ),
  );

  add("gate gate.not_green wrong-branch", () =>
    runGate(
      runInput(),
      fakeEvidence({
        runs: async () => ({
          state: "none",
          kind: "wrong_branch",
          detail: "a completed/success push run exists only on feat/x, not main",
          candidates: [],
        }),
      }),
    ),
  );

  add("gate gate.not_ancestor not-ancestor", () =>
    runGate(
      runInput(),
      fakeEvidence({ ancestor: async () => ({ state: "not_ancestor", compareStatus: "diverged", aheadBy: 0, behindBy: 3 }) }),
    ),
  );

  add("gate gate.workflow_unknown workflow-unknown", () =>
    runGate(
      runInput(),
      fakeEvidence({
        resolveWorkflows: async () => {
          throw new GateApiError({ code: "gate.workflow_unknown", message: "2 workflows are named `ci` (ids 1, 2)" });
        },
      }),
    ),
  );

  add(
    "gate gate.tag_exists tag-exists",
    () => runGate(runInput({ tag: "v0.1.0" }), fakeEvidence({ tagExists: async () => true })),
    { tag: "v0.1.0" },
  );

  add(
    "gate gate.release_exists release-exists",
    () => runGate(runInput({ tag: "v0.1.0" }), fakeEvidence({ releaseExists: async () => true })),
    { tag: "v0.1.0" },
  );

  add(
    "gate gate.pr_head_mismatch pr-head-mismatch",
    () =>
      runGate(
        runInput({ event: "pull_request", pr: 7 }),
        fakeEvidence({ pullRequest: async () => ({ sha: OTHER_SHA, updatedAt: "2026-12-10T18:30:00Z" }) }),
      ),
    { event: "pull_request", pr: 7 },
  );

  add("gate gate.git_missing git-missing", async () =>
    problemResult("gate.git_missing", "git is required to locate the repository; install git or pass --no-require-ancestor"),
  );

  add("gate gate.token_missing token-missing", async () =>
    problemResult("gate.token_missing", "no GitHub token found in RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN"),
  );

  add("gate gate.rate_limited rate-limited", async () =>
    problemResult("gate.rate_limited", "GitHub rate limit hit (HTTP 403); retry after 2026-12-11T05:00:00Z", {
      code: "gate.rate_limited",
      message: "GitHub rate limit hit (HTTP 403); retry after 2026-12-11T05:00:00Z",
      status: 403,
      resetAt: "2026-12-11T05:00:00Z",
      retryAfterSeconds: null,
    }),
  );

  add("gate gate.forbidden forbidden", async () =>
    problemResult("gate.forbidden", "GitHub returned 403 for /repos/2982136527/ratchet/actions/workflows"),
  );

  add("gate gate.unauthorized unauthorized", async () =>
    problemResult("gate.unauthorized", "GitHub rejected the token (HTTP 401)"),
  );

  add("gate gate.not_found not-found", async () =>
    problemResult("gate.not_found", "GitHub returned 404 for /repos/2982136527/ratchet/actions/workflows"),
  );

  add("gate gate.network network", async () =>
    problemResult("gate.network", "cannot reach api.github.com: fetch failed"),
  );

  add("gate gate.api_error api-error", async () =>
    problemResult("gate.api_error", "GitHub returned invalid JSON for /repos/2982136527/ratchet/actions/workflows"),
  );

  add("gate gate.evidence_ambiguous evidence-ambiguous", async () =>
    problemResult("gate.evidence_ambiguous", "GitHub reported 700 runs but only 500 could be read"),
  );

  for (const item of cases) {
    test(`shape and snapshot: ${item.snapshot}`, async () => {
      const failure = failureFor(await item.outcome(), { ...CONTEXT, ...item.context });
      assertShape(failure);
      const rendered = renderError(failure as CliError);
      expect(rendered).toMatchSnapshot(item.snapshot);
    });
  }
});

function assertShape(failure: GateFailure): void {
  expect(failure.message.length).toBeLessThanOrEqual(120);
  expect(failure.why.length).toBeLessThanOrEqual(500);
  const total =
    failure.message.length + failure.why.length + failure.where.length + failure.what.length + failure.how.length;
  expect(total).toBeLessThanOrEqual(2000);

  const rendered = renderError(failure as CliError);
  const first = rendered.split("\n")[0] ?? "";
  expect(first.startsWith(`[ratchet:${failure.code}] `)).toBe(true);

  const labels = ["Why it is expensive:", "Where to fix:", "What to write:", "How to verify:"];
  const positions = labels.map((label) => rendered.indexOf(label));
  for (const [index, position] of positions.entries()) {
    expect(position).toBeGreaterThan(0);
    expect(rendered.split(labels[index] as string).length - 1).toBe(1);
  }
  expect(positions).toEqual([...positions].sort((a, b) => a - b));

  expect(/[0-9#]|https?:\/\/|用户|发布|数据|回滚|崩溃|资损/.test(failure.why)).toBe(true);
  expect(/\/|\.[a-z]{2,4}\b/.test(failure.where)).toBe(true);
  expect(/^(ratchet|bun|npm|pnpm|go|cargo|gh|git|make|pytest)\b/.test(failure.how)).toBe(true);

  for (const forbidden of ["TODO", "FIXME", "fix this", "something went wrong", "请检查配置"]) {
    expect(rendered.includes(forbidden)).toBe(false);
  }
}
