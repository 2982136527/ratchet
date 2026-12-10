export interface Problem {
  code: string;
  message: string;
  why: string;
  where: string;
  what: string;
  how: string;
}

export interface Outcome {
  command: string;
  exitCode: number;
  summary: string;
  data: Record<string, unknown>;
  problems: Problem[];
  next: string[];
  human: string[];
}

export function problem(
  code: string,
  message: string,
  why: string,
  where: string,
  what: string,
  how: string,
): Problem {
  return { code, message, why, where, what, how };
}

export function outcome(
  command: string,
  exitCode: number,
  summary: string,
  data: Record<string, unknown> = {},
  problems: Problem[] = [],
  next: string[] = [],
  human: string[] = [],
): Outcome {
  return { command, exitCode, summary, data, problems, next, human };
}

export function envelopeOf(value: Outcome): Record<string, unknown> {
  return {
    schema_version: 1,
    command: value.command,
    ok: value.exitCode === 0,
    exit_code: value.exitCode,
    summary: value.summary,
    data: value.data,
    errors: value.problems,
    next: value.next,
  };
}
