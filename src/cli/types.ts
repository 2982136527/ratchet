export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 130;

export interface CliError {
  code: string;
  message: string;
  why: string;
  where: string;
  what: string;
  how: string;
}

export interface CommandResult {
  command: string;
  exitCode: ExitCode;
  summary: string;
  data: Record<string, unknown>;
  errors: CliError[];
  next: string[];
  human?: string[];
}

export interface GlobalOptions {
  json: boolean;
  quiet: boolean;
  config: string | null;
  repo: string | null;
  noColor?: boolean;
}
