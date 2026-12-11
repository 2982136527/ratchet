import { expect, test } from "bun:test";
import { createReviewClient, ReviewClientError, type GhRunner } from "../src/review/github";
import { greenChecks } from "../src/review/policy";

const HEAD = "a".repeat(40);

function runner(checks: unknown[], calls: string[][] = []): GhRunner {
  return (args) => {
    calls.push(args);
    if (args[0] === "pr" && args[1] === "view") {
      return { code: 0, stdout: JSON.stringify({ headRefOid: HEAD }), stderr: "" };
    }
    if (args[0] === "api") {
      return { code: 0, stdout: JSON.stringify({ check_runs: checks }), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` };
  };
}

test("checks reads check-runs and keeps a conclusion when status is in_progress", async () => {
  const calls: string[][] = [];
  const client = createReviewClient(
    runner(
      [
        { id: 1, name: "ci", status: "completed", conclusion: "success", started_at: "2026-12-11T11:00:00Z" },
        { id: 2, name: "budget", status: "completed", conclusion: "skipped", started_at: "2026-12-11T11:00:00Z" },
        { id: 3, name: "doctor", status: "in_progress", conclusion: "success", started_at: "2026-12-11T11:00:00Z" },
      ],
      calls,
    ),
  );
  const checks = await client.checks("acme/app", 60);
  expect(checks).toEqual([
    { name: "ci", status: "completed", conclusion: "success" },
    { name: "budget", status: "completed", conclusion: "skipped" },
    { name: "doctor", status: "in_progress", conclusion: "success" },
  ]);
  expect(greenChecks(checks, { includeReviewCheck: true })).toEqual([]);
  expect(calls.some((args) => args[0] === "pr" && args[1] === "checks")).toBe(false);
  expect(calls.find((args) => args[0] === "api")?.[1]).toContain("/check-runs?per_page=100&filter=latest");
});

test("checks keeps an in_progress check with no conclusion pending", async () => {
  const client = createReviewClient(
    runner([
      { id: 1, name: "ci", status: "completed", conclusion: "success", started_at: "2026-12-11T11:00:00Z" },
      { id: 2, name: "doctor", status: "in_progress", conclusion: null, started_at: "2026-12-11T11:00:00Z" },
    ]),
  );
  const checks = await client.checks("acme/app", 60);
  expect(greenChecks(checks, { includeReviewCheck: true })).toEqual(["doctor is in_progress"]);
});

test("duplicate check names keep the newest run", async () => {
  const client = createReviewClient(
    runner([
      { id: 10, name: "ci", status: "completed", conclusion: "failure", started_at: "2026-12-11T11:00:00Z" },
      { id: 12, name: "ci", status: "completed", conclusion: "success", started_at: "2026-12-11T10:59:00Z" },
      { id: 11, name: "budget", status: "completed", conclusion: "skipped", started_at: "2026-12-11T11:00:00Z" },
    ]),
  );
  const checks = await client.checks("acme/app", 60);
  expect(checks.filter((check) => check.name === "ci")).toEqual([{ name: "ci", status: "completed", conclusion: "success" }]);
});

test("check-runs API failures become ReviewClientError", async () => {
  const client = createReviewClient(() => ({ code: 1, stdout: "", stderr: "HTTP 502" }));
  expect(client.checks("acme/app", 60)).rejects.toBeInstanceOf(ReviewClientError);
});
