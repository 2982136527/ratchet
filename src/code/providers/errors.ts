export function safeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "the configured endpoint";
  }
}

export function httpErrorMessage(
  providerLabel: string,
  envVar: string,
  status: number,
  retryAfter: number | null,
  model: string,
  url: string,
): string {
  if (status === 401) {
    return `${providerLabel} rejected ${envVar} (HTTP 401). Export a valid key and retry: export ${envVar}=<your-key>`;
  }
  if (status === 403) {
    return `${providerLabel} refused the request (HTTP 403); check that ${envVar} is allowed to use model ${model}.`;
  }
  if (status === 404) {
    return `${providerLabel} did not find the endpoint (HTTP 404) at ${safeEndpoint(url)}; check code.base_url and code.model=${model}.`;
  }
  if (status === 429) {
    const wait = retryAfter === null ? "Retry later" : `Retry after ${retryAfter}s`;
    return `${providerLabel} rate limited the request (HTTP 429). ${wait}, lower the request rate, or check the account quota.`;
  }
  if (status >= 500) {
    return `${providerLabel} returned HTTP ${status}; retry later or check the provider status page.`;
  }
  return `${providerLabel} rejected the request (HTTP ${status}) for model ${model}; check code.model and that the endpoint supports streaming tool calls.`;
}

export function redactSecrets(message: string, secrets: string[]): string {
  let redacted = message;
  for (const secret of secrets) {
    if (secret.length > 0) redacted = redacted.split(secret).join("[redacted]");
  }
  return redacted.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
}
