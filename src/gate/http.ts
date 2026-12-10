import { GateApiError, clip } from "./errors";

export interface HttpRequest {
  url: string;
  headers?: Record<string, string>;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface FetchTransportOptions {
  timeoutSeconds?: number;
  connectTimeoutSeconds?: number;
  fetch?: FetchLike;
}

export function createFetchTransport(options: FetchTransportOptions = {}): HttpTransport {
  const timeout = options.timeoutSeconds ?? 30;
  const connectTimeout = options.connectTimeoutSeconds ?? 10;
  const fetchImpl: FetchLike = options.fetch ?? fetch;

  return {
    async request({ url, headers = {} }): Promise<HttpResponse> {
      const controller = new AbortController();
      let phase: "connect" | "total" = "connect";
      let timer = setTimeout(() => controller.abort(new Error("connect timeout")), connectTimeout * 1000);

      try {
        const response = await fetchImpl(url, {
          headers,
          signal: controller.signal,
          redirect: "error",
        });
        clearTimeout(timer);
        phase = "total";
        timer = setTimeout(() => controller.abort(new Error("total timeout")), timeout * 1000);

        const body = await response.text();
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          body,
        };
      } catch (caught) {
        const reason = caught instanceof Error ? caught.message : String(caught);
        const timedOut = controller.signal.aborted;
        throw new GateApiError({
          code: "gate.network",
          message: timedOut
            ? `GitHub request timed out (${phase === "connect" ? `${connectTimeout}s connect` : `${timeout}s total`})`
            : `cannot reach api.github.com: ${clip(reason, 160)}`,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
