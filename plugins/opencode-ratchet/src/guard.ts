import type { CliResult, Runner } from "./runner";

export type Intent =
  | { kind: "tag-create"; tag: string; ref: string | null; cwd: string | null; raw: string }
  | { kind: "release-create"; tag: string; target: string | null; cwd: string | null; raw: string }
  | { kind: "package-publish"; tool: string; cwd: string | null; raw: string }
  | { kind: "tag-push"; tag: string | null; all: boolean; explicit: boolean; cwd: string | null; raw: string }
  | { kind: "dynamic"; raw: string }
  | { kind: "cwd-change"; raw: string };

export interface GuardDeps {
  runner: Runner;
  cwd: string;
  timeoutMs: number;
}

export interface GuardDecision {
  ok: boolean;
  message: string;
}

const PUBLISH_WORDS =
  /\b(?:git\s+tag|git\s+push|gh\s+release|npm\s+publish|pnpm\s+publish|yarn\s+publish|yarn\s+npm\s+publish|bun\s+publish)\b/i;

/** Split a shell command into simple-command argument vectors. */
export function splitSegments(command: string): string[][] {
  const segments: string[][] = [];
  let argv: string[] = [];
  let token = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  let index = 0;

  const pushToken = (): void => {
    if (!hasToken) return;
    argv.push(token);
    token = "";
    hasToken = false;
  };
  const endSegment = (): void => {
    pushToken();
    if (argv.length > 0) segments.push(argv);
    argv = [];
  };

  while (index < command.length) {
    const char = command[index]!;

    if (quote === "'") {
      if (char === "'") quote = null;
      else {
        token += char;
        hasToken = true;
      }
      index += 1;
      continue;
    }

    if (quote === '"') {
      if (char === '"') {
        quote = null;
        index += 1;
      } else if (char === "\\" && index + 1 < command.length) {
        token += command[index + 1]!;
        hasToken = true;
        index += 2;
      } else {
        token += char;
        hasToken = true;
        index += 1;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      index += 1;
      continue;
    }
    if (char === "\\" && index + 1 < command.length) {
      token += command[index + 1]!;
      hasToken = true;
      index += 2;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      pushToken();
      index += 1;
      continue;
    }
    if (char === "\n" || char === ";" || char === "(" || char === ")") {
      endSegment();
      index += 1;
      continue;
    }
    if (char === "&") {
      endSegment();
      index += command[index + 1] === "&" ? 2 : 1;
      continue;
    }
    if (char === "|") {
      endSegment();
      index += command[index + 1] === "|" ? 2 : 1;
      continue;
    }
    token += char;
    hasToken = true;
    index += 1;
  }

  endSegment();
  return segments;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function skipPrefixes(argv: string[]): number {
  let index = 0;
  while (index < argv.length) {
    const token = argv[index]!;
    if (ASSIGNMENT.test(token)) {
      index += 1;
      continue;
    }
    if (token === "env") {
      index += 1;
      while (index < argv.length) {
        const next = argv[index]!;
        if (next === "-i" || next === "--ignore-environment" || ASSIGNMENT.test(next)) index += 1;
        else if (next === "-u" || next === "--unset") index += 2;
        else break;
      }
      continue;
    }
    if (token === "command") {
      const option = argv[index + 1];
      if (option === "-v" || option === "-V") return argv.length;
      index += 1;
      continue;
    }
    if (token === "exec" || token === "nohup") {
      index += 1;
      continue;
    }
    if (token === "sudo") {
      index += 1;
      while (index < argv.length && argv[index]!.startsWith("-")) {
        const option = argv[index]!;
        index += option === "-u" || option === "-g" || option === "-p" || option === "-C" ? 2 : 1;
      }
      continue;
    }
    if (token === "time") {
      index += 1;
      while (index < argv.length && argv[index]!.startsWith("-")) index += 1;
      continue;
    }
    break;
  }
  return index;
}

function baseName(token: string): string {
  const parts = token.split("/");
  return parts[parts.length - 1] ?? token;
}

function splitEq(token: string): { key: string; inline: string | null } {
  const at = token.indexOf("=");
  if (at < 0) return { key: token, inline: null };
  return { key: token.slice(0, at), inline: token.slice(at + 1) };
}

const TAG_LIST_OR_MUTATE = new Set([
  "-l",
  "--list",
  "-d",
  "--delete",
  "-v",
  "--verify",
  "--contains",
  "--no-contains",
  "--points-at",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
  "--column",
]);

const TAG_VALUE_OPTIONS = new Set([
  "-m",
  "--message",
  "-F",
  "--file",
  "-u",
  "--local-user",
  "--cleanup",
  "-n",
]);

function parseGitTag(argv: string[], cwd: string | null, raw: string): Intent[] {
  const positional: string[] = [];
  let index = 0;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (token.startsWith("--")) {
      const { key, inline } = splitEq(token);
      if (TAG_LIST_OR_MUTATE.has(key)) return [];
      if (TAG_VALUE_OPTIONS.has(key)) {
        index += inline === null ? 2 : 1;
        continue;
      }
      index += 1;
      continue;
    }
    if (token.startsWith("-") && token !== "-") {
      if (TAG_LIST_OR_MUTATE.has(token)) return [];
      if (/^-[a-zA-Z]+$/.test(token)) {
        if (token.includes("d") || token.includes("l") || token.includes("v")) return [];
        if (token.includes("m") || token.includes("F") || token.includes("u")) {
          index += 2;
          continue;
        }
      }
      index += 1;
      continue;
    }
    positional.push(token);
    index += 1;
  }

  const tag = positional[0];
  if (tag === undefined) return [];
  const ref = positional[1] ?? null;
  return [{ kind: "tag-create", tag, ref, cwd, raw }];
}

const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

function parseGitPush(argv: string[], cwd: string | null, raw: string): Intent[] {
  const positional: string[] = [];
  let all = false;
  let remove = false;
  let index = 0;
  let afterDoubleDash = false;

  while (index < argv.length) {
    const token = argv[index]!;
    if (!afterDoubleDash && token === "--") {
      afterDoubleDash = true;
      index += 1;
      continue;
    }
    if (!afterDoubleDash && token.startsWith("-")) {
      if (token === "--tags" || token === "--mirror") all = true;
      else if (token === "--delete" || token === "-d") remove = true;
      else if (PUSH_VALUE_OPTIONS.has(token)) {
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    positional.push(token);
    index += 1;
  }

  if (remove) return [];
  if (all) return [{ kind: "tag-push", tag: null, all: true, explicit: true, cwd, raw }];

  const refspecs = positional.slice(1);
  const intents: Intent[] = [];
  for (const refspec of refspecs) {
    const colon = refspec.indexOf(":");
    const source = colon < 0 ? refspec : refspec.slice(0, colon);
    const target = colon < 0 ? null : refspec.slice(colon + 1);
    if (source.length === 0) continue;
    if (target !== null && target.startsWith("refs/tags/")) {
      intents.push({ kind: "tag-push", tag: target.slice("refs/tags/".length), all: false, explicit: true, cwd, raw });
      continue;
    }
    if (source.startsWith("refs/tags/")) {
      intents.push({ kind: "tag-push", tag: source.slice("refs/tags/".length), all: false, explicit: true, cwd, raw });
      continue;
    }
    if (source.startsWith("+")) continue;
    intents.push({ kind: "tag-push", tag: source, all: false, explicit: false, cwd, raw });
  }
  return intents;
}

function parseGit(argv: string[], raw: string): Intent[] {
  let index = 1;
  let cwd: string | null = null;
  let repoOverride = false;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === "-C") {
      const value = argv[index + 1];
      if (value === undefined) return [];
      cwd = value;
      index += 2;
      continue;
    }
    if (token === "-c" || token === "--exec-path") {
      index += 2;
      continue;
    }
    if (token.startsWith("--git-dir=") || token.startsWith("--work-tree=")) {
      repoOverride = true;
      index += 1;
      continue;
    }
    if (token.startsWith("--namespace=")) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    break;
  }
  const subcommand = argv[index];
  if (subcommand === undefined) return [];
  const rest = argv.slice(index + 1);
  if (subcommand === "tag") {
    const intents = parseGitTag(rest, cwd, raw);
    return repoOverride && intents.length > 0 ? [{ kind: "cwd-change", raw }] : intents;
  }
  if (subcommand === "push") {
    const intents = parseGitPush(rest, cwd, raw);
    return repoOverride && intents.length > 0 ? [{ kind: "cwd-change", raw }] : intents;
  }
  return [];
}

const GH_VALUE_OPTIONS = new Set([
  "-R",
  "--repo",
  "--hostname",
  "--config",
  "-t",
  "--title",
  "-n",
  "--notes",
  "-F",
  "--notes-file",
  "--target",
  "--discussion-category",
  "--template",
  "--name",
  "--notes-start-tag",
]);

function parseGhRelease(argv: string[], cwd: string | null, raw: string): Intent[] {
  let index = 1;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === "-R" || token === "--repo" || token === "--hostname" || token === "--config") {
      index += 2;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    break;
  }
  if (argv[index] !== "release") return [];
  const action = argv[index + 1];
  if (action !== "create" && action !== "new") return [];

  const positional: string[] = [];
  let target: string | null = null;
  index += 2;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (token.startsWith("--")) {
      const { key, inline } = splitEq(token);
      if (key === "--target") {
        if (inline !== null) {
          target = inline;
          index += 1;
        } else {
          target = argv[index + 1] ?? null;
          index += 2;
        }
        continue;
      }
      if (GH_VALUE_OPTIONS.has(key)) {
        index += inline === null ? 2 : 1;
        continue;
      }
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      if (token === "-t" || token === "-n" || token === "-F" || token === "-R") {
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    positional.push(token);
    index += 1;
  }

  const tag = positional[0];
  if (tag === undefined) return [];
  return [{ kind: "release-create", tag, target, cwd, raw }];
}

const PACKAGE_TOOLS = new Set(["npm", "pnpm", "yarn", "bun"]);

function parsePackage(argv: string[], tool: string, raw: string): Intent[] {
  const index = argv.findIndex((token, position) => position > 0 && token === "publish");
  if (index < 0) return [];
  const before = argv.slice(1, index);
  if (before.some((token) => token === "run" || token === "run-script" || token === "exec" || token === "x")) return [];
  const rest = argv.slice(index + 1);
  if (rest.some((token) => token === "--dry-run" || token === "--help" || token === "-h")) return [];
  return [{ kind: "package-publish", tool, cwd: null, raw }];
}

function parseSegment(argv: string[], raw: string): Intent[] {
  const start = skipPrefixes(argv);
  if (start >= argv.length) return [];
  const command = baseName(argv[start]!);
  const rest = argv.slice(start);

  if (command === "bash" || command === "sh" || command === "zsh" || command === "dash" || command === "ksh") {
    for (let index = 1; index < rest.length; index += 1) {
      const token = rest[index]!;
      if (token === "-c" || token === "-lc" || token === "--command") {
        const value = rest[index + 1];
        if (value === undefined) return [];
        return classifyShell(value);
      }
      if (token.startsWith("-") && token.includes("c") && !token.startsWith("--")) {
        const value = rest[index + 1];
        if (value === undefined) return [];
        return classifyShell(value);
      }
    }
    return [];
  }
  if (command === "git") return parseGit(rest, raw);
  if (command === "gh") return parseGhRelease(rest, null, raw);
  if (PACKAGE_TOOLS.has(command)) return parsePackage(rest, command, raw);
  return [];
}

/** Classify a raw shell command into publish intents. Pure: never spawns. */
export function classifyShell(command: string): Intent[] {
  const dynamic = command.includes("$(") || command.includes("`") || command.includes("<(") || command.includes(">(");
  if (dynamic && PUBLISH_WORDS.test(command)) return [{ kind: "dynamic", raw: command }];
  if (PUBLISH_WORDS.test(command) && /\bGIT_DIR=|\bGIT_WORK_TREE=/.test(command)) {
    return [{ kind: "cwd-change", raw: command }];
  }

  const segments = splitSegments(command);
  const intents: Intent[] = [];
  let changesDirectory = false;
  for (const argv of segments) {
    if (argv.length === 0) continue;
    const start = skipPrefixes(argv);
    const name = start < argv.length ? baseName(argv[start]!) : "";
    if (name === "cd" || name === "pushd") changesDirectory = true;
    intents.push(...parseSegment(argv, command));
  }
  if (changesDirectory && intents.length > 0) return [{ kind: "cwd-change", raw: command }];
  return intents;
}

function renderGateFailure(envelope: Record<string, unknown>): string {
  const errors = Array.isArray(envelope.errors) ? envelope.errors : [];
  const lines: string[] = [];
  const summary = typeof envelope.summary === "string" ? envelope.summary : "gate verify failed";
  lines.push(summary);
  if (errors.length === 0) {
    lines.push("The gate did not return the four-part failure block; run it yourself to see the reason.");
    return lines.join("\n");
  }
  for (const raw of errors) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const code = typeof item.code === "string" ? item.code : "gate.unknown";
    const message = typeof item.message === "string" ? item.message : "gate verify failed";
    lines.push(`[ratchet:${code}] ${message}`);
    lines.push("");
    lines.push(`Why it is expensive: ${String(item.why ?? "unknown")}`);
    lines.push(`Where to fix: ${String(item.where ?? "unknown")}`);
    lines.push(`What to write: ${String(item.what ?? "unknown")}`);
    lines.push(`How to verify: ${String(item.how ?? "unknown")}`);
  }
  return lines.join("\n");
}

