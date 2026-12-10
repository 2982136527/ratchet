import { findGitRoot } from "../../config/git";
import type { CommandResult, GlobalOptions } from "../types";
import type { Command } from "../args";
import { runAudit } from "../../audit/run";
import { error } from "../output";

type AuditCommand = Extract<Command, { kind: "audit" }>;

export async function runAuditCommand(command: AuditCommand, global: GlobalOptions): Promise<CommandResult> {
  const root = findGitRoot(process.cwd()) ?? process.cwd();
  const value = await runAudit({
    root,
    configPath: global.config,
    repoOverride: global.repo,
    period: command.period,
    since: command.since,
    until: command.until,
    offline: command.offline,
    strict: command.strict,
    out: command.out,
    releaseLimit: command.releaseLimit,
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
