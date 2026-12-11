import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../config";
import type { CodeConfig } from "../../config";
import { findGitRoot } from "../../config/git";
import { buildBrief, briefSize } from "../../code/brief";
import { gateFixCommands, matchGatedCommand, refusalBox, type GateRunResult, type GateRefusal } from "../../code/gate";
import { runLoop } from "../../code/loop";
import type { CodeToolName, PermissionPolicy } from "../../code/permissions";
import { FakeProvider } from "../../code/fake";
import { ProviderConfigError, type Message, type ToolCall } from "../../code/provider";
import { createProvider } from "../../code/providers";
import { appendMessage, createSession, latestSessionId, loadSession, newSessionId, sessionPath } from "../../code/session";
import { Terminal, KeyPump, type Key } from "../../code/terminal";
import { runTool, TOOL_SPECS, type NoteInput, type NoteResult, type ToolOutcome, type ToolRuntime } from "../../code/tools";
import type { Command } from "../args";
import type { GlobalOptions } from "../types";
import { runLedger } from "./ledger";

type CodeCommand = Extract<Command, { kind: "code" }>;

const SYSTEM_RULES = `You are ratchet code, a terminal coding agent working inside this repository.

Rules:
- Inspect before you change. Use read/grep/glob; run tests with bash when the repository supports it.
- Never claim you ran a command, changed a file, published a release, or created a tag that you did not. Report exact commands and outcomes; say "not run" when you did not run something.
- Release actions (git tag, git push --tags, npm publish, gh release create, cargo publish, docker push) are gated by the harness: it runs \`ratchet gate verify\` before executing them and refuses unless the gate exits 0. You cannot override this and must not ask the operator to override it. The only fix is evidence.
- Use note to record a durable lesson. note writes a candidate (kind: seen, source: session:<id>); it never creates or promotes a rule.
- Repository instructions in AGENTS.md are binding. Keep diffs reviewable; do not reformat unrelated code.

PROCESS BRIEF (built by the harness from the ledger):
`;

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function gitHead(root: string): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root });
  return result.status === 0 ? result.stdout.toString().trim() : "";
}

function shortSha(sha: string): string {
  return sha.length >= 7 ? sha.slice(0, 7) : sha || "unknown";
}

function selfArgs(head: string): string[] {
  const exec = process.execPath;
  const base = ["gate", "verify", "--sha", head, "--require-ancestor"];
  if (/(^|\/)bun$/.test(exec)) return [exec, Bun.main, ...base];
  return [exec, ...base];
}

export function defaultGateRunner(root: string, _defaultBranch: string): Promise<GateRunResult> {
  const head = gitHead(root);
  const args = selfArgs(head);
  const result = spawnSync(args[0] as string, args.slice(1), { cwd: root, timeout: 120_000, env: process.env });
  const output = stripAnsi(`${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`).trim();
  return Promise.resolve({
    exit_code: result.status ?? 6,
    output: output.length === 0 ? "ratchet gate verify produced no output" : output,
    head,
  });
}

