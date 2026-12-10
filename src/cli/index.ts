#!/usr/bin/env bun
import { parseArgs, UsageError } from "./args";
import { HELP } from "./help";
import { VERSION } from "../version";
import { ConfigError } from "../config";
import { runInit } from "./commands/init";
import { runGateVerify } from "./commands/gate";
import { error, printResult, result } from "./output";
import type { CommandResult, GlobalOptions } from "./types";

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (caught) {
    if (caught instanceof UsageError) {
      const global: GlobalOptions = {
        json: process.argv.includes("--json"),
        quiet: false,
        config: null,
        repo: null,
      };
      const failure: CommandResult = result(
        "cli",
        2,
        caught.message,
        {},
        [
          error(
            caught.code,
            caught.message,
            "The command line is the only input; an ambiguous command can run the wrong check or write the wrong files.",
            "the command line",
            "Run `ratchet --help` and use the documented flags.",
            "ratchet --help",
          ),
        ],
        ["ratchet --help"],
      );
      printResult(failure, global);
      return 2;
    }
    throw caught;
  }

  const { command, global } = parsed;

  switch (command.kind) {
    case "help":
      console.log(HELP);
      return 0;
    case "version":
      console.log(VERSION);
      return 0;
    case "init": {
      const value = runInit(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "gate-verify": {
      // Evidence is fetched asynchronously; without await the CLI exits before the fetch resolves.
      const value = await runGateVerify(command, global);
      printResult(value, global);
      return value.exitCode;
    }
  }
}

try {
  const code = await main();
  process.exit(code);
} catch (caught) {
  if (caught instanceof ConfigError) {
    console.error(caught.message);
    process.exit(3);
  }
  const detail = caught instanceof Error ? caught.message : String(caught);
  console.error(`[ratchet:internal] ${detail}`);
  console.error("");
  console.error("Why it is expensive: an unexpected failure means the gate's verdict cannot be trusted.");
  console.error("Where to fix: the command above; include the full output in an issue.");
  console.error("What to write: the exact command, the exit code, and the stack trace.");
  console.error("How to verify: bun test");
  process.exit(1);
}