export function renderBlocked(blocked: string, gate: string | null, detail: string): string {
  const lines = [
    `Ratchet blocked \`${blocked}\` before it ran. Nothing was tagged, released, or published.`,
    "",
  ];
  if (gate !== null) {
    lines.push(`Gate command: ${gate}`);
    lines.push("");
  }
  lines.push(detail.trim());
  lines.push("");
  lines.push(
    "This is the instruction, not a warning: run the gate command above and fix what it reports. Retry the blocked command only after it exits 0.",
  );
  return lines.join("\n");
}

interface Resolved {
  sha: string | null;
  problem: string | null;
  spawnFailure: boolean;
}

async function resolveCommit(runner: Runner, cwd: string, ref: string): Promise<Resolved> {
  let result: CliResult;
  try {
    result = await runner.git(["rev-parse", "--verify", `${ref}^{commit}`], { cwd });
  } catch (caught) {
    return { sha: null, problem: `could not run git in ${cwd}: ${String(caught)}`, spawnFailure: true };
  }
  if (result.failure !== undefined) {
    return { sha: null, problem: `could not run git in ${cwd}: ${result.failure}`, spawnFailure: true };
  }
  if (result.code !== 0) {
    return {
      sha: null,
      problem: `\`git rev-parse --verify ${ref}^{commit}\` exited ${result.code}: ${result.stderr.trim()}`,
      spawnFailure: false,
    };
  }
  const first = result.stdout.trim().split("\n")[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(first)) {
    return { sha: null, problem: `git returned a non-SHA value for ${ref}: ${first}`, spawnFailure: false };
  }
  return { sha: first, problem: null, spawnFailure: false };
}

