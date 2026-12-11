import { GateApiError } from "../gate/errors";
import { spawnSync } from "../runtime";

export interface ResolvedToken {
  token: string;
  source: string;
}

export interface ResolveTokenOptions {
  env?: Record<string, string | undefined>;
  allowKeyring?: boolean;
  readGhAuthToken?: () => string | null;
}

const ENV_SOURCES = ["RATCHET_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

const UNSENDABLE = /[\u0000-\u001f\u007f"\\]/;

function parse(name: string, raw: string): ResolvedToken | null {
  const token = raw.trim();
  if (token.length === 0) return null;
  if (UNSENDABLE.test(token)) {
    throw new GateApiError({
      code: "gate.token_invalid",
      message: `${name} contains characters that cannot be sent in an HTTP header`,
    });
  }
  return { token, source: name };
}

/** Env-only resolution: RATCHET_GITHUB_TOKEN, then GH_TOKEN, then GITHUB_TOKEN. */
export function resolveEnvToken(env: Record<string, string | undefined> = process.env): ResolvedToken | null {
  for (const name of ENV_SOURCES) {
    const raw = env[name];
    if (raw === undefined) continue;
    const found = parse(name, raw);
    if (found !== null) return found;
  }
  return null;
}

/** `RATCHET_NO_KEYRING=1` turns off the `gh auth token` fallback, for CI. */
export function keyringDisabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.RATCHET_NO_KEYRING?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function readGhAuthToken(): string | null {
  try {
    const result = spawnSync(["gh", "auth", "token"], { timeout: 3000, env: process.env });
    if (result.exitCode !== 0) return null;
    return result.stdout.toString();
  } catch {
    return null;
  }
}

/**
 * One resolver for gate, tick, audit, ledger --online, and doctor:
 * environment first, then `gh auth token` unless disabled.
 */
export function resolveGitHubToken(options: ResolveTokenOptions = {}): ResolvedToken | null {
  const env = options.env ?? process.env;
  const fromEnv = resolveEnvToken(env);
  if (fromEnv !== null) return fromEnv;
  if (options.allowKeyring === false || keyringDisabled(env)) return null;
  const read = options.readGhAuthToken ?? readGhAuthToken;
  const raw = read();
  if (raw === null) return null;
  return parse("gh auth token", raw);
}
