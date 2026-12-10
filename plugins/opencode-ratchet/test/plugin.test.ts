import { describe, expect, test } from "bun:test";
import { createPlugin } from "../src/plugin";
import type { CommandDefinition, PluginContext, ToolExecuteBeforeEvent } from "../src/types";
import { fakeRunner, redEnvelope, SHA } from "./fake";

interface Harness {
  context: PluginContext;
  hooks: Array<(event: ToolExecuteBeforeEvent) => Promise<void> | void>;
  commands: CommandDefinition[];
  prompts: Array<Record<string, unknown>>;
}

function makeHarness(options: Record<string, unknown> = {}): Harness {
  const hooks: Harness["hooks"] = [];
  const commands: CommandDefinition[] = [];
  const prompts: Harness["prompts"] = [];
  const context = {
    location: { directory: "/repo" },
    options,
    tool: {
      async hook(_name: string, callback: (event: ToolExecuteBeforeEvent) => Promise<void> | void) {
        hooks.push(callback);
        return {};
      },
    },
    command: {
      async transform(callback: (editor: { add(definition: CommandDefinition): void }) => void) {
        callback({ add: (definition) => commands.push(definition) });
        return {};
      },
    },
    session: {
      async prompt(input: Record<string, unknown>) {
        prompts.push(input);
        return {};
      },
    },
  } as unknown as PluginContext;
  return { context, hooks, commands, prompts };
}

function event(command: string, tool = "shell"): ToolExecuteBeforeEvent {
  return {
    tool,
    codemode: false,
    sessionID: "session",
    agent: "build",
    messageID: "message",
    id: "call",
    input: { command, description: "test" },
  };
}

async function setup(input: { runner: ReturnType<typeof fakeRunner>["runner"]; enabled?: boolean }): Promise<Harness> {
  const harness = makeHarness();
  const plugin = createPlugin({ runner: input.runner, isEnabled: () => input.enabled ?? true });
  await plugin.setup(harness.context);
  return harness;
}

describe("plugin guard wiring", () => {
  test("rejects an unverified tag before the tool runs", async () => {
    const { runner } = fakeRunner({
      cli: () => ({ code: 4, stdout: JSON.stringify(redEnvelope()), stderr: "" }),
    });
    const harness = await setup({ runner });
    const hook = harness.hooks[0]!;
    await expect(hook(event("git tag v1.0.0"))).rejects.toThrow(/Ratchet blocked/);
  });

  test("allows a tag whose SHA passed the gate", async () => {
    const { runner, calls } = fakeRunner({});
    const harness = await setup({ runner });
    await expect(harness.hooks[0]!(event("git tag v1.0.0"))).resolves.toBeUndefined();
    expect(calls.cli[0]?.args).toContain("--tag");
    expect(calls.cli[0]?.args).toContain("v1.0.0");
  });

  test("rejects instead of allowing when the runner throws", async () => {
    const { runner } = fakeRunner({
      cli: () => {
        throw new Error("plugin exploded");
      },
    });
    const harness = await setup({ runner });
    await expect(harness.hooks[0]!(event("npm publish"))).rejects.toThrow(/plugin exploded/);
  });

  test("rejects a shell call with no command string", async () => {
    const { runner } = fakeRunner({});
    const harness = await setup({ runner });
    const broken = { ...event("ignored"), input: { description: "no command" } };
    await expect(harness.hooks[0]!(broken)).rejects.toThrow(/did not contain a readable `command` string/);
  });

  test("leaves non-shell tools alone", async () => {
    const { runner, calls } = fakeRunner({});
    const harness = await setup({ runner });
    await expect(harness.hooks[0]!(event("git tag v1.0.0", "read"))).resolves.toBeUndefined();
    expect(calls.cli).toHaveLength(0);
    expect(calls.git).toHaveLength(0);
  });

  test("skips repositories without ratchet.yaml when the default check is used", async () => {
    const { runner, calls } = fakeRunner({});
    const harness = makeHarness();
    const plugin = createPlugin({ runner });
    await plugin.setup(harness.context);
    await expect(harness.hooks[0]!(event("git tag v1.0.0"))).resolves.toBeUndefined();
    expect(calls.cli).toHaveLength(0);
  });
});

describe("plugin commands", () => {
  test("registers the three slash commands", async () => {
    const { runner } = fakeRunner({});
    const harness = await setup({ runner });
    expect(harness.commands.map((command) => command.name)).toEqual(["ratchet-gate", "ratchet-doctor", "ratchet-tick"]);
  });

  test("the gate command injects the CLI result into the session", async () => {
    const { runner } = fakeRunner({
      cli: () => ({ code: 4, stdout: JSON.stringify(redEnvelope()), stderr: "" }),
    });
    const harness = await setup({ runner });
    const command = harness.commands.find((item) => item.name === "ratchet-gate")!;
    await command.execute({ sessionID: "session", prompt: { text: "/ratchet-gate" }, delivery: "queue" });
    const prompt = harness.prompts[0]!;
    expect(prompt.sessionID).toBe("session");
    expect(prompt.text).toContain("The user ran /ratchet-gate.");
    expect(prompt.text).toContain("[ratchet:gate.not_green]");
    expect(prompt.text).toContain("Why it is expensive:");
  });

  test("resolves a short ref against git before running the gate", async () => {
    const { runner, calls } = fakeRunner({});
    const harness = await setup({ runner });
    const command = harness.commands.find((item) => item.name === "ratchet-gate")!;
    await command.execute({ sessionID: "session", prompt: { text: "/ratchet-gate HEAD~1" }, delivery: "queue" });
    expect(calls.git[0]?.args).toEqual(["rev-parse", "--verify", "HEAD~1^{commit}"]);
    expect(calls.cli[0]?.args.slice(0, 4)).toEqual(["gate", "verify", "--sha", SHA]);
  });
});
