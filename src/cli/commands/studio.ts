import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConfigError } from "../../config";
import { VERSION } from "../../version";
import { renderStudio } from "../../studio/render";
import { startStudioServer } from "../../studio/serve";
import { collectStudio, type StudioLang } from "../../studio/snapshot";
import type { Command } from "../args";
import { findGitRoot } from "../../config/git";
import { error, result } from "../output";
import type { CommandResult, GlobalOptions } from "../types";

type StudioCommand = Extract<Command, { kind: "studio-build" | "studio-serve" }>;

function display(root: string, path: string): string {
  const relative = resolve(path).startsWith(resolve(root)) ? resolve(path).slice(resolve(root).length + 1) : path;
  return relative.replaceAll("\\", "/");
}

function configFailure(caught: ConfigError): CommandResult {
  return {
    command: "studio",
    exitCode: 3,
    summary: caught.message,
    data: {},
    errors: [
      error(
        "studio.config",
        caught.message,
        "Studio cannot render a ledger it cannot locate; guessing the ledger path would put numbers on the page that no command agrees with.",
        "ratchet.yaml",
        "Fix the reported key or run `ratchet init`.",
        "ratchet ledger lint",
      ),
    ],
    next: ["ratchet ledger lint"],
    human: [],
  };
}

export async function runStudioCommand(command: StudioCommand, global: GlobalOptions): Promise<CommandResult> {
  const root = findGitRoot(process.cwd()) ?? process.cwd();
  const lang: StudioLang = command.lang;
  try {
    if (command.kind === "studio-build") {
      const outDir = resolve(root, command.out);
      const build = await collectStudio({
        root,
        configPath: global.config,
        repoOverride: global.repo,
        version: VERSION,
      });
      const html = renderStudio(build.snapshot, lang);
      const json = `${JSON.stringify(build.snapshot, null, 2)}\n`;
      mkdirSync(outDir, { recursive: true });
      const htmlPath = join(outDir, "index.html");
      const jsonPath = join(outDir, "ledger.json");
      writeFileSync(htmlPath, html);
      writeFileSync(jsonPath, json);

      const violations = build.snapshot.violations;
      const errors = violations.filter((item) => item.severity === "error");
      const warnings = violations.filter((item) => item.severity === "warning");
      const exitCode = errors.length > 0 ? 4 : 0;
      const summary = `studio build · ${build.snapshot.counts.entries} entries · ${display(root, htmlPath)} (${Buffer.byteLength(html, "utf8")} bytes)`;
      const human = [
        summary,
        `  ledger: ${display(root, jsonPath)} (${Buffer.byteLength(json, "utf8")} bytes)`,
        `  audit: ${build.snapshot.audit.command.command} ${build.snapshot.audit.command.args}`,
        `  lint: ${build.snapshot.commands.lint.command} ${build.snapshot.commands.lint.args}`,
      ];
      if (violations.length > 0) {
        human.push("", `  ${errors.length} error(s) · ${warnings.length} warning(s) rendered on the page:`);
        for (const item of violations.slice(0, 10)) human.push(`    ${item.severity}: ${item.code}  ${item.message}`);
      }
      human.push("", "Next:", `  open ${display(root, htmlPath)}`, `  ${build.snapshot.audit.command.command} ${build.snapshot.audit.command.args}`);
      return result(
        "studio build",
        exitCode,
        summary,
        {
          out: display(root, htmlPath),
          files: [
            { path: display(root, htmlPath), bytes: Buffer.byteLength(html, "utf8") },
            { path: display(root, jsonPath), bytes: Buffer.byteLength(json, "utf8") },
          ],
          entries: build.snapshot.counts.entries,
          candidates: build.snapshot.counts.candidates,
          violations: { errors: errors.length, warnings: warnings.length },
          audit_command: `${build.snapshot.audit.command.command} ${build.snapshot.audit.command.args}`,
          lint_command: `${build.snapshot.commands.lint.command} ${build.snapshot.commands.lint.args}`,
        },
        errors.map((item) =>
          error(item.code, item.message, "The page rendered this finding, but a ledger that fails lint cannot be trusted as a source.", item.path, "Fix the finding and rebuild.", "ratchet ledger lint"),
        ),
        [],
        human,
      );
    }

    const server = await startStudioServer({
      root,
      configPath: global.config,
      repoOverride: global.repo,
      lang,
      port: command.port,
    });
    const summary = `studio serve · ${server.url} · rebuilding on every request`;
    let stopped = false;
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      await server.close();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
    const human = [
      summary,
      "  bind: 127.0.0.1 only",
      "  reads: ratchet.yaml, docs/ledger/**, docs/ticks/*.json (never writes)",
      "",
      "Next:",
      `  open ${server.url}`,
      "  Ctrl-C to stop",
    ];
    const started = result(
      "studio serve",
      0,
      summary,
      { url: server.url, port: Number(new URL(server.url).port), lang },
      [],
      [],
      human,
    );
    if (global.json) {
      process.stdout.write(`${JSON.stringify({ schema_version: 1, command: started.command, ok: true, exit_code: 0, summary, data: started.data, errors: [], next: [] }, null, 2)}\n`);
    } else if (!global.quiet) {
      for (const line of human) process.stdout.write(`${line}\n`);
    }
    await server.closed;
    return { ...started, summary: `studio serve · stopped` };
  } catch (caught) {
    if (caught instanceof ConfigError) return configFailure(caught);
    throw caught;
  }
}
