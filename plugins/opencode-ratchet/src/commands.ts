import type { CommandDefinition, CommandInvocation, PromptInput, SessionApi } from "./types";
import type { CliResult, Runner } from "./runner";

export interface CommandDeps {
  runner: Runner;
  cwd: string;
  timeoutMs: number;
  binary: string;
}

interface Envelope {
  ok?: unknown;
  exit_code?: unknown;
  summary?: unknown;
  data?: unknown;
  errors?: unknown;
  next?: unknown;
}

interface Rendered {
  text: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function splitArgs(text: string): string[] {
  const matches = text.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return matches.map((token) => {
    if (token.length >= 2 && ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'")))) {
      return token.slice(1, -1);
    }
    return token;
  });
}

function stripCommandName(text: string, name: string): string {
  const trimmed = text.trim();
  if (trimmed === `/${name}`) return "";
  if (trimmed.startsWith(`/${name} `)) return trimmed.slice(name.length + 2);
  return trimmed;
}

function missingCli(binary: string, args: string[], detail: string): string {
  return [
    `[ratchet:plugin.cli] could not run \`${binary} ${args.join(" ")}\` (${detail}).`,
    "",
    `Why it is expensive: without the CLI there is no evidence, and a silent skip would look like a green result.`,
    `Where to fix: install Ratchet, or set the plugin's \`binary\` option in opencode.jsonc.`,
    `What to write: install the CLI or point \`binary\` at it, confirm the shell can run it, then rerun this command.`,
    `How to verify: ratchet ${args.join(" ")}`,
  ].join("\n");
}

function renderErrors(errors: unknown[]): string[] {
  const lines: string[] = [];
  for (const raw of errors) {
    const item = asRecord(raw);
    if (item === null) continue;
    const code = asString(item.code, "ratchet.unknown");
    const message = asString(item.message, "the command failed");
    lines.push(`[ratchet:${code}] ${message}`);
    lines.push("");
    lines.push(`Why it is expensive: ${asString(item.why, "unknown")}`);
    lines.push(`Where to fix: ${asString(item.where, "unknown")}`);
    lines.push(`What to write: ${asString(item.what, "unknown")}`);
    lines.push(`How to verify: ${asString(item.how, "unknown")}`);
    lines.push("");
  }
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function nextLines(envelope: Envelope): string[] {
  const next = asArray(envelope.next).filter((item): item is string => typeof item === "string");
  if (next.length === 0) return [];
  return ["", "Next:", ...next.map((item) => `  ${item}`)];
}

function renderGate(envelope: Envelope, exitCode: number): string {
  const data = asRecord(envelope.data) ?? {};
  const summary = asString(envelope.summary, "gate verify finished");
  const ok = envelope.ok === true && exitCode === 0;
  const lines: string[] = [`Ratchet gate verify — ${summary}`, ""];
  lines.push(`Repo: ${asString(data.repo, "unknown")}`);
  lines.push(`SHA: ${asString(data.sha, "unknown")}`);
  lines.push(`Verdict: ${asString(data.verdict, ok ? "green" : "unknown")}`);

  const workflows = asArray(data.workflows);
  if (workflows.length > 0) {
    lines.push("Workflows:");
    for (const raw of workflows) {
      const item = asRecord(raw);
      if (item === null) continue;
      const name = asString(item.name, "?");
      const run = asNumber(item.run_id);
      if (run !== null) {
        lines.push(
          `  ${name}  ${asString(item.status, "?")}/${asString(item.conclusion, "?")}  run ${run}` +
            ` attempt ${asNumber(item.run_attempt) ?? "?"}  ${asString(item.event, "?")}/${asString(item.head_branch, "-")}  ${asString(item.url, "")}`.trimEnd(),
        );
      } else {
        lines.push(`  ${name}  ${asString(item.detail, "no matching run")}`);
      }
    }
  }

  const ancestor = asRecord(data.ancestor);
  if (ancestor !== null && ancestor.checked === true) {
    const status = asString(ancestor.status, "unknown");
    const ahead = asNumber(ancestor.ahead_by);
    const behind = asNumber(ancestor.behind_by);
    lines.push(
      `Ancestor: ${status}${ahead !== null || behind !== null ? ` (ahead ${ahead ?? "?"}, behind ${behind ?? "?"})` : ""}`,
    );
  }

  const tag = asRecord(data.tag);
  if (tag !== null && tag.checked === true) {
    const state = tag.exists === true ? "EXISTS" : tag.release_exists === true ? "release EXISTS" : "absent";
    lines.push(`Tag: ${asString(tag.name, "?")} — ${state}`);
  }

  const errors = renderErrors(asArray(envelope.errors));
  if (errors.length > 0) {
    lines.push("");
    lines.push(...errors);
  }
  lines.push(...nextLines(envelope));
  return lines.join("\n");
}

function renderDoctor(envelope: Envelope, exitCode: number): string {
  const data = asRecord(envelope.data) ?? {};
  const summary = asString(envelope.summary, "doctor finished");
  const lines: string[] = [`Ratchet doctor — ${summary}`, ""];
  lines.push(`Repo: ${asString(data.repo, "no repository")}`);
  if (data.offline === true) lines.push("Mode: offline");
  lines.push("");
  for (const raw of asArray(data.checks)) {
    const check = asRecord(raw);
    if (check === null) continue;
    const status = asString(check.status, "?").padEnd(5);
    const id = asString(check.id, "?");
    const detail = asString(check.detail, "");
    lines.push(`  ${status} ${id}${detail ? `  ${detail}` : ""}`);
  }
  const errors = renderErrors(asArray(envelope.errors));
  if (errors.length > 0) {
    lines.push("");
    lines.push(...errors);
  }
  lines.push(...nextLines(envelope));
  if (exitCode === 0) lines.push("", "Doctor exited 0. Nothing is blocking.");
  return lines.join("\n");
}

function renderTick(envelope: Envelope, exitCode: number): string {
  const data = asRecord(envelope.data) ?? {};
  const summary = asString(envelope.summary, "tick finished");
  const lines: string[] = [`Ratchet tick — ${summary}`, ""];
  lines.push(`Repo: ${asString(data.repo, "unknown")}`);
  lines.push(`Tick: ${asString(data.tick_id, "unknown")}`);

  const stats = asRecord(data.stats);
  if (stats !== null) {
    lines.push(
      `Findings: ${asNumber(stats.findings) ?? 0} · new candidates ${asNumber(stats.new_candidates) ?? 0} · ` +
        `updated ${asNumber(stats.updated_entries) ?? 0} · promotions proposed ${asNumber(stats.promotions_proposed) ?? 0}`,
    );
  }

  const findings = asArray(data.findings);
  if (findings.length > 0) {
    lines.push("", "Candidates:");
    for (const raw of findings) {
      const finding = asRecord(raw);
      if (finding === null) continue;
      lines.push(`  ${asString(finding.severity, "?")} ${asString(finding.signal, "?")} ${asString(finding.class_key, "?")}`);
    }
  }

  const paths = asArray(data.paths).filter((item): item is string => typeof item === "string");
  if (paths.length > 0) {
    lines.push("", "Wrote:");
    for (const path of paths) lines.push(`  ${path}`);
  } else if (exitCode === 0) {
    lines.push("", "Wrote: nothing (dry run)");
  }

  const errors = renderErrors(asArray(envelope.errors));
  if (errors.length > 0) {
    lines.push("");
    lines.push(...errors);
  }
  lines.push(...nextLines(envelope));
  return lines.join("\n");
}

async function invoke(deps: CommandDeps, args: string[], cwd?: string): Promise<CliResult> {
  try {
    return await deps.runner.cli(args, { cwd: cwd ?? deps.cwd, timeoutMs: deps.timeoutMs });
  } catch (caught) {
    return { code: -1, stdout: "", stderr: "", failure: String(caught) };
  }
}

function parseEnvelope(result: CliResult): Envelope | null {
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    const record = asRecord(parsed);
    return record === null ? null : (record as Envelope);
  } catch {
    return null;
  }
}

async function resolveSha(deps: CommandDeps, value: string): Promise<{ sha: string | null; problem: string | null }> {
  if (/^[0-9a-f]{40}$/.test(value)) return { sha: value, problem: null };
  const result = await deps.runner.git(["rev-parse", "--verify", `${value}^{commit}`], { cwd: deps.cwd, timeoutMs: 30_000 });
  if (result.failure !== undefined) return { sha: null, problem: `could not run git: ${result.failure}` };
  if (result.code !== 0) return { sha: null, problem: `\`${value}\` is not a commit in this repository (${result.stderr.trim() || "git failed"})` };
  const sha = result.stdout.trim().split("\n")[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) return { sha: null, problem: `git returned a non-SHA value for \`${value}\`: ${sha}` };
  return { sha, problem: null };
}

function badArgument(message: string, usage: string): Rendered {
  return {
    text: [
      `[ratchet:plugin.arguments] ${message}`,
      "",
      "Why it is expensive: a mistyped flag would otherwise be silently ignored, and a partial command can look like a pass.",
      "Where to fix: the invocation.",
      `What to write: ${usage}`,
      "How to verify: ratchet --help",
    ].join("\n"),
  };
}

const GATE_USAGE = "/ratchet-gate [<sha|ref>] [--tag <tag>] [--workflow <name>] [--event push|pull_request|merge_group] [--pr <n>] [--no-require-ancestor]";
const DOCTOR_USAGE = "/ratchet-doctor [--offline] [--strict]";
const TICK_USAGE = "/ratchet-tick [--dry-run] [--since <iso>] [--until <iso>] [--source <name>] [--report-dir <path>] [--allow-dirty]";

type ParsedGate =
  | { kind: "ok"; args: string[] }
  | { kind: "error"; rendered: Rendered };

async function parseGateArgs(deps: CommandDeps, text: string): Promise<ParsedGate> {
  const words = splitArgs(stripCommandName(text, "ratchet-gate"));
  let positional: string | null = null;
  const flags: string[] = [];
  let tag: string | null = null;
  let index = 0;

  while (index < words.length) {
    const word = words[index]!;
    if (word === "--tag" || word === "--workflow" || word === "--event" || word === "--pr" || word === "--branch") {
      const value = words[index + 1];
      if (value === undefined) return { kind: "error", rendered: badArgument(`${word} needs a value`, GATE_USAGE) };
      if (word === "--tag") tag = value;
      else flags.push(word, value);
      index += 2;
      continue;
    }
    if (word.startsWith("--tag=")) {
      tag = word.slice("--tag=".length);
      index += 1;
      continue;
    }
    if (word.startsWith("--workflow=") || word.startsWith("--event=") || word.startsWith("--pr=") || word.startsWith("--branch=")) {
      const at = word.indexOf("=");
      flags.push(word.slice(0, at), word.slice(at + 1));
      index += 1;
      continue;
    }
    if (word === "--no-require-ancestor" || word === "--require-ancestor") {
      flags.push(word);
      index += 1;
      continue;
    }
    if (word === "--help" || word === "-h") {
      return { kind: "error", rendered: badArgument("use the command without --help to run it", GATE_USAGE) };
    }
    if (word.startsWith("-")) return { kind: "error", rendered: badArgument(`unknown option ${word}`, GATE_USAGE) };
    if (positional !== null) return { kind: "error", rendered: badArgument(`unexpected argument ${word}`, GATE_USAGE) };
    positional = word;
    index += 1;
  }

  const target = positional ?? "HEAD";
  const resolved = await resolveSha(deps, target);
  if (resolved.sha === null) {
    return {
      kind: "error",
      rendered: {
        text: [
          `[ratchet:plugin.git] ${resolved.problem ?? "could not resolve the commit"}`,
          "",
          "Why it is expensive: the gate only accepts a full 40-character SHA; a ref that resolves differently later is not evidence.",
          "Where to fix: the /ratchet-gate argument.",
          "What to write: git rev-parse HEAD",
          "How to verify: run `git rev-parse HEAD` and paste the 40-character SHA after /ratchet-gate.",
        ].join("\n"),
      },
    };
  }

  const args = ["gate", "verify", "--sha", resolved.sha, ...flags];
  if (tag !== null) args.push("--tag", tag);
  args.push("--json");
  return { kind: "ok", args };
}

async function runGateCommand(deps: CommandDeps, invocation: CommandInvocation): Promise<string> {
  const parsed = await parseGateArgs(deps, invocation.prompt.text);
  if (parsed.kind === "error") return parsed.rendered.text;

  const args = parsed.args;

  const result = await invoke(deps, args);
  if (result.failure !== undefined) return missingCli(deps.binary, args.slice(0, -1), result.failure);
  const envelope = parseEnvelope(result);
  if (envelope === null) {
    return [
      `[ratchet:plugin.json] \`ratchet ${args.join(" ")}\` exited ${result.code} without a readable JSON envelope.`,
      "",
      `stdout: ${result.stdout.trim().slice(0, 800) || "(empty)"}`,
      `stderr: ${result.stderr.trim().slice(0, 800) || "(empty)"}`,
      "",
      "Why it is expensive: an unreadable verdict is not a green verdict.",
      "Where to fix: run the command by hand in this repository.",
      "What to write: fix the CLI error and rerun.",
      `How to verify: ratchet ${args.slice(0, -1).join(" ")}`,
    ].join("\n");
  }
  return renderGate(envelope, result.code);
}

async function runDoctorCommand(deps: CommandDeps, invocation: CommandInvocation): Promise<string> {
  const words = splitArgs(stripCommandName(invocation.prompt.text, "ratchet-doctor"));
  const args: string[] = ["doctor", "--json"];
  for (const word of words) {
    if (word === "--offline" || word === "--strict") args.push(word);
    else return badArgument(`unknown option ${word}`, DOCTOR_USAGE).text;
  }
  const result = await invoke(deps, args);
  if (result.failure !== undefined) return missingCli(deps.binary, args.slice(0, -1), result.failure);
  const envelope = parseEnvelope(result);
  if (envelope === null) {
    return [
      `[ratchet:plugin.json] \`ratchet ${args.join(" ")}\` exited ${result.code} without a readable JSON envelope.`,
      "",
      `stdout: ${result.stdout.trim().slice(0, 800) || "(empty)"}`,
      `stderr: ${result.stderr.trim().slice(0, 800) || "(empty)"}`,
      "",
      "Why it is expensive: an unreadable doctor is not a clean bill of health.",
      "Where to fix: run the command by hand in this repository.",
      "What to write: fix the CLI error and rerun.",
      `How to verify: ratchet ${args.slice(0, -1).join(" ")}`,
    ].join("\n");
  }
  return renderDoctor(envelope, result.code);
}

async function runTickCommand(deps: CommandDeps, invocation: CommandInvocation): Promise<string> {
  const words = splitArgs(stripCommandName(invocation.prompt.text, "ratchet-tick"));
  const args: string[] = ["tick", "run", "--json"];
  let index = 0;
  while (index < words.length) {
    const word = words[index]!;
    if (word === "--dry-run" || word === "--allow-dirty") {
      args.push(word);
      index += 1;
      continue;
    }
    if (word === "--since" || word === "--until" || word === "--source" || word === "--max-api-calls" || word === "--report-dir") {
      const value = words[index + 1];
      if (value === undefined) return badArgument(`${word} needs a value`, TICK_USAGE).text;
      args.push(word, value);
      index += 2;
      continue;
    }
    if (word.startsWith("--since=") || word.startsWith("--until=") || word.startsWith("--source=") || word.startsWith("--max-api-calls=") || word.startsWith("--report-dir=")) {
      args.push(word);
      index += 1;
      continue;
    }
    return badArgument(`unknown option ${word}`, TICK_USAGE).text;
  }

  const result = await invoke(deps, args);
  if (result.failure !== undefined) return missingCli(deps.binary, args.slice(0, -1), result.failure);
  const envelope = parseEnvelope(result);
  if (envelope === null) {
    return [
      `[ratchet:plugin.json] \`ratchet ${args.join(" ")}\` exited ${result.code} without a readable JSON envelope.`,
      "",
      `stdout: ${result.stdout.trim().slice(0, 800) || "(empty)"}`,
      `stderr: ${result.stderr.trim().slice(0, 800) || "(empty)"}`,
      "",
      "Why it is expensive: an unreadable tick looks like a tick that found nothing.",
      "Where to fix: run the command by hand in this repository.",
      "What to write: fix the CLI error and rerun.",
      `How to verify: ratchet tick run --dry-run`,
    ].join("\n");
  }
  return renderTick(envelope, result.code);
}

function injection(command: string, body: string): string {
  return [
    `The user ran /${command}. Ratchet CLI output follows verbatim. Do not re-run the command; report this result, and when it failed, repeat the four-part instruction.`,
    "",
    body,
  ].join("\n");
}

export function createCommands(deps: CommandDeps, session: SessionApi): CommandDefinition[] {
  const deliver = async (name: string, invocation: CommandInvocation, run: () => Promise<string>): Promise<void> => {
    const body = await run();
    const prompt: PromptInput & { sessionID: string; delivery?: "steer" | "queue" } = {
      ...invocation.prompt,
      sessionID: invocation.sessionID,
      text: injection(name, body),
      delivery: invocation.delivery,
    };
    await session.prompt(prompt);
  };

  return [
    {
      name: "ratchet-gate",
      description: "Run ratchet gate verify on the current HEAD or a given ref/SHA",
      execute: (invocation) => deliver("ratchet-gate", invocation, () => runGateCommand(deps, invocation)),
    },
    {
      name: "ratchet-doctor",
      description: "Check git, token, workflows, template, ledger, and required checks",
      execute: (invocation) => deliver("ratchet-doctor", invocation, () => runDoctorCommand(deps, invocation)),
    },
    {
      name: "ratchet-tick",
      description: "Run one deterministic review tick and report what it wrote",
      execute: (invocation) => deliver("ratchet-tick", invocation, () => runTickCommand(deps, invocation)),
    },
  ];
}
