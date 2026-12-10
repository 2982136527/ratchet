import type { CliResult, Runner, RunOptions } from "../src/runner";

export const SHA = "a".repeat(40);

export interface Calls {
  cli: Array<{ args: string[]; options: RunOptions | undefined }>;
  git: Array<{ args: string[]; options: RunOptions | undefined }>;
}

export interface FakeRunnerInput {
  git?: (args: string[], options: RunOptions | undefined) => Promise<CliResult> | CliResult;
  cli?: (args: string[], options: RunOptions | undefined) => Promise<CliResult> | CliResult;
}

export function greenEnvelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    command: "gate verify",
    ok: true,
    exit_code: 0,
    summary: `release-green: acme/app@${SHA}`,
    data: {
      repo: "acme/app",
      sha: SHA,
      verdict: "green",
      workflows: [
        {
          name: "ci",
          green: true,
          run_id: 7,
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
          event: "push",
          head_branch: "main",
          url: "https://example.test/run/7",
        },
      ],
      ancestor: { checked: true, ok: true, status: "identical", ahead_by: 0, behind_by: 0 },
      tag: { checked: true, name: "v1.0.0", exists: false, release_exists: false },
    },
    errors: [],
    next: [],
    ...overrides,
  };
}

export function redEnvelope(): Record<string, unknown> {
  return {
    schema_version: 1,
    command: "gate verify",
    ok: false,
    exit_code: 4,
    summary: `not_green: acme/app@${SHA}`,
    data: { repo: "acme/app", sha: SHA, verdict: "not_green" },
    errors: [
      {
        code: "gate.not_green",
        message: "no completed successful push run for ci",
        why: "a cancelled or missing run means the exact tree was never green.",
        where: "https://github.com/acme/app/actions",
        what: "push a fix and let ci finish on main, then rerun the gate.",
        how: `ratchet gate verify --sha ${SHA}`,
      },
    ],
    next: [`ratchet gate verify --sha ${SHA}`],
  };
}

export function doctorEnvelope(): Record<string, unknown> {
  return {
    schema_version: 1,
    command: "doctor",
    ok: true,
    exit_code: 0,
    summary: "0 errors · 1 warning · 2 skipped",
    data: {
      repo: "acme/app",
      default_branch: "main",
      offline: false,
      strict: false,
      checks: [
        { id: "git.present", status: "ok", detail: "git 2.43", error: null },
        { id: "token.present", status: "warn", detail: "no GitHub token is visible to this shell", error: null },
      ],
      summary: { errors: 0, warnings: 1, skipped: 2 },
    },
    errors: [],
    next: ["ratchet gate verify --sha <full 40-character SHA on the default branch>"],
  };
}

export function tickEnvelope(): Record<string, unknown> {
  return {
    schema_version: 1,
    command: "tick run",
    ok: true,
    exit_code: 0,
    summary: "tick tick_2026-01-01T00:00:00Z: 2 findings",
    data: {
      repo: "acme/app",
      tick_id: "tick_2026-01-01T00:00:00Z",
      stats: { findings: 2, new_candidates: 1, updated_entries: 1, promotions_proposed: 0 },
      findings: [
        { signal: "S1", class_key: "release-revert", severity: "S1", statement: "a release was reverted", why: "gate missed it" },
        { signal: "S3", class_key: "red-on-main", severity: "S2", statement: "main was red", why: "no push run" },
      ],
      paths: ["docs/ticks/tick_2026-01-01T00:00:00Z.md", "docs/ledger/shards/release.yaml"],
    },
    errors: [],
    next: ["ratchet ledger list --state candidate"],
  };
}

export function fakeRunner(input: FakeRunnerInput = {}): { runner: Runner; calls: Calls } {
  const calls: Calls = { cli: [], git: [] };
  return {
    calls,
    runner: {
      async git(args, options) {
        calls.git.push({ args, options });
        if (input.git === undefined) return { code: 0, stdout: `${SHA}\n`, stderr: "" };
        return input.git(args, options);
      },
      async cli(args, options) {
        calls.cli.push({ args, options });
        if (input.cli === undefined) return { code: 0, stdout: JSON.stringify(greenEnvelope()), stderr: "" };
        return input.cli(args, options);
      },
    },
  };
}
