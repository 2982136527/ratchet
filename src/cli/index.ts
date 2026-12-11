#!/usr/bin/env bun
import { parseArgs, UsageError } from "./args";
import { helpFor } from "./help";
import { VERSION } from "../version";
import { ConfigError } from "../config";
import { runInit } from "./commands/init";
import { runDoctor } from "./commands/doctor";
import { runGateVerify } from "./commands/gate";
import { runLedger } from "./commands/ledger";
import { runTickCommand } from "./commands/tick";
import { runAuditCommand } from "./commands/audit";
import { runStudioCommand } from "./commands/studio";
import { runCodeCommand } from "./commands/code";
import { runMerge, runReviewSign } from "./commands/review";
import { runCrew } from "./commands/crew";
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
            "1 mistyped or ambiguous flag can run the wrong check or write the wrong files.",
            "the command line (docs/cli.md §1.1)",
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
      console.log(helpFor(command.topic));
      return 0;
    case "version":
      console.log(VERSION);
      return 0;
    case "init": {
      const value = await runInit(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "doctor": {
      const value = await runDoctor(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "gate-verify": {
      // Evidence is fetched asynchronously; without await the CLI exits before the fetch resolves.
      const value = await runGateVerify(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "ledger-lint":
    case "ledger-add":
    case "ledger-promote":
    case "ledger-retire":
    case "ledger-verify":
    case "ledger-list": {
      const value = await runLedger(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "tick-run": {
      const value = await runTickCommand(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "audit": {
      const value = await runAuditCommand(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "studio-build":
    case "studio-serve": {
      const value = await runStudioCommand(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "code":
      return runCodeCommand(command, global);
    case "review-sign": {
      const value = await runReviewSign(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "merge": {
      const value = await runMerge(command, global);
      printResult(value, global);
      return value.exitCode;
    }
    case "crew-plan":
    case "crew-claim":
    case "crew-verify":
    case "crew-release":
    case "crew-status": {
      const value = await runCrew(command, global);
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
    console.error(`[ratchet:config] ${caught.message}`);
    console.error("");
    console.error("Why it is expensive: 1 unreadable or mistyped config makes every command guess its repository, budgets, or workflows.");
    console.error("Where to fix: ratchet.yaml at the repository root (docs/data-model.md §3).");
    console.error("What to write: fix the reported key, or run \`ratchet init\` to create the file; unknown keys are rejected on purpose.");
    console.error("How to verify: ratchet ledger lint");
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
