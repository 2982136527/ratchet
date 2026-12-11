import { createServer, type Server } from "node:http";
import { VERSION } from "../version";
import { renderStudio } from "./render";
import { collectStudio, type StudioLang } from "./snapshot";

export interface StudioServerOptions {
  root: string;
  configPath: string | null;
  repoOverride: string | null;
  lang: StudioLang;
  port: number;
}

export interface StudioServer {
  server: Server;
  url: string;
  closed: Promise<void>;
  close(): Promise<void>;
}

export async function startStudioServer(options: StudioServerOptions): Promise<StudioServer> {
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const build = await collectStudio({
          root: options.root,
          configPath: options.configPath,
          repoOverride: options.repoOverride,
          version: VERSION,
        });
        if (request.url === "/ledger.json") {
          const body = `${JSON.stringify(build.snapshot, null, 2)}\n`;
          response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          response.end(body);
          return;
        }
        if (request.url !== "/" && request.url !== "/index.html") {
          response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          response.end("not found\n");
          return;
        }
        const body = renderStudio(build.snapshot, options.lang);
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(body);
      } catch (caught) {
        response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        response.end(`studio could not read the ledger: ${caught instanceof Error ? caught.message : String(caught)}\n`);
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : options.port;
  const url = `http://127.0.0.1:${port}/`;

  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  server.on("close", () => resolveClosed());

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await closed;
  };

  return { server, url, closed, close };
}
