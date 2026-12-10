import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCommands } from "./commands";
import { guardShellCommand, renderBlocked } from "./guard";
import { createRunner, resolveRatchetBinary, type Runner } from "./runner";
import type { PluginContext, PluginDefinition, ToolExecuteBeforeEvent } from "./types";

export interface PluginOverrides {
  runner?: Runner;
  isEnabled?: (cwd: string) => boolean;
}

export interface ResolvedOptions {
  binary: string | null;
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

export function readOptions(raw: Record<string, unknown> | undefined): ResolvedOptions {
  const binary = typeof raw?.binary === "string" && raw.binary.length > 0 ? raw.binary : null;
  const timeout = raw?.timeoutMs;
  const timeoutMs =
    typeof timeout === "number" && Number.isFinite(timeout) && timeout >= 1000
      ? Math.min(Math.floor(timeout), MAX_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS;
  return { binary, timeoutMs };
}

function shellCommand(input: unknown): string | null {
  if (typeof input === "string") return input;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  if (typeof record.command === "string") return record.command;
  if (Array.isArray(record.command) && record.command.every((item) => typeof item === "string")) {
    return (record.command as string[]).join(" ");
  }
  return null;
}

function defaultIsEnabled(cwd: string): boolean {
  try {
    return existsSync(join(cwd, "ratchet.yaml"));
  } catch {
    return true;
  }
}

function unreadableInput(): string {
  return renderBlocked(
    "the shell tool",
    null,
    [
      "[ratchet:guard.input] the shell tool input did not contain a readable `command` string.",
      "",
      "Why it is expensive: the guard cannot tell whether this call is a publish, so allowing it would make the gate optional.",
      "Where to fix: this is an OpenCode/tool-shape change; the plugin's shellCommand() does not recognise the input.",
      "What to write: run the command through the shell tool as `{ \"command\": \"...\" }`, or run the publish step by hand after `ratchet gate verify`.",
      "How to verify: ratchet gate verify --sha <40-hex> --tag <tag>",
    ].join("\n"),
  );
}

export function createPlugin(overrides: PluginOverrides = {}): PluginDefinition {
  return {
    id: "ratchet",
    async setup(context: PluginContext): Promise<void> {
      const cwd = context.location.directory;
      const options = readOptions(context.options);
      const binary = resolveRatchetBinary(cwd, options.binary);
      const runner = overrides.runner ?? createRunner({ cwd, binary, timeoutMs: options.timeoutMs });
      const isEnabled = overrides.isEnabled ?? defaultIsEnabled;

      await context.tool.hook("execute.before", async (event: ToolExecuteBeforeEvent) => {
        if (event.tool !== "shell" && event.tool !== "bash") return;
        if (!isEnabled(cwd)) return;

        const command = shellCommand(event.input);
        if (command === null) throw new Error(unreadableInput());

        const decision = await guardShellCommand(command, { runner, cwd, timeoutMs: options.timeoutMs });
        if (!decision.ok) throw new Error(decision.message);
      });

      const commands = createCommands({ runner, cwd, timeoutMs: options.timeoutMs, binary }, context.session);
      await context.command.transform((editor) => {
        for (const command of commands) editor.add(command);
      });
    },
  };
}
