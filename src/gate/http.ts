import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  request(request: HttpRequest): HttpResponse;
}

export interface CurlTransportOptions {
  timeoutSeconds?: number;
  connectTimeoutSeconds?: number;
}

export function createCurlTransport(options: CurlTransportOptions = {}): HttpTransport {
  const timeout = options.timeoutSeconds ?? 30;
  const connectTimeout = options.connectTimeoutSeconds ?? 10;

  return {
    request({ url, headers = {} }): HttpResponse {
      const directory = mkdtempSync(join(tmpdir(), "ratchet-gate-"));
      const headerPath = join(directory, "headers.txt");
      try {
        const config = `${Object.entries(headers)
          .map(([name, value]) => `header = "${escapeCurlConfig(`${name}: ${value}`)}"`)
          .join("\n")}\n`;

        let proc: ReturnType<typeof Bun.spawnSync>;
        try {
          proc = Bun.spawnSync({
            cmd: [
              "curl",
              "-q",
              "--config",
              "-",
              "-sS",
              "--max-time",
              String(timeout),
              "--connect-timeout",
              String(connectTimeout),
              "--proto",
              "=https",
              "--dump-header",
              headerPath,
              "--write-out",
              "\n%{http_code}",
              url,
            ],
            stdin: new TextEncoder().encode(config),
            stdout: "pipe",
            stderr: "pipe",
          });
        } catch (caught) {
          const reason = caught instanceof Error ? caught.message : String(caught);
          throw new GateApiError({
            code: "gate.network",
            message: `cannot run curl (required for the GitHub evidence adapter): ${clip(reason, 160)}`,
          });
        }

        if (proc.exitCode !== 0) {
          const stderr = (proc.stderr?.toString() ?? "").trim();
          throw new GateApiError({
            code: "gate.network",
            message: `curl failed with exit ${proc.exitCode ?? "signal"}: ${clip(stderr || "no output", 200)}`,
          });
        }

        const raw = proc.stdout?.toString() ?? "";
        const split = raw.lastIndexOf("\n");
        const body = split >= 0 ? raw.slice(0, split) : "";
        const status = Number((split >= 0 ? raw.slice(split + 1) : "").trim());
        if (!Number.isInteger(status) || status < 100 || status > 599) {
          throw new GateApiError({
            code: "gate.api_error",
            message: "curl returned no usable HTTP status for the GitHub request",
          });
        }

        return { status, headers: readHeaders(headerPath), body };
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

function escapeCurlConfig(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function readHeaders(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (name.length === 0) continue;
    headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}
