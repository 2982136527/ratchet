import { ProviderAbortError } from "../provider";

export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: number | null,
  ) {
    super(`provider returned HTTP ${status}`);
    this.name = "ProviderHttpError";
  }
}

export class ProviderTransportError extends Error {
  constructor(
    readonly kind: "network" | "timeout" | "stream",
    message: string,
  ) {
    super(message);
    this.name = "ProviderTransportError";
  }
}

export interface PostStreamOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  providerLabel: string;
}

export interface PostStreamResult {
  body: ReadableStream<Uint8Array>;
  cleanup: () => void;
  timedOut: () => boolean;
}

export async function postStream(options: PostStreamOptions): Promise<PostStreamResult> {
  if (options.signal.aborted) throw new ProviderAbortError();

  const controller = new AbortController();
  let timedOut = false;
  const forwardAbort = () => controller.abort();
  options.signal.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", forwardAbort);
  };

  let response: Response;
  try {
    response = await options.fetchImpl(options.url, {
      method: "POST",
      headers: options.headers,
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch {
    cleanup();
    if (options.signal.aborted) throw new ProviderAbortError();
    if (timedOut) {
      throw new ProviderTransportError(
        "timeout",
        `${options.providerLabel} timed out after ${options.timeoutMs}ms; retry or check the endpoint before starting a longer session.`,
      );
    }
    throw new ProviderTransportError(
      "network",
      `${options.providerLabel} could not be reached: network request failed; check the base URL and connectivity.`,
    );
  }

  if (!response.ok) {
    cleanup();
    await response.body?.cancel().catch(() => undefined);
    const retryAfterHeader = response.headers.get("retry-after");
    const retryAfter = retryAfterHeader !== null && /^\d+$/.test(retryAfterHeader) ? Number(retryAfterHeader) : null;
    throw new ProviderHttpError(response.status, retryAfter);
  }
  if (response.body === null) {
    cleanup();
    throw new ProviderTransportError("stream", `${options.providerLabel} returned HTTP ${response.status} without a body.`);
  }

  return {
    body: response.body,
    cleanup,
    timedOut: () => timedOut,
  };
}
