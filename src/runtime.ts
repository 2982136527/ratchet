import { spawnSync as nodeSpawnSync } from "node:child_process";

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeout?: number;
}

export interface SpawnResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
}

interface BunSpawnApi {
  spawnSync(options: {
    cmd: string[];
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeout?: number;
    stdout?: "pipe";
    stderr?: "pipe";
  }): { exitCode: number; stdout: Uint8Array; stderr: Uint8Array };
}

/**
 * A synchronous subprocess call that works in both runtimes: Bun uses its native
 * spawnSync, Node uses child_process. A missing executable throws ENOENT in both,
 * which is what `locateGitRoot` relies on.
 */
export function spawnSync(cmd: string[], options: SpawnOptions = {}): SpawnResult {
  const bun = (globalThis as { Bun?: BunSpawnApi }).Bun;
  if (bun !== undefined && typeof bun.spawnSync === "function") {
    const result = bun.spawnSync({ cmd, stdout: "pipe", stderr: "pipe", ...options });
    return {
      exitCode: result.exitCode,
      stdout: Buffer.from(result.stdout),
      stderr: Buffer.from(result.stderr),
    };
  }
  return nodeSpawn(cmd, options);
}

function nodeSpawn(cmd: string[], options: SpawnOptions): SpawnResult {
  const result = nodeSpawnSync(cmd[0] ?? "", cmd.slice(1), {
    cwd: options.cwd,
    env: options.env as NodeJS.ProcessEnv | undefined,
    timeout: options.timeout,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      const missing = new Error(`spawn ${cmd[0]} ENOENT`) as NodeJS.ErrnoException;
      missing.code = "ENOENT";
      throw missing;
    }
    return {
      exitCode: result.status ?? 1,
      stdout: result.stdout ?? Buffer.alloc(0),
      stderr: result.stderr ?? Buffer.from(result.error.message),
    };
  }
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: result.stderr ?? Buffer.alloc(0),
  };
}
