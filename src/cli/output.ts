import type { CliError, CommandResult, ExitCode, GlobalOptions } from "./types";

export function error(
  code: string,
  message: string,
  why: string,
  where: string,
  what: string,
  how: string,
): CliError {
  return { code, message, why, where, what, how };
}

export function result(
  command: string,
  exitCode: ExitCode,
  summary: string,
  data: Record<string, unknown> = {},
  errors: CliError[] = [],
  next: string[] = [],
  human: string[] = [],
): CommandResult {
  return { command, exitCode, summary, data, errors, next, human };
}

export function envelope(value: CommandResult): Record<string, unknown> {
  return {
    schema_version: 1,
    command: value.command,
    ok: value.exitCode === 0,
    exit_code: value.exitCode,
    summary: value.summary,
    data: value.data,
    errors: value.errors,
    next: value.next,
  };
}

export function renderError(value: CliError): string {
  return [
    `[ratchet:${value.code}] ${value.message}`,
    "",
    `Why it is expensive: ${value.why}`,
    `Where to fix: ${value.where}`,
    `What to write: ${value.what}`,
    `How to verify: ${value.how}`,
  ].join("\n");
}

export function printResult(value: CommandResult, options: GlobalOptions): void {
  if (options.json) {
    console.log(JSON.stringify(envelope(value), null, 2));
    return;
  }

  if (!options.quiet && value.human && value.human.length > 0) {
    for (const line of value.human) console.log(line);
  }
  if (!options.quiet) {
    console.log(value.summary);
  }
  for (const item of value.errors) {
    console.error(renderError(item));
  }
}
