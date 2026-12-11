import { findGitRoot } from "../../config/git";
import type { CommandResult, GlobalOptions } from "../types";
import type { Command } from "../args";
import { runTick } from "../../tick/run";
import { error } from "../output";

type TickCommand = Extract<Command, { kind: "tick-run" }>;

export async function runTickCommand(command: TickCommand, global: GlobalOptions): Promise<CommandResult> {
  const root = findGitRoot(process.cwd()) ?? process.cwd();
  const value = await runTick({
    root,
    configPath: global.config,
    repoOverride: global.repo,
    since: command.since,
    until: command.until,
    sources: command.sources,
    dryRun: command.dryRun,
    strict: command.strict,
    reportDir: command.reportDir,
    maxApiCalls: command.maxApiCalls,
    allowDirty: command.allowDirty,
    issues: command.issues,
    now: new Date(),
  });
  return {
    command: value.command,
    exitCode: value.exitCode as CommandResult["exitCode"],
    summary: value.summary,
    data: value.data,
    errors: value.problems.map((item) => error(item.code, item.message, item.why, item.where, item.what, item.how)),
    next: value.next,
    human: value.human,
  };
}