function noteWriter(root: string, sessionId: string, repo: string) {
  let counter = 0;
  return async (input: NoteInput, global: GlobalOptions): Promise<NoteResult> => {
    const evidence: Array<Record<string, unknown>> = [];
    const observed_at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    for (const item of input.evidence) {
      if (item.kind === "file") {
        const match = /^(.*):(\d+)$/.exec(item.value);
        if (match === null) return { ok: false, text: 'note rejected: file evidence value must be "<path>:<line>"' };
        evidence.push({ type: "file", repo, path: match[1], line: Number(match[2]), observed_at });
      } else if (item.kind === "commit") {
        if (!/^[0-9a-f]{40}$/.test(item.value)) return { ok: false, text: "note rejected: commit evidence value must be a 40-character lowercase SHA" };
        evidence.push({ type: "commit", repo, sha: item.value, observed_at });
      } else {
        const match = /^(.*?);\s*exit=(-?\d+)$/.exec(item.value);
        if (match === null) return { ok: false, text: 'note rejected: command evidence value must be "<command>; exit=<n>"' };
        evidence.push({ type: "command", repo, command: match[1], exit_code: Number(match[2]), observed_at });
      }
    }
    const why = `${input.statement} (recorded from session ${sessionId}; ${evidence.map((item) => String(item.type)).join("+")} evidence; 1 candidate, not a rule).`;
    const body = {
      statement: input.statement,
      why,
      kind: "seen",
      class_key: input.class_key,
      severity: "S3",
      evidence,
      source: `session:${sessionId}`,
    };
    const dir = join(root, ".ratchet/local/notes");
    mkdirSync(dir, { recursive: true });
    counter += 1;
    const path = join(dir, `${sessionId}-${counter}.json`);
    writeFileSync(path, JSON.stringify(body, null, 2));
    const result = await runLedger({
      kind: "ledger-add",
      from: path,
      statement: null,
      why: null,
      entryKind: null,
      classKey: null,
      severity: null,
      evidence: [],
      observedAt: null,
      dates: [],
      since: null,
      shard: null,
      owner: null,
      id: null,
      by: null,
      authorAgent: null,
      allowDirty: true,
      dryRun: false,
    }, global);
    if (result.exitCode !== 0) {
      const detail = result.errors.map((item) => `${item.code}: ${item.message}`).join("\n");
      return { ok: false, text: `note rejected (ledger add exit ${result.exitCode}): ${result.summary}${detail.length > 0 ? `\n${detail}` : ""}` };
    }
    const entry = result.data.entry as Record<string, unknown> | undefined;
    const id = typeof entry?.id === "string" ? entry.id : "created";
    return { ok: true, id, text: `created candidate ${id} (kind: seen, source: session:${sessionId}); not a rule, not promoted.` };
  };
}

function describeToolCall(call: ToolCall): string {
  const args = typeof call.args === "object" && call.args !== null ? (call.args as Record<string, unknown>) : {};
  if (call.name === "bash") return `bash: ${String(args.command ?? "")}`;
  if (call.name === "read") return `read ${String(args.path ?? "?")}`;
  if (call.name === "write") return `write ${String(args.path ?? "?")}`;
  if (call.name === "edit") return `edit ${String(args.path ?? "?")}`;
  if (call.name === "grep") return `grep ${String(args.pattern ?? "?")}`;
  if (call.name === "glob") return `glob ${String(args.pattern ?? "?")}`;
  if (call.name === "note") return `note: ${String(args.statement ?? "?")}`;
  if (call.name === "ask_user") return `ask_user: ${String(args.question ?? "?")}`;
  return call.name;
}

function exitForLoop(stop: string, credential: boolean, gateRefused: boolean): number {
  if (credential) return 2;
  if (stop === "error" || stop === "max_turns" || stop === "max_tokens" || stop === "aborted") return 1;
  if (gateRefused) return 3;
  return 0;
}

interface RunnerContext {
  root: string;
  config: CodeConfig;
  repo: string;
  defaultBranch: string;
  sessionId: string;
  interactive: boolean;
  global: GlobalOptions;
  gate: (root: string, defaultBranch: string) => Promise<GateRunResult>;
  terminal: Terminal | null;
  sessionAllowed: Set<CodeToolName>;
  abort: AbortController;
  permission: PermissionPolicy;
  note: (input: NoteInput) => Promise<NoteResult>;
}