function instructionForMissingCli(binaryHint: string): string {
  return [
    `[ratchet:plugin.cli] could not run the Ratchet CLI (${binaryHint}).`,
    "",
    "Why it is expensive: without the CLI there is no exact-SHA evidence, and allowing the command would be an unverified release.",
    "Where to fix: install Ratchet (see the repository README) or point the plugin at the binary with the `binary` option in opencode.jsonc.",
    "What to write: export RATCHET_GITHUB_TOKEN (contents:read, actions:read) and set `binary` if `ratchet` is not on PATH.",
    "How to verify: ratchet gate verify --sha <40-hex> --json",
  ].join("\n");
}

async function verifyIntent(intent: Intent, deps: GuardDeps): Promise<GuardDecision> {

  if (intent.kind === "cwd-change") {
    return {
      ok: false,
      message: renderBlocked(
        intent.raw,
        null,
        [
          "[ratchet:guard.cwd] the publish command changes repositories or directories (`cd`, `pushd`, `--git-dir`, `--work-tree`, `GIT_DIR`), so the guard cannot prove which repository and commit it will publish.",
          "",
          "Why it is expensive: the gate would resolve one repository while the tag or publish lands in another; a green verdict for the wrong tree is worse than no verdict.",
          "Where to fix: run the publish as a standalone shell call with the project root as the working directory.",
          "What to write: ratchet gate verify --sha <40-hex> --tag <tag>, then run the publish command alone.",
          "How to verify: pwd && git rev-parse HEAD",
        ].join("\n"),
      ),
    };
  }

  if (intent.kind === "dynamic") {
    return {
      ok: false,
      message: renderBlocked(
        intent.raw,
        null,
        [
          "[ratchet:guard.dynamic] the command contains command substitution, so the publish target cannot be read from the text.",
          "",
          "Why it is expensive: a tag or release built from `$(...)` or backticks can target a SHA that never passed the gate; the guard cannot prove what will run.",
          "Where to fix: write the publish command literally.",
          "What to write: ratchet gate verify --sha <40-hex> --tag <tag>, then git tag <tag> <40-hex>.",
          "How to verify: ratchet gate verify --sha <40-hex> --tag <tag> --json",
        ].join("\n"),
      ),
    };
  }

  if (intent.kind === "tag-push" && intent.all) {
    return {
      ok: false,
      message: renderBlocked(
        intent.raw,
        null,
        [
          "[ratchet:guard.push-tags] a batch push (`git push --tags` or `git push --mirror`) cannot be verified tag by tag.",
          "",
          "Why it is expensive: the batch can publish tags created outside this session, whose SHAs never met the gate; tags are immutable on the remote.",
          "Where to fix: push tags one at a time, or push the branch and create tags explicitly.",
          "What to write: ratchet gate verify --sha <40-hex> --tag <tag>, then git push origin <tag>.",
          "How to verify: git ls-remote --tags origin",
        ].join("\n"),
      ),
    };
  }

  const cwd = intent.cwd ?? deps.cwd;
  let sha: string;
  let tag: string | null = null;
  let useTag = false;
  let resolvedProblem: string | null = null;

  if (intent.kind === "tag-create") {
    const resolved = await resolveCommit(deps.runner, cwd, intent.ref ?? "HEAD");
    if (resolved.sha === null) resolvedProblem = resolved.problem;
    sha = resolved.sha ?? "";
    tag = intent.tag;
    useTag = true;
  } else if (intent.kind === "release-create") {
    const existing = await resolveCommit(deps.runner, cwd, `refs/tags/${intent.tag}`);
    if (existing.sha !== null) {
      sha = existing.sha;
      useTag = false;
    } else if (intent.target !== null && /^[0-9a-f]{40}$/.test(intent.target)) {
      sha = intent.target;
      useTag = true;
    } else {
      resolvedProblem =
        `the tag \`${intent.tag}\` does not exist locally and no full 40-character --target was given, so the release target is ambiguous.`;
      sha = "";
    }
    tag = intent.tag;
  } else if (intent.kind === "package-publish") {
    const resolved = await resolveCommit(deps.runner, cwd, "HEAD");
    if (resolved.sha === null) resolvedProblem = resolved.problem;
    sha = resolved.sha ?? "";
  } else {
    // tag-push: a bare ref may be a branch; only gate refs that resolve to tags.
    const reference = intent.tag ?? "";
    const resolved = await resolveCommit(deps.runner, cwd, `refs/tags/${reference}`);
    if (resolved.sha === null) {
      if (intent.explicit || resolved.spawnFailure) resolvedProblem = resolved.problem;
      else return { ok: true, message: "" };
    }
    sha = resolved.sha ?? "";
    tag = reference;
    useTag = false;
  }

  if (resolvedProblem !== null) {
    return {
      ok: false,
      message: renderBlocked(
        intent.raw,
        null,
        [
          `[ratchet:guard.unresolved] ${resolvedProblem}`,
          "",
          "Why it is expensive: an unresolved target means the guard cannot name the exact commit that would become permanent.",
          "Where to fix: pass a full 40-character SHA, or create and verify the tag first.",
          "What to write: ratchet gate verify --sha <40-hex> --tag <tag>, then git tag <tag> <40-hex>.",
          "How to verify: git rev-parse --verify HEAD^{commit}",
        ].join("\n"),
      ),
    };
  }

  const args = ["gate", "verify", "--sha", sha];
  if (tag !== null && useTag) args.push("--tag", tag);
  args.push("--json");
  const gate = `ratchet ${args.slice(0, -1).join(" ")}`;

  let result: CliResult;
  try {
    result = await deps.runner.cli(args, { cwd, timeoutMs: deps.timeoutMs });
  } catch (caught) {
    return { ok: false, message: renderBlocked(intent.raw, gate, instructionForMissingCli(String(caught))) };
  }
  if (result.failure !== undefined) {
    return { ok: false, message: renderBlocked(intent.raw, gate, instructionForMissingCli(result.failure)) };
  }

  let envelope: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) envelope = parsed as Record<string, unknown>;
  } catch {
    envelope = null;
  }

  if (result.code === 0 && envelope !== null && envelope.ok === true) {
    return { ok: true, message: "" };
  }

  if (envelope === null) {
    return {
      ok: false,
      message: renderBlocked(
        intent.raw,
        gate,
        [
          `[ratchet:guard.unreadable] \`${gate}\` exited ${result.code} without a readable JSON envelope.`,
          "",
          `stdout: ${result.stdout.trim().slice(0, 400) || "(empty)"}`,
          `stderr: ${result.stderr.trim().slice(0, 400) || "(empty)"}`,
          "",
          "Why it is expensive: a gate that cannot report a verdict is not a green gate.",
          "Where to fix: run the gate command by hand in this repository.",
          "What to write: fix the reported CLI error (config, token, or network) and rerun.",
          "How to verify: ratchet gate verify --sha <40-hex> --json",
        ].join("\n"),
      ),
    };
  }

  return { ok: false, message: renderBlocked(intent.raw, gate, renderGateFailure(envelope)) };
}

