import { describe, expect, test } from "bun:test";
import { createCommands, type CommandDeps } from "../src/commands";
import type { PromptInput } from "../src/types";
import { doctorEnvelope, fakeRunner, redEnvelope, SHA, tickEnvelope } from "./fake";

interface Session {
  prompts: Array<PromptInput & { sessionID: string; delivery?: "steer" | "queue" }>;
}

function makeSession(): { session: { prompt(input: PromptInput & { sessionID: string }): Promise<unknown> }; prompts: Session["prompts"] } {
  const prompts: Session["prompts"] = [];
  return {
    prompts,
    session: {
      async prompt(input) {
        prompts.push(input);
        return {};
      },
    },
  };
}

function deps(runner: CommandDeps["runner"]): CommandDeps {
  return { runner, cwd: "/repo", timeoutMs: 5_000, binary: "ratchet" };
}

const invocation = { sessionID: "session", prompt: { text: "/ratchet-gate" }, delivery: "queue" as const };

describe("slash command rendering", () => {
  test("gate success shows the verdict, workflows, ancestor, and tag", async () => {
    const { runner } = fakeRunner({});
    const { session, prompts } = makeSession();
    const commands = createCommands(deps(runner), session);
    const gate = commands.find((command) => command.name === "ratchet-gate")!;
    await gate.execute(invocation);
    const text = prompts[0]!.text;
    expect(text).toContain("Ratchet gate verify");
    expect(text).toContain("Verdict: green");
    expect(text).toContain("Workflows:");
    expect(text).toContain("Ancestor: identical");
    expect(text).toContain("Tag: v1.0.0 — absent");
    expect(text).toContain(SHA);
  });

  test("gate failure keeps the four-part instruction", async () => {
    const { runner } = fakeRunner({
      cli: () => ({ code: 4, stdout: JSON.stringify(redEnvelope()), stderr: "" }),
    });
    const { session, prompts } = makeSession();
    const gate = createCommands(deps(runner), session).find((command) => command.name === "ratchet-gate")!;
    await gate.execute(invocation);
    const text = prompts[0]!.text;
    for (const part of ["Why it is expensive:", "Where to fix:", "What to write:", "How to verify:", "[ratchet:gate.not_green]"]) {
      expect(text).toContain(part);
    }
    expect(text).toContain("Next:");
  });

  test("gate accepts --tag and passes it to the CLI", async () => {
    const { runner, calls } = fakeRunner({});
    const { session } = makeSession();
    const gate = createCommands(deps(runner), session).find((command) => command.name === "ratchet-gate")!;
    await gate.execute({ ...invocation, prompt: { text: `/ratchet-gate ${SHA} --tag v1.2.3` } });
    expect(calls.cli[0]?.args).toEqual(["gate", "verify", "--sha", SHA, "--tag", "v1.2.3", "--json"]);
  });

  test("gate reports a bad ref without calling the CLI", async () => {
    const { runner, calls } = fakeRunner({
      git: () => ({ code: 128, stdout: "", stderr: "unknown revision" }),
    });
    const { session, prompts } = makeSession();
    const gate = createCommands(deps(runner), session).find((command) => command.name === "ratchet-gate")!;
    await gate.execute({ ...invocation, prompt: { text: "/ratchet-gate nope" } });
    expect(prompts[0]!.text).toContain("[ratchet:plugin.git]");
    expect(calls.cli).toHaveLength(0);
  });

  test("gate rejects unknown options", async () => {
    const { runner, calls } = fakeRunner({});
    const { session, prompts } = makeSession();
    const gate = createCommands(deps(runner), session).find((command) => command.name === "ratchet-gate")!;
    await gate.execute({ ...invocation, prompt: { text: "/ratchet-gate --nope" } });
    expect(prompts[0]!.text).toContain("[ratchet:plugin.arguments]");
    expect(calls.cli).toHaveLength(0);
  });

  test("doctor renders every check and the summary", async () => {
    const { runner } = fakeRunner({ cli: () => ({ code: 0, stdout: JSON.stringify(doctorEnvelope()), stderr: "" }) });
    const { session, prompts } = makeSession();
    const doctor = createCommands(deps(runner), session).find((command) => command.name === "ratchet-doctor")!;
    await doctor.execute({ ...invocation, prompt: { text: "/ratchet-doctor" } });
    const text = prompts[0]!.text;
    expect(text).toContain("Ratchet doctor");
    expect(text).toContain("git.present");
    expect(text).toContain("token.present");
    expect(text).toContain("Nothing is blocking");
  });

  test("tick shows candidates and where the report was written", async () => {
    const { runner } = fakeRunner({ cli: () => ({ code: 0, stdout: JSON.stringify(tickEnvelope()), stderr: "" }) });
    const { session, prompts } = makeSession();
    const tick = createCommands(deps(runner), session).find((command) => command.name === "ratchet-tick")!;
    await tick.execute({ ...invocation, prompt: { text: "/ratchet-tick" } });
    const text = prompts[0]!.text;
    expect(text).toContain("Ratchet tick");
    expect(text).toContain("Candidates:");
    expect(text).toContain("S1 release-revert");
    expect(text).toContain("Wrote:");
    expect(text).toContain("docs/ticks/tick_2026-01-01T00:00:00Z.md");
  });

  test("tick passes --dry-run and reports that nothing was written", async () => {
    const envelope = tickEnvelope();
    (envelope.data as Record<string, unknown>).paths = [];
    const { runner, calls } = fakeRunner({ cli: () => ({ code: 0, stdout: JSON.stringify(envelope), stderr: "" }) });
    const { session, prompts } = makeSession();
    const tick = createCommands(deps(runner), session).find((command) => command.name === "ratchet-tick")!;
    await tick.execute({ ...invocation, prompt: { text: "/ratchet-tick --dry-run" } });
    expect(calls.cli[0]?.args).toContain("--dry-run");
    expect(prompts[0]!.text).toContain("nothing (dry run)");
  });

  test("a missing CLI is reported as a failure, not a pass", async () => {
    const { runner } = fakeRunner({ cli: () => ({ code: -1, stdout: "", stderr: "", failure: "ENOENT" }) });
    const { session, prompts } = makeSession();
    const doctor = createCommands(deps(runner), session).find((command) => command.name === "ratchet-doctor")!;
    await doctor.execute({ ...invocation, prompt: { text: "/ratchet-doctor" } });
    expect(prompts[0]!.text).toContain("[ratchet:plugin.cli]");
    expect(prompts[0]!.text).toContain("ENOENT");
  });
});
