import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CodeConfig } from "../config";
import type { ToolCall, ToolSpec } from "./provider";
import { checkPermission, type CodeToolName, type PermissionPolicy } from "./permissions";
import { gateFixCommands, matchGatedCommand, refusalBox, type GateRefusal, type GateRunner } from "./gate";

export interface NoteEvidence {
  kind: "file" | "commit" | "command";
  value: string;
}

export interface NoteInput {
  statement: string;
  class_key: string;
  evidence: NoteEvidence[];
}

export interface NoteResult {
  ok: boolean;
  text: string;
  id?: string;
}

export interface ToolRuntime {
  root: string;
  repo: string;
  defaultBranch: string;
  config: CodeConfig;
  sessionId: string;
  permission: PermissionPolicy;
  sessionAllowed: Set<CodeToolName>;
  askUser: (question: string) => Promise<string>;
  gate: GateRunner;
  note: (input: NoteInput) => Promise<NoteResult>;
  signal?: AbortSignal;
}

export type ToolDisplay =
  | { kind: "gate"; refusal: GateRefusal }
  | { kind: "note"; id: string; statement: string }
  | { kind: "tool"; header: string; tail: string[] };

export interface ToolOutcome {
  content: string;
  gate?: "refused" | "passed";
  display?: ToolDisplay;
}

const MAX_OUTPUT = 30_000;
const MAX_READ_BYTES = 1_000_000;

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: "read",
    description: "Read a file in the repository. Returns the text with line numbers for the requested range.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Repository-relative path" },
        offset: { type: "number", description: "1-based first line (default 1)" },
        limit: { type: "number", description: "Maximum lines (default 400, max 2000)" },
      },
      required: ["path"],
    },
  },
  {
    name: "grep",
    description: "Search file contents with a JavaScript regular expression. Returns path:line: text, capped at 200 hits.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string", description: "Repository-relative directory or file (default .)" },
        glob: { type: "string", description: "Optional filename glob such as *.ts" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "glob",
    description: "List repository files matching a glob such as src/**/*.ts (capped at 200).",
    parameters: {
      type: "object",
      properties: { pattern: { type: "string" } },
      required: ["pattern"],
    },
  },
  {
    name: "write",
    description: "Write a whole file (creates parent directories). Prefer edit for existing files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit",
    description: "Replace an exact string in a file. old_string must match exactly once unless replace_all is true. Fails on 0 or multiple matches.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  {
    name: "bash",
    description: "Run a bash command in the repository root. Gated release commands are checked by ratchet gate verify first and cannot be approved interactively.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_ms: { type: "number", description: "Timeout in milliseconds (default 120000, max 600000)" },
      },
      required: ["command"],
    },
  },
  {
    name: "ask_user",
    description: "Ask the operator a question when a decision cannot be read from the repository. Unavailable in --print mode.",
    parameters: {
      type: "object",
      properties: { question: { type: "string" } },
      required: ["question"],
    },
  },
  {
    name: "note",
    description: "Record a ledger candidate (kind: seen, source: session:<id>). Never creates or promotes a rule. Evidence must include at least one file (path:line), commit (40-hex SHA), or command (<command>; exit=<n>) item.",
    parameters: {
      type: "object",
      properties: {
        statement: { type: "string", description: "One imperative sentence, max 200 chars" },
        class_key: { type: "string", description: "kebab-case class, 3-64 chars, e.g. release-exact-sha" },
        evidence: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["file", "commit", "command"] },
              value: { type: "string", description: "file: path:line; commit: 40-hex SHA; command: <command>; exit=<n>" },
            },
            required: ["kind", "value"],
          },
        },
      },
      required: ["statement", "class_key", "evidence"],
    },
  },
];

function toolArgs(call: ToolCall): Record<string, unknown> {
  return typeof call.args === "object" && call.args !== null ? (call.args as Record<string, unknown>) : {};
}

function text(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" ? value : null;
}