export async function guardShellCommand(command: string, deps: GuardDeps): Promise<GuardDecision> {
  let intents: Intent[];
  try {
    intents = classifyShell(command);
  } catch (caught) {
    return {
      ok: false,
      message: renderBlocked(
        command,
        null,
        [
          `[ratchet:guard.classifier] the command classifier crashed: ${String(caught)}`,
          "",
          "Why it is expensive: a classifier that cannot read the command cannot prove it is safe to run.",
          "Where to fix: this is a plugin bug; report it with the command string (redact tokens).",
          "What to write: run the publish step by hand after `ratchet gate verify`.",
          "How to verify: ratchet gate verify --sha <40-hex> --tag <tag>",
        ].join("\n"),
      ),
    };
  }

  for (const intent of intents) {
    let decision: GuardDecision;
    try {
      decision = await verifyIntent(intent, deps);
    } catch (caught) {
      return {
        ok: false,
        message: renderBlocked(
          command,
          null,
          [
            `[ratchet:guard.internal] the guard crashed while checking a publish command: ${String(caught)}`,
            "",
            "Why it is expensive: a guard that fails open is worse than no guard, because it looks enforced.",
            "Where to fix: this is a plugin bug; report it with the command string (redact tokens).",
            "What to write: run the publish step by hand after `ratchet gate verify`.",
            "How to verify: ratchet gate verify --sha <40-hex> --tag <tag>",
          ].join("\n"),
        ),
      };
    }
    if (!decision.ok) return decision;
  }
  return { ok: true, message: "" };
}
