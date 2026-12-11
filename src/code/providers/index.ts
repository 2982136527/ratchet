import type { CodeConfig, CodeProvider } from "../../config";
import { ProviderConfigError, type Provider } from "../provider";
import { AnthropicProvider, ANTHROPIC_DEFAULT_BASE, ANTHROPIC_DEFAULT_TIMEOUT_MS } from "./anthropic";
import { OpenAICompatibleProvider, OPENAI_DEFAULT_BASE, OPENAI_DEFAULT_TIMEOUT_MS } from "./openai";

export interface ProviderFactoryOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type ProviderCredentialStatus =
  | {
      ok: true;
      provider: CodeProvider;
      label: string;
      envVar: string;
    }
  | {
      ok: false;
      provider: CodeProvider;
      label: string;
      envVar: string;
      reason: "missing" | "invalid";
      message: string;
    };

const LABELS: Record<CodeProvider, { label: string; envVar: string }> = {
  "openai-compatible": { label: "OpenAI-compatible provider", envVar: "OPENAI_API_KEY" },
  anthropic: { label: "Anthropic provider", envVar: "ANTHROPIC_API_KEY" },
};

export function providerCredentialStatus(
  config: CodeConfig,
  env: Record<string, string | undefined> = process.env,
): ProviderCredentialStatus {
  const { label, envVar } = LABELS[config.provider];
  const raw = env[envVar];
  if (raw === undefined || raw.trim() === "") {
    return {
      ok: false,
      provider: config.provider,
      label,
      envVar,
      reason: "missing",
      message: `${label} needs ${envVar}. Export it before starting:\n  export ${envVar}=<your-key>`,
    };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) {
    return {
      ok: false,
      provider: config.provider,
      label,
      envVar,
      reason: "invalid",
      message: `${envVar} contains whitespace or control characters. Export a single-line key:\n  export ${envVar}=<your-key>`,
    };
  }
  return { ok: true, provider: config.provider, label, envVar };
}

export function createProvider(config: CodeConfig, options: ProviderFactoryOptions = {}): Provider {
  const env = options.env ?? process.env;
  const credential = providerCredentialStatus(config, env);
  if (!credential.ok) {
    throw new ProviderConfigError(
      credential.reason === "missing" ? "provider.missing_key" : "provider.invalid_key",
      credential.message,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  if (config.provider === "openai-compatible") {
    const baseUrl = resolveBaseUrl(
      env.OPENAI_BASE_URL?.trim() || config.base_url || OPENAI_DEFAULT_BASE,
      "OPENAI_BASE_URL",
    );
    return new OpenAICompatibleProvider({
      apiKey: env[credential.envVar]!,
      model: config.model,
      baseUrl,
      fetchImpl,
      timeoutMs: options.timeoutMs ?? OPENAI_DEFAULT_TIMEOUT_MS,
    });
  }

  const baseUrl = resolveBaseUrl(config.base_url || ANTHROPIC_DEFAULT_BASE, "code.base_url");
  return new AnthropicProvider({
    apiKey: env[credential.envVar]!,
    model: config.model,
    baseUrl,
    fetchImpl,
    timeoutMs: options.timeoutMs ?? ANTHROPIC_DEFAULT_TIMEOUT_MS,
  });
}

export function resolveBaseUrl(value: string, source: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderConfigError("provider.base_url", `${source} must be an absolute http(s) URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderConfigError("provider.base_url", `${source} must use http or https.`);
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ProviderConfigError(
      "provider.base_url",
      `${source} must not contain credentials, a query, or a fragment; keep keys in the environment.`,
    );
  }
  return value.replace(/\/+$/, "");
}

export { ANTHROPIC_DEFAULT_BASE, ANTHROPIC_DEFAULT_TIMEOUT_MS, OPENAI_DEFAULT_BASE, OPENAI_DEFAULT_TIMEOUT_MS };