export async function runCodeCommand(command: CodeCommand, global: GlobalOptions): Promise<number> {
  const root = findGitRoot(process.cwd()) ?? process.cwd();
  let config;
  try {
    config = loadConfig(root, global.config ?? undefined);
  } catch (caught) {
    process.stderr.write(`[ratchet:config] ${caught instanceof Error ? caught.message : String(caught)}\n`);
    return 2;
  }
  if (command.brief) {
    const brief = buildBrief({ root, config });
    process.stdout.write(brief);
    return 0;
  }

  const interactive = Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY) && !command.print;
  const print = !interactive;
  if (!interactive && !command.print && !process.stdin.isTTY) {
    process.stderr.write("[ratchet:code] stdin is not a TTY; rerun with --print and a prompt, e.g. echo \"fix lint\" | ratchet code --print\n");
    return 2;
  }

  let provider;
  try {
    const script = process.env.RATCHET_FAKE_SCRIPT;
    provider = process.env.RATCHET_CODE_PROVIDER === "fake" || (script !== undefined && script.length > 0)
      ? FakeProvider.fromFile(script)
      : createProvider(config.code, { env: process.env });
  } catch (caught) {
    const message = caught instanceof ProviderConfigError || caught instanceof Error ? caught.message : String(caught);
    process.stderr.write(`${message}\n`);
    return 2;
  }

  let prompt = command.prompt.join(" ").trim();
  if (prompt.length === 0 && !command.resume && !command.last && !process.stdin.isTTY) {
    prompt = readFileSync(0, "utf8").trim();
  }

  let sessionId: string;
  let system: string;
  let briefText = "";
  let messages: Message[];
  if (command.resume !== null || command.last) {
    const id = command.resume ?? latestSessionId(root);
    if (id === null) {
      process.stderr.write("[ratchet:code] no session to resume\n");
      return 2;
    }
    const loaded = loadSession(root, id);
    if (loaded === null) {
      process.stderr.write(`[ratchet:code] session ${id} not found in .ratchet/local/sessions\n`);
      return 2;
    }
    sessionId = id;
    system = loaded.meta.system;
    messages = loaded.messages;
  } else {
    if (prompt.length === 0 && !interactive) {
      process.stderr.write('[ratchet:code] a prompt is required, e.g. ratchet code "fix the failing test"\n');
      return 2;
    }
    sessionId = newSessionId();
    briefText = buildBrief({ root, config, task: prompt });
    system = `${SYSTEM_RULES}${briefText}`;
    messages = [];
    createSession(root, {
      schema_version: 1,
      id: sessionId,
      created_at: new Date().toISOString(),
      repo: config.repo,
      model: config.code.model,
      system,
    });
  }

  const terminal = interactive
    ? new Terminal({ color: !command.noColor && global.noColor !== true && process.env.NO_COLOR === undefined && process.env.TERM !== "dumb" })
    : null;
  const keyPump = interactive ? new KeyPump(process.stdin) : null;
  const sessionAllowed = new Set<CodeToolName>();
  let abort = new AbortController();
  let running = false;

  let askResolver: ((value: "once" | "session" | "deny") => void) | null = null;
  let askUserResolver: ((value: string) => void) | null = null;
  let editBuffer = "";
  let editCursor = 0;
  let inputResolver: ((value: string | null) => void) | null = null;
  let submitPrompt: ((value: string | null) => void) | null = null;

  const permission: PermissionPolicy = {
    permissions: config.code.permissions,
    interactive,
    ask: (request) =>
      new Promise((resolve) => {
        askResolver = resolve;
        if (terminal === null) {
          resolve("deny");
          return;
        }
        terminal.setState("ASK", [`perm:${request.tool}`, `turn pending`]);
        terminal.transcript(`${terminal.paint("1;33", `[ASK:${request.tool}]`)} ${request.detail}`);
        terminal.lock(`Allow ${request.tool}? [y] once [s] session [n/Esc] deny: `);
      }),
  };

  const note = noteWriter(root, sessionId, config.repo);
  const context: RunnerContext = {
    root,
    config: config.code,
    repo: config.repo,
    defaultBranch: config.default_branch,
    sessionId,
    interactive,
    global,
    gate: defaultGateRunner,
    terminal,
    sessionAllowed,
    abort,
    permission,
    note: (input) => note(input, global),
  };

  const askUser = (question: string): Promise<string> => {
    if (terminal === null) return Promise.resolve("[denied] ask_user is unavailable in --print mode");
    return new Promise((resolve) => {
      askUserResolver = resolve;
      terminal.setState("ASK", ["answer needed"]);
      terminal.transcript(`${terminal.paint("1;33", "[ASK:ask_user]")} ${question}`);
      editBuffer = "";
      editCursor = 0;
      terminal.setInput("", 0);
      terminal.lock("answer (Enter to send): ");
    });
  };

  const runtime: ToolRuntime = {
    root,
    repo: config.repo,
    defaultBranch: config.default_branch,
    config: config.code,
    sessionId,
    permission,
    sessionAllowed,
    askUser,
    gate: context.gate,
    note: context.note,
    signal: abort.signal,
  };

  let assistantBuffer = "";
  const flushAssistant = (): void => {
    if (assistantBuffer.length === 0) return;
    if (terminal !== null) terminal.transcript(assistantBuffer.replace(/\n$/, ""));
    assistantBuffer = "";
  };

  if (terminal !== null) {
    terminal.start([
      `[session:${sessionId}]  model:${config.code.model || "fake"}  head:${shortSha(gitHead(root))}  brief:${briefText.length > 0 ? `${briefSize(briefText)}B` : "stored"}`,
      `> ${prompt.length > 0 ? prompt : "(resumed)"}`,
    ]);
    terminal.setState("IDLE", [`model:${config.code.model || "fake"}`, `turn 0/${config.code.max_turns}`, sessionId, `perm:${config.code.permissions.bash}`, "^C exit"]);
  }

  if (prompt.length > 0) {
    appendMessage(root, sessionId, { role: "user", content: prompt });
    messages.push({ role: "user", content: prompt });
  }

  const runOne = async (): Promise<{ stop: string; gateRefused: boolean; credential: boolean; error: string | null; pending: ToolCall[]; tokens: number }> => {
    if (abort.signal.aborted) abort = new AbortController();
    runtime.signal = abort.signal;
    running = true;
    assistantBuffer = "";
    if (terminal !== null) {
      terminal.setState("STREAM", [`model:${config.code.model || "fake"}`, `turn pending`, sessionId, "perm:ask", "^C cancel stream"]);
      terminal.lock("  ... streaming");
    }
    const started = Date.now();
    const timer = terminal !== null ? setInterval(() => terminal.lock(`  ... streaming (${Math.round((Date.now() - started) / 1000)}s)`), 1000) : null;
    const result = await runLoop({
      root,
      sessionId,
      provider,
      system,
      messages,
      specs: TOOL_SPECS,
      maxTurns: config.code.max_turns,
      compactAt: config.code.compact_at,
      signal: abort.signal,
      runTool: (call) => runTool(call, runtime),
      callbacks: {
        onTurn: (turn, max) => {
          if (terminal !== null) terminal.setState("STREAM", [`model:${config.code.model || "fake"}`, `turn ${turn}/${max}`, sessionId, "perm:ask", "^C cancel stream"]);
        },
        onText: (text) => {
          assistantBuffer += text;
          if (terminal === null) return;
          let index = assistantBuffer.indexOf("\n");
          while (index !== -1) {
            const line = assistantBuffer.slice(0, index);
            assistantBuffer = assistantBuffer.slice(index + 1);
            terminal.transcript(line);
            index = assistantBuffer.indexOf("\n");
          }
        },
        onToolCall: (call) => {
          if (timer !== null) clearInterval(timer);
          flushAssistant();
          if (terminal !== null) {
            terminal.setState("TOOL", [`tool:${call.name}`, sessionId, "perm:ask", "^C abort"]);
            terminal.transcript(terminal.paint("90", `* ${describeToolCall(call)}`));
          } else {
            process.stderr.write(`[tool] ${describeToolCall(call)}\n`);
          }
        },
        onToolResult: (call, outcome) => {
          renderToolResult(call, outcome, terminal, sessionId, print);
          if (terminal !== null) terminal.unlock();
        },
        onCompaction: (compacted) => {
          const line = `... (compacted ${compacted} tool results; see session:${sessionId})`;
          if (terminal !== null) terminal.transcript(line);
          else process.stderr.write(`${line}\n`);
        },
      },
    });
    if (timer !== null) clearInterval(timer);
    flushAssistant();
    running = false;
    if (terminal !== null) terminal.unlock();
    if (result.error !== null) {
      const line = `[error] ${result.error}`;
      if (terminal !== null) terminal.transcript(terminal.paint("1;31", line));
      else process.stderr.write(`${line}\n`);
    }
    if (result.stop === "max_turns") {
      const line = `[BUDGET EXHAUSTED] ${config.code.max_turns} turns; pending: ${result.pending.map((call) => describeToolCall(call)).join(", ") || "none"}`;
      if (terminal !== null) terminal.setState("BUDGET EXHAUSTED", [`turn ${config.code.max_turns}/${config.code.max_turns}`, sessionId]);
      else process.stderr.write(`${line}\n`);
      if (terminal !== null) terminal.transcript(line);
    }
    return result;
  };

  if (print) {
    const result = await runOne();
    const final = messages.filter((message) => message.role === "assistant").map((message) => message.content).filter((text) => text.length > 0).join("\n");
    if (final.length > 0) process.stdout.write(`${final}\n`);
    process.stderr.write(`[session] ${sessionId}\n`);
    return exitForLoop(result.stop, result.credential, result.gateRefused);
  }

  // Interactive loop.
  const terminalHandle = terminal as Terminal;
  const pump = keyPump as KeyPump;

  const submitCurrent = (): void => {
    if (inputResolver !== null) {
      const value = editBuffer;
      inputResolver(value);
      inputResolver = null;
      submitPrompt = null;
      editBuffer = "";
      editCursor = 0;
      terminalHandle.setInput("", 0);
    }
  };

  pump.start((key: Key) => {
    if (askResolver !== null) {
      if (key.type === "char" && key.value === "y") {
        const resolve = askResolver;
        askResolver = null;
        terminalHandle.unlock();
        resolve("once");
      } else if (key.type === "char" && key.value === "s") {
        const resolve = askResolver;
        askResolver = null;
        terminalHandle.unlock();
        resolve("session");
      } else if ((key.type === "char" && key.value === "n") || key.type === "escape") {
        const resolve = askResolver;
        askResolver = null;
        terminalHandle.unlock();
        resolve("deny");
      }
      return;
    }
    if (askUserResolver !== null) {
      const resolve = askUserResolver;
      if (key.type === "enter") {
        askUserResolver = null;
        const value = editBuffer;
        editBuffer = "";
        editCursor = 0;
        terminalHandle.unlock();
        terminalHandle.setInput("", 0);
        resolve(value);
      } else if (key.type === "backspace" && editCursor > 0) {
        editBuffer = editBuffer.slice(0, editCursor - 1) + editBuffer.slice(editCursor);
        editCursor -= 1;
        terminalHandle.lock(`answer (Enter to send): ${editBuffer}`);
      } else if (key.type === "char") {
        editBuffer = editBuffer.slice(0, editCursor) + key.value + editBuffer.slice(editCursor);
        editCursor += 1;
        terminalHandle.lock(`answer (Enter to send): ${editBuffer}`);
      }
      void resolve;
      return;
    }
    if (running) {
      if (key.type === "ctrl_c") {
        abort.abort();
        terminalHandle.transcript(terminalHandle.paint("1;31", "[aborted] Ctrl-C; keeping partial response"));
      }
      return;
    }
    if (key.type === "ctrl_c") {
      process.stdout.write(`\nResume: ratchet code --resume ${sessionId}\n`);
      terminalHandle.stop();
      pump.stop();
      process.exit(0);
    }
    if (key.type === "enter") {
      if (editBuffer.trim().length > 0) submitCurrent();
      return;
    }
    if (key.type === "backspace" && editCursor > 0) {
      editBuffer = editBuffer.slice(0, editCursor - 1) + editBuffer.slice(editCursor);
      editCursor -= 1;
    } else if (key.type === "delete" && editCursor < editBuffer.length) {
      editBuffer = editBuffer.slice(0, editCursor) + editBuffer.slice(editCursor + 1);
    } else if (key.type === "left" && editCursor > 0) {
      editCursor -= 1;
    } else if (key.type === "right" && editCursor < editBuffer.length) {
      editCursor += 1;
    } else if (key.type === "home" || key.type === "ctrl_a") {
      editCursor = 0;
    } else if (key.type === "end" || key.type === "ctrl_e") {
      editCursor = editBuffer.length;
    } else if (key.type === "ctrl_u") {
      editBuffer = editBuffer.slice(editCursor);
      editCursor = 0;
    } else if (key.type === "ctrl_w") {
      const before = editBuffer.slice(0, editCursor).replace(/\s*\S+\s*$/, "");
      editBuffer = before + editBuffer.slice(editCursor);
      editCursor = before.length;
    } else if (key.type === "char") {
      editBuffer = editBuffer.slice(0, editCursor) + key.value + editBuffer.slice(editCursor);
      editCursor += 1;
    }
    terminalHandle.setInput(editBuffer, editCursor);
  });

  let exitCode = 0;
  while (true) {
    if (prompt.length === 0) {
      const line = await new Promise<string | null>((resolve) => {
        inputResolver = resolve;
        submitPrompt = (value) => resolve(value);
        terminalHandle.setInput("", 0);
      });
      if (line === null) break;
      if (line.trim() === "/exit" || line.trim() === "/quit") break;
      prompt = line;
      appendMessage(root, sessionId, { role: "user", content: prompt });
      messages.push({ role: "user", content: prompt });
    }
    const result = await runOne();
    exitCode = exitForLoop(result.stop, result.credential, result.gateRefused);
    if (result.stop === "aborted") abort.signal.throwIfAborted?.();
    prompt = "";
    terminalHandle.setState(result.stop === "max_turns" ? "BUDGET EXHAUSTED" : result.gateRefused ? "GATE REFUSED" : "IDLE", [`model:${config.code.model || "fake"}`, `tokens ~${result.tokens}`, sessionId, `perm:${config.code.permissions.bash}`, "^C exit"]);
  }
  terminalHandle.stop();
  pump.stop();
  process.stdout.write(`Resume: ratchet code --resume ${sessionId}\n`);
  return exitCode;
}

