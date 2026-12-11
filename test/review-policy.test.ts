import { expect, test } from "bun:test";
import { authorThread, readReviewedBy, readReviewedHead, section, signBody } from "../src/review/body";
import { greenChecks, mergeConditions, signConditions, type CheckInfo, type PullSnapshot } from "../src/review/policy";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

function body(extra = ""): string {
  return [
    "## Goal",
    "Ship the review loop.",
    "",
    "## Ran",
    "bun test",
    "",
    "## Broke manually",
    "none",
    "",
    "## Not tried",
    "nothing",
    "",
    "## Agent",
    "Agent: capy / deepseek / thread MAGP-22",
    "",
    "Reviewed-head: ",
    "Reviewed-by:",
    extra,
  ].join("\n");
}

function pull(overrides: Partial<PullSnapshot> = {}): PullSnapshot {
  return { number: 57, head: HEAD, base: "main", state: "OPEN", body: signBody(body(), { head: HEAD, by: "SCO-9", ran: "bun test", broke: null, notTried: null }), ...overrides };
}

const green: CheckInfo[] = [
  { name: "ci", status: "completed", conclusion: "success" },
  { name: "reviewed-head", status: "completed", conclusion: "success" },
];

test("author, reviewer, and head parsers use the last signature", () => {
  const text = body(`Reviewed-head: ${OTHER}\nReviewed-head: ${HEAD}\nReviewed-by: SCO-9`);
  expect(authorThread(text)).toBe("MAGP-22");
  expect(readReviewedHead(text)).toBe(HEAD);
  expect(readReviewedBy(text)).toBe("SCO-9");
  expect(section(text, "Ran")).toBe("bun test");
  expect(section(text, "Broke manually")).toBe("none");
});

test("a placeholder-only section is empty, so merge cannot count it as Ran", () => {
  expect(section("## Ran\n\n```text\n$\n```\n", "Ran")).toBe("");
  expect(section("## Ran\n\n```text\n$\nbun test\n```\n", "Ran")).toBe("bun test");
});

test("signBody fills the fields and keeps the negative sections honest", () => {
  const signed = signBody(body(), { head: HEAD, by: "SCO-9", ran: "bun test\nbunx tsc --noEmit", broke: null, notTried: null });
  expect(signed).toContain(`Reviewed-head: ${HEAD}\nReviewed-by: SCO-9`);
  expect(section(signed, "Ran")).toBe("bun test\nbunx tsc --noEmit");
  expect(section(signed, "Broke manually")).toBe("none");
  expect(section(signed, "Not tried")).toBe("nothing");
});

test("greenChecks ignores the review check when signing but not when merging", () => {
  const redReview: CheckInfo[] = [{ name: "ci", status: "completed", conclusion: "success" }, { name: "reviewed-head", status: "completed", conclusion: "failure" }];
  expect(greenChecks(redReview, { includeReviewCheck: false })).toEqual([]);
  expect(greenChecks(redReview, { includeReviewCheck: true })).toEqual(["reviewed-head is failure"]);
  expect(greenChecks([{ name: "ci", status: "pending", conclusion: "" }], { includeReviewCheck: false })[0]).toContain("pending");
  expect(greenChecks([], { includeReviewCheck: false })[0]).toContain("no completed checks");

  const skippedBudget: CheckInfo[] = [
    { name: "ci", status: "completed", conclusion: "success" },
    { name: "budget", status: "completed", conclusion: "skipped" },
  ];
  expect(greenChecks(skippedBudget, { includeReviewCheck: true })).toEqual([]);
  expect(greenChecks([{ name: "budget", status: "completed", conclusion: "skipping" }], { includeReviewCheck: true })).toEqual([
    "no non-skipped successful check is recorded for the current head",
  ]);
  expect(greenChecks([{ name: "ci", status: "completed", conclusion: "failure" }, { name: "budget", status: "completed", conclusion: "skipped" }], { includeReviewCheck: true })).toContain("ci is failure");

  // GitHub can leave status=in_progress after the conclusion is written.
  expect(greenChecks([{ name: "ci", status: "in_progress", conclusion: "success" }], { includeReviewCheck: true })).toEqual([]);
  const pending = greenChecks([{ name: "ci", status: "in_progress", conclusion: "" }], { includeReviewCheck: true });
  expect(pending[0]).toBe("ci is in_progress");
  expect(pending).toContain("no non-skipped successful check is recorded for the current head");
});

test("signConditions refuses a same-thread reviewer and a red head", () => {
  expect(signConditions(pull(), green, HEAD, "SCO-9")).toEqual([]);
  expect(signConditions(pull(), green, OTHER, "SCO-9")[0]).toContain("PR head is");
  expect(signConditions(pull(), green, HEAD, "MAGP-22")[0]).toContain("author's own thread");
  expect(signConditions(pull(), [{ name: "ci", status: "completed", conclusion: "failure" }], HEAD, "SCO-9")[0]).toContain("ci is failure");
  expect(signConditions(pull(), green, HEAD, "not-a-thread")[0]).toContain("not a thread code");
});

test("mergeConditions requires every one of the five review facts", () => {
  expect(mergeConditions(pull(), green, "main")).toEqual([]);

  const noHead = body();
  expect(mergeConditions(pull({ body: noHead }), green, "main")[0]).toContain("no `Reviewed-head");

  const stale = body().replace("Reviewed-head: ", `Reviewed-head: ${OTHER}`);
  expect(mergeConditions(pull({ body: stale }), green, "main")[0]).toContain("does not match head");

  const same = body().replace("Reviewed-by:", "Reviewed-by: MAGP-22").replace("Reviewed-head: ", `Reviewed-head: ${HEAD}`);
  expect(mergeConditions(pull({ body: same }), green, "main")[0]).toContain("author's own thread");

  const noRan = body().replace("## Ran\nbun test", "## Ran").replace("Reviewed-head: ", `Reviewed-head: ${HEAD}`).replace("Reviewed-by:", "Reviewed-by: SCO-9");
  expect(mergeConditions(pull({ body: noRan }), green, "main")[0]).toContain("`## Ran` is empty");

  expect(mergeConditions(pull(), [{ name: "ci", status: "completed", conclusion: "cancelled" }], "main")[0]).toContain("ci is cancelled");
  expect(mergeConditions(pull(), green, "develop")[0]).toContain("not develop");
  expect(mergeConditions(pull({ state: "MERGED" }), green, "main")[0]).toContain("MERGED");
});
