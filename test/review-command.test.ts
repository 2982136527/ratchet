import { expect, test } from "bun:test";
import { runMerge, runReviewSign } from "../src/cli/commands/review";
import type { Command } from "../src/cli/args";
import type { ReviewClient } from "../src/review/github";
import type { CheckInfo, PullSnapshot } from "../src/review/policy";
import type { GlobalOptions } from "../src/cli/types";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const global: GlobalOptions = { json: true, quiet: true, config: null, repo: "acme/app" };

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

function signed(): string {
  return body(`Reviewed-head: ${HEAD}\nReviewed-by: SCO-9`);
}

function fake(options: { body?: string; checks?: CheckInfo[]; state?: string } = {}) {
  const calls = { pull: 0, checks: 0, updateBody: 0, merge: 0, mergedHead: null as string | null, written: "" };
  const client: ReviewClient = {
    async pull(_repo, pr): Promise<PullSnapshot> {
      calls.pull += 1;
      return { number: pr, head: HEAD, base: "main", state: options.state ?? "OPEN", body: options.body ?? signed() };
    },
    async checks() {
      calls.checks += 1;
      return options.checks ?? [
        { name: "ci", status: "completed", conclusion: "success" },
        { name: "reviewed-head", status: "completed", conclusion: "success" },
      ];
    },
    async updateBody(_repo, _pr, value) {
      calls.updateBody += 1;
      calls.written = value;
    },
    async merge(_repo, _pr, head) {
      calls.merge += 1;
      calls.mergedHead = head;
      return "merged";
    },
  };
  return { client, calls };
}

const signCommand: Command = {
  kind: "review-sign",
  pr: 57,
  head: HEAD,
  by: "SCO-9",
  ran: "bun test\nbunx tsc --noEmit",
  broke: "deleted ratchet.yaml and confirmed exit 3",
  notTried: null,
};

test("review sign writes the head, reviewer, and commands into the body", async () => {
  const { client, calls } = fake({ body: body() });
  const value = await runReviewSign(signCommand, global, client);
  expect(value.exitCode).toBe(0);
  expect(calls.updateBody).toBe(1);
  expect(calls.written).toContain(`Reviewed-head: ${HEAD}\nReviewed-by: SCO-9`);
  expect(calls.written).toContain("bun test\nbunx tsc --noEmit");
  expect(value.data.reviewed_by).toBe("SCO-9");
});

test("review sign refuses the author's own thread, a stale head, and a red check", async () => {
  const same = await runReviewSign({ ...signCommand, by: "MAGP-22" } as Extract<Command, { kind: "review-sign" }>, global, fake().client);
  expect(same.exitCode).toBe(4);
  expect(same.summary).toContain("author's own thread");

  const stale = await runReviewSign({ ...signCommand, head: OTHER } as Extract<Command, { kind: "review-sign" }>, global, fake().client);
  expect(stale.exitCode).toBe(4);
  expect(stale.summary).toContain("PR head is");

  const red = await runReviewSign(signCommand, global, fake({ checks: [{ name: "ci", status: "completed", conclusion: "failure" }] }).client);
  expect(red.exitCode).toBe(4);
  expect(red.summary).toContain("ci is failure");
});

test("review sign refuses a body without an author thread", async () => {
  const noAuthor = body().replace("Agent: capy / deepseek / thread MAGP-22", "Agent: capy / deepseek");
  const value = await runReviewSign(signCommand, global, fake({ body: noAuthor }).client);
  expect(value.exitCode).toBe(4);
  expect(value.summary).toContain("Agent:");
});

test("merge calls gh with the exact reviewed head", async () => {
  const { client, calls } = fake();
  const value = await runMerge({ kind: "merge", pr: 57, dryRun: false }, global, client);
  expect(value.exitCode).toBe(0);
  expect(calls.merge).toBe(1);
  expect(calls.mergedHead).toBe(HEAD);
});

test("merge --dry-run checks everything and merges nothing", async () => {
  const { client, calls } = fake();
  const value = await runMerge({ kind: "merge", pr: 57, dryRun: true }, global, client);
  expect(value.exitCode).toBe(0);
  expect(value.summary).toContain("mergeable");
  expect(calls.merge).toBe(0);
});

test("merge refuses a missing or same-thread signature without calling gh merge", async () => {
  const missing = fake({ body: body() });
  const noSignature = await runMerge({ kind: "merge", pr: 57, dryRun: false }, global, missing.client);
  expect(noSignature.exitCode).toBe(4);
  expect(missing.calls.merge).toBe(0);

  const sameBody = body().replace("Reviewed-by:", "Reviewed-by: MAGP-22").replace("Reviewed-head: ", `Reviewed-head: ${HEAD}`);
  const same = fake({ body: sameBody });
  const own = await runMerge({ kind: "merge", pr: 57, dryRun: false }, global, same.client);
  expect(own.exitCode).toBe(4);
  expect(own.summary).toContain("author's own thread");
  expect(same.calls.merge).toBe(0);
});