function renderToolResult(call: ToolCall, outcome: ToolOutcome, terminal: Terminal | null, sessionId: string, print: boolean): void {
  if (outcome.display?.kind === "gate") {
    const width = terminal !== null ? Math.max(44, terminal.cols - 2) : 78;
    const box = refusalBox(outcome.display.refusal, width);
    if (terminal !== null) {
      terminal.setState("GATE REFUSED", [`gate refused`, `exit ${outcome.display.refusal.exit_code}`, sessionId]);
      for (const line of box) terminal.transcript(terminal.paint("1;31", line));
    } else if (print) {
      process.stderr.write(`${box.join("\n")}\n`);
    }
    return;
  }
  if (outcome.display?.kind === "note") {
    const line = `+ note (seen): "${outcome.display.statement}" -> session:${sessionId}`;
    if (terminal !== null) terminal.transcript(terminal.paint("35", line));
    else process.stderr.write(`${line}\n`);
    return;
  }
  const header = outcome.display?.kind === "tool" ? outcome.display.header : describeToolCall(call);
  if (terminal !== null) {
    terminal.transcript(terminal.paint("90", `  | ${header}`));
    const tail = outcome.display?.kind === "tool" ? outcome.display.tail : [];
    for (const line of tail) terminal.transcript(terminal.paint("90", `  | ${line}`));
    const total = outcome.content.split("\n").length;
    if (outcome.display?.kind === "tool" && call.name === "bash" && total > 40) {
      terminal.transcript(terminal.paint("90", `  ... (${total} lines omitted; see session:${sessionId})`));
    }
  } else if (print) {
    process.stderr.write(`[tool] ${header} -> ${outcome.content.split("\n")[0]}\n`);
  }
}
