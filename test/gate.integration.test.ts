import { expect, test } from "bun:test";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const CLI = join(REPO_ROOT, "src", "cli", "index.ts");
const REPO = "2982136527/ratchet";
const GREEN_SHA = "a769300a4cb80923543b7c699a0d13acc2296780";
const GREEN_RUN_ID = 48632599253;
const UNVERIFIED_SHA = "1b1bedc667a14fdb0e36a12c38a95fc93e18f5e1";

const integration = process.env.RATCHET_INTEGRATION === "1" ? test : test.skip;

integration(
  "real GitHub evidence: known green main SHA exits 0, unverified SHA exits non-zero",
  () => {
    const token = tokenFromEnvironment();

    const green = runCli(["--json", "gate", "verify", "--sha", GREEN_SHA, "--require-ancestor"], token);
    expect(green.exitCode).toBe(0);
    expect(green.envelope.ok).toBe(true);
    expect(green.envelope.exit_code).toBe(0);
    expect(green.envelope.data.verdict).toBe("green");
    expect(green.envelope.data.reason_code).toBe("ok");
    expect(green.envelope.data.evidence_complete).toBe(true);
    const workflow = green.envelope.data.workflows[0];
    expect(workflow?.name).toBe("ci");
    expect(workflow?.event).toBe("push");
    expect(workflow?.head_branch).toBe("main");
    expect(workflow?.conclusion).toBe("success");
    expect(workflow?.run_id).toBe(GREEN_RUN_ID);
    expect(workflow?.url).toContain(`/actions/runs/${GREEN_RUN_ID}`);
    expect(green.envelope.data.ancestor.ok).toBe(true);

    const unverified = runCli(["--json", "gate", "verify", "--sha", UNVERIFIED_SHA], token);
    expect(unverified.exitCode).not.toBe(0);
    expect(unverified.exitCode).toBe(4);
    expect(unverified.envelope.ok).toBe(false);
    expect(unverified.envelope.data.verdict).toBe("not_green");
    expect(unverified.envelope.errors[0]?.code).toBe("gate.not_green");
    expect(unverified.envelope.data.evidence_complete).toBe(true);

    const serialized = JSON.stringify(green.envelope) + JSON.stringify(unverified.envelope);
    expect(serialized.includes(token)).toBe(false);
  },
  60_000,
);

function tokenFromEnvironment(): string {
  for (const name of ["RATCHET_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]) {
    const value = process.env[name]?.trim();
    if (value !== undefined && value.length > 0) return value;
  }
  const gh = Bun.spawnSync({ cmd: ["gh", "auth", "token"], stdout: "pipe", stderr: "ignore" });
  if (gh.exitCode === 0) {
    const value = (gh.stdout?.toString() ?? "").trim();
    if (value.length > 0) return value;
  }
  throw new Error(
    "RATCHET_INTEGRATION=1 requires RATCHET_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN, or an authenticated gh CLI",
  );
}

interface Envelope {
  ok: boolean;
  exit_code: number;
  data: {
    verdict: string;
    reason_code: string;
    evidence_complete: boolean;
    ancestor: { ok: boolean | null };
    workflows: Array<{
      name: string;
      event: string | null;
      head_branch: string | null;
      conclusion: string | null;
      run_id: number | null;
      url: string | null;
    }>;
  };
  errors: Array<{ code: string }>;
}

function runCli(args: string[], token: string): { exitCode: number; envelope: Envelope } {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, CLI, ...args],
    cwd: REPO_ROOT,
    env: { ...process.env, GH_TOKEN: token, RATCHET_GITHUB_TOKEN: "", GITHUB_TOKEN: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout?.toString() ?? "";
  try {
    const envelope = JSON.parse(stdout) as Envelope;
    return { exitCode: proc.exitCode ?? 1, envelope };
  } catch {
    const stderr = proc.stderr?.toString() ?? "";
    throw new Error(`CLI did not emit one JSON document (exit ${proc.exitCode}): ${stderr.slice(0, 500)}`);
  }
}
