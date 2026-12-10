import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  failure?: string;
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
}

export interface Runner {
  cli(args: string[], options?: RunOptions): Promise<CliResult>;
  git(args: string[], options?: RunOptions): Promise<CliResult>;
}

const MAX_OUTPUT = 1024 * 1024;

export function resolveRatchetBinary(cwd: string, explicit: string | null): string {
  if (explicit !== null && explicit.length > 0) return explicit;
  const fromEnv = process.env.RATCHET_BIN;
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;

  const names = process.platform === "win32" ? ["ratchet.cmd", "ratchet.exe", "ratchet"] : ["ratchet"];
  for (const name of names) {
    const local = join(cwd, "node_modules", ".bin", name);
    if (existsSync(local)) return local;
  }
  const dist = join(cwd, "dist", process.platform === "win32" ? "ratchet.exe" : "ratchet");
  if (existsSync(dist)) return dist;
  return "ratchet";
}

function run(binary: string, args: string[], options: RunOptions): Promise<CliResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const finish = (value: CliResult): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let child: ChildProcess;
    try {
      child = spawn(binary, args, {
        cwd: options.cwd,
        env: { ...process.env, NO_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(binary),
      });
    } catch (caught) {
      finish({ code: -1, stdout: "", stderr: "", failure: String(caught) });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString("utf8");
    });
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      finish({ code: -1, stdout, stderr, failure: error.message });
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      if (timedOut) {
        finish({ code: -1, stdout, stderr, failure: `timed out after ${timeoutMs}ms` });
        return;
      }
      finish({ code: code ?? -1, stdout, stderr });
    });
  });
}

export function createRunner(input: { cwd: string; binary: string; timeoutMs: number }): Runner {
  return {
    cli: (args, options) => run(input.binary, args, { cwd: options?.cwd ?? input.cwd, timeoutMs: options?.timeoutMs ?? input.timeoutMs }),
    git: (args, options) => run("git", args, { cwd: options?.cwd ?? input.cwd, timeoutMs: 30_000 }),
  };
}