function integer(args: Record<string, unknown>, key: string): number | null {
  const value = args[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function resolveInside(root: string, path: string): string | null {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const relation = relative(root, absolute);
  if (relation.startsWith("..") || isAbsolute(relation)) return null;
  return absolute;
}

function error(text: string): ToolOutcome {
  return { content: `ERROR: ${text}` };
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "coverage", ".ratchet", ".cache"]);

function walk(root: string, start: string, visit: (path: string) => void): void {
  const absolute = join(root, start);
  if (!existsSync(absolute)) return;
  const stat = statSync(absolute);
  if (stat.isFile()) {
    visit(start);
    return;
  }
  for (const name of readdirSync(absolute).sort()) {
    if (SKIP_DIRS.has(name)) continue;
    walk(root, join(start, name), visit);
  }
}

export function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] as string;
    if (char === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        out += "(?:.*/)?";
        index += 2;
      } else {
        out += ".*";
        index += 1;
      }
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`);
}

function globMatcher(pattern: string): (path: string) => boolean {
  const expression = globToRegExp(pattern);
  return (path) => expression.test(path);
}

function truncateOutput(text: string, limit = MAX_OUTPUT): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, Math.floor(limit / 2));
  const tail = text.slice(text.length - Math.floor(limit / 2));
  return `${head}\n…[output truncated: ${text.length - limit} chars omitted]…\n${tail}`;
}

export async function runTool(call: ToolCall, runtime: ToolRuntime): Promise<ToolOutcome> {
  const tool = call.name as CodeToolName;
  const args = toolArgs(call);
  if (!TOOL_SPECS.some((spec) => spec.name === call.name)) return error(`unknown tool ${call.name}`);
  let gatedMatched = false;

  if (tool === "bash") {
    const command = text(args, "command");
    if (command === null || command.trim().length === 0) return error("bash requires a non-empty command");
    const pattern = matchGatedCommand(command, runtime.config.gated_commands);
    if (pattern !== null) {
      const result = await runtime.gate(runtime.root, runtime.defaultBranch);
      if (result.exit_code !== 0) {
        const refusal: GateRefusal = {
          blocked: command,
          pattern,
          exit_code: result.exit_code,
          head: result.head,
          output: result.output,
          fix: gateFixCommands(runtime.defaultBranch, result.output),
        };
        const box = refusalBox(refusal).join("\n");
        return { content: `GATED COMMAND REFUSED. The command did not run.\n${box}`, gate: "refused", display: { kind: "gate", refusal } };
      }
      gatedMatched = true;
    }
  }

  if (gatedMatched) {
    if (runtime.permission.permissions.bash === "deny") {
      return { content: "[denied] bash is set to deny in ratchet.yaml; a gated command cannot override the policy deny" };
    }
  } else {
    const permission = await checkPermission(runtime.permission, tool, describeCall(tool, args), runtime.sessionAllowed);
    if (!permission.ok) return { content: permission.message };
  }
  if (tool === "ask_user" && !runtime.permission.interactive) {
    return { content: "[denied] ask_user is unavailable in --print mode; ask the operator to run interactively" };
  }

  switch (tool) {
    case "read": {
      const path = text(args, "path");
      if (path === null) return error("read requires path");
      const absolute = resolveInside(runtime.root, path);
      if (absolute === null) return error(`${path} is outside the repository`);
      if (!existsSync(absolute) || !statSync(absolute).isFile()) return error(`${path} does not exist`);
      if (statSync(absolute).size > MAX_READ_BYTES) return error(`${path} is larger than ${MAX_READ_BYTES} bytes`);
      const content = readFileSync(absolute, "utf8");
      const lines = content.split("\n");
      const offset = Math.max(1, integer(args, "offset") ?? 1);
      const limit = Math.min(2000, Math.max(1, integer(args, "limit") ?? 400));
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const body = slice.map((line, index) => `${offset + index}\t${line}`).join("\n");
      const more = offset - 1 + limit < lines.length ? `\n…[${lines.length - (offset - 1 + limit)} more lines; call read with offset ${offset + limit}]` : "";
      return { content: `${path} (${lines.length} lines)\n${body}${more}`, display: { kind: "tool", header: `read ${path} (${lines.length} lines)`, tail: [] } };
    }
    case "grep": {
      const pattern = text(args, "pattern");
      if (pattern === null) return error("grep requires pattern");
      let expression: RegExp;
      try {
        expression = new RegExp(pattern);
      } catch (caught) {
        return error(`invalid regular expression: ${caught instanceof Error ? caught.message : String(caught)}`);
      }
      const start = text(args, "path") ?? ".";
      const glob = text(args, "glob");
      const matches: string[] = [];
      walk(runtime.root, start, (path) => {
        if (matches.length >= 200) return;
        if (glob !== null && !globMatcher(glob)(path.split("/").pop() ?? path)) return;
        const absolute = join(runtime.root, path);
        if (statSync(absolute).size > MAX_READ_BYTES) return;
        const content = readFileSync(absolute, "utf8");
        if (content.includes("\u0000")) return;
        content.split("\n").forEach((line, index) => {
          if (matches.length < 200 && expression.test(line)) matches.push(`${path}:${index + 1}: ${line.slice(0, 300)}`);
        });
      });
      return { content: matches.length === 0 ? `no matches for ${pattern}` : matches.join("\n"), display: { kind: "tool", header: `grep ${pattern} (${matches.length} hits)`, tail: [] } };
    }
    case "glob": {
      const pattern = text(args, "pattern");
      if (pattern === null) return error("glob requires pattern");
      const matches: string[] = [];
      walk(runtime.root, ".", (path) => {
        if (matches.length < 200 && globMatcher(pattern)(path.replace(/^\.\//, ""))) matches.push(path);
      });
      return { content: matches.length === 0 ? `no files match ${pattern}` : matches.join("\n"), display: { kind: "tool", header: `glob ${pattern} (${matches.length} files)`, tail: [] } };
    }
    case "write": {
      const path = text(args, "path");
      const content = text(args, "content");
      if (path === null || content === null) return error("write requires path and content");
      const absolute = resolveInside(runtime.root, path);
      if (absolute === null) return error(`${path} is outside the repository`);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
      return { content: `wrote ${path} (${content.length} bytes)`, display: { kind: "tool", header: `write ${path} (${content.split("\n").length} lines)`, tail: [] } };
    }
    case "edit": {
      const path = text(args, "path");
      const oldString = text(args, "old_string");
      const newString = text(args, "new_string");
      if (path === null || oldString === null || newString === null) return error("edit requires path, old_string, and new_string");
      const absolute = resolveInside(runtime.root, path);
      if (absolute === null) return error(`${path} is outside the repository`);
      if (!existsSync(absolute)) return error(`${path} does not exist`);
      if (oldString.length === 0) return error("old_string must not be empty");
      const content = readFileSync(absolute, "utf8");
      const count = content.split(oldString).length - 1;
      const replaceAll = args.replace_all === true;
      if (count === 0) return error(`old_string not found in ${path}`);
      if (count > 1 && !replaceAll) return error(`old_string matches ${count} times in ${path}; include more context or set replace_all`);
      const next = replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, newString);
      writeFileSync(absolute, next);
      const added = newString.split("\n").length - oldString.split("\n").length;
      return { content: `edited ${path} (${count} replacement${count === 1 ? "" : "s"})`, display: { kind: "tool", header: `edit ${path} (${added >= 0 ? "+" : ""}${added} lines)`, tail: [] } };
    }
    case "bash": {
      const command = text(args, "command") as string;
      const timeout = Math.min(600_000, Math.max(1000, integer(args, "timeout_ms") ?? 120_000));
      const child = Bun.spawn(["bash", "-lc", command], { cwd: runtime.root, stdout: "pipe", stderr: "pipe" });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeout);
      const abort = (): void => {
        child.kill();
      };
      runtime.signal?.addEventListener("abort", abort, { once: true });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      clearTimeout(timer);
      runtime.signal?.removeEventListener("abort", abort);
      const output = truncateOutput([stdout, stderr].filter((item) => item.length > 0).join("\n"));
      const tail = output.split("\n").slice(-5);
      const status = timedOut ? `timeout after ${timeout}ms` : runtime.signal?.aborted === true ? "aborted" : `exit ${exitCode}`;
      return {
        content: `${status}\n${output}`.trimEnd(),
        gate: gatedMatched ? "passed" : undefined,
        display: { kind: "tool", header: `bash: ${command}`, tail: tail.slice(0, 5) },
      };
    }
    case "ask_user": {
      const question = text(args, "question");
      if (question === null) return error("ask_user requires question");
      const answer = await runtime.askUser(question);
      return { content: answer, display: { kind: "tool", header: `ask_user: ${question}`, tail: [answer] } };
    }
    case "note": {
      const statement = text(args, "statement");
      const classKey = text(args, "class_key");
      const rawEvidence = Array.isArray(args.evidence) ? args.evidence : [];
      if (statement === null || classKey === null) return error("note requires statement and class_key");
      if (rawEvidence.length === 0) return error("note requires at least one evidence item");
      const evidence: NoteEvidence[] = [];
      for (const item of rawEvidence) {
        const record = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
        const kind = record.kind;
        const value = record.value;
        if ((kind !== "file" && kind !== "commit" && kind !== "command") || typeof value !== "string") {
          return error('note evidence items must be {kind:"file"|"commit"|"command", value:string}');
        }
        evidence.push({ kind, value });
      }
      const result = await runtime.note({ statement, class_key: classKey, evidence });
      const display: ToolDisplay | undefined = result.ok && result.id !== undefined ? { kind: "note", id: result.id, statement } : undefined;
      return { content: result.text, display };
    }
    default:
      return error(`unknown tool ${call.name}`);
  }
}

function describeCall(tool: CodeToolName, args: Record<string, unknown>): string {
  if (tool === "bash") return String(args.command ?? "");
  if (tool === "write" || tool === "edit") return `${String(args.path ?? "?")} (${tool === "write" ? "whole file" : "exact-string edit"})`;
  if (tool === "read" || tool === "glob") return String(args.path ?? args.pattern ?? "?");
  if (tool === "grep") return `${String(args.pattern ?? "?")} in ${String(args.path ?? ".")}`;
  if (tool === "note") return `note "${String(args.statement ?? "?")}"`;
  return String(args.question ?? "");
}
