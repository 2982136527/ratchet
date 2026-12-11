import type { GlobalOptions } from "./types";
import type { HelpTopic } from "./help";
import type { StudioLang } from "../studio/snapshot";

export class UsageError extends Error {
  constructor(
    message: string,
    readonly code = "usage",
  ) {
    super(message);
  }
}

export type GateEvent = "push" | "pull_request" | "merge_group";

export type Command =
  | { kind: "help"; topic: HelpTopic | null }
  | { kind: "version" }
  | {
      kind: "init";
      dir: string;
      ledgerDir: string | null;
      shards: string[] | null;
      ownerHandle: string | null;
      preset: "minimal" | "standard";
      github: boolean;
      crew: boolean;
      force: boolean;
      dryRun: boolean;
    }
  | {
      kind: "doctor";
      offline: boolean;
      strict: boolean;
    }
  | {
      kind: "gate-verify";
      sha: string;
      workflows: string[];
      event: GateEvent;
      pr: number | null;
      branch: string | null;
      tag: string | null;
      requireAncestor: boolean | null;
    }
  | {
      kind: "ledger-lint";
      path: string | null;
      strict: boolean;
      online: boolean;
      budget: boolean;
    }
  | {
      kind: "ledger-add";
      from: string | null;
      statement: string | null;
      why: string | null;
      entryKind: "seen" | "open_since" | null;
      classKey: string | null;
      severity: "S1" | "S2" | "S3" | null;
      evidence: string[];
      observedAt: string | null;
      dates: string[];
      since: string | null;
      shard: string | null;
      owner: string | null;
      id: string | null;
      by: string | null;
      authorAgent: string | null;
      allowDirty: boolean;
      dryRun: boolean;
    }
  | {
      kind: "ledger-promote";
      id: string;
      reviewedBy: string | null;
      by: string | null;
      scope: string[];
      ruleId: string | null;
      mechanizable: boolean | null;
      waiverDays: number | null;
      waiverReason: string | null;
      reasonCode: string | null;
      manualQuestion: string | null;
      manualWhere: string | null;
      pr: string | null;
      online: boolean;
      allowDirty: boolean;
      dryRun: boolean;
    }
  | {
      kind: "ledger-retire";
      id: string;
      reason: string | null;
      by: string | null;
      reviewedBy: string | null;
      replacedBy: string | null;
      pr: string | null;
      note: string | null;
      date: string | null;
      allowDirty: boolean;
      dryRun: boolean;
    }
  | {
      kind: "ledger-verify";
      path: string | null;
      strict: boolean;
    }
  | {
      kind: "ledger-list";
      shard: string | null;
      states: string | null;
      entryKind: "seen" | "open_since" | null;
      owner: string | null;
      classKey: string | null;
      sha: string | null;
      ref: string | null;
      since: string | null;
      until: string | null;
      sort: "severity" | "age" | "last-evidence";
      limit: number | null;
      short: boolean;
    }
  | {
      kind: "tick-run";
      since: string | null;
      until: string | null;
      sources: Array<"commits" | "prs" | "issues" | "releases" | "checks">;
      dryRun: boolean;
      strict: boolean;
      reportDir: string;
      maxApiCalls: number | null;
      allowDirty: boolean;
      issues: boolean;
    }
  | {
      kind: "audit";
      period: string | null;
      since: string | null;
      until: string | null;
      offline: boolean;
      strict: boolean;
      out: string | null;
      releaseLimit: number | null;
    }
  | {
      kind: "studio-build";
      out: string;
      lang: StudioLang;
    }
  | {
      kind: "studio-serve";
      port: number;
      lang: StudioLang;
    }
  | {
      kind: "code";
      prompt: string[];
      print: boolean;
      brief: boolean;
      resume: string | null;
      last: boolean;
      noColor: boolean;
    }
  | {
      kind: "review-sign";
      pr: number;
      head: string;
      by: string;
      ran: string;
      broke: string | null;
      notTried: string | null;
    }
  | {
      kind: "merge";
      pr: number;
      dryRun: boolean;
    }
  | {
      kind: "crew-plan";
      id: string;
      title: string;
      issue: number | null;
      done: string[];
      scope: string[];
      outOfScope: string[];
      dependsOn: string[];
      force: boolean;
      dryRun: boolean;
    }
  | {
      kind: "crew-claim";
      id: string;
      owner: string;
      base: string | null;
      worktree: string | null;
      ttlMinutes: number;
    }
  | {
      kind: "crew-verify";
      id: string;
      worktree: string | null;
      noRun: boolean;
      timeoutMs: number;
    }
  | {
      kind: "crew-release";
      id: string;
      owner: string;
      force: boolean;
    }
  | {
      kind: "crew-status";
    };

export interface ParsedArgs {
  global: GlobalOptions;
  command: Command;
}

const HELP_COMMAND_TOPICS: Record<string, HelpTopic> = {
  init: "init",
  doctor: "doctor",
  gate: "gate verify",
  ledger: "ledger",
  tick: "tick run",
  audit: "audit",
  studio: "studio",
  code: "code",
  review: "review sign",
  merge: "merge",
  crew: "crew",
};

export function parseArgs(argv: string[]): ParsedArgs {
  const global: GlobalOptions = {
    json: false,
    quiet: false,
    config: null,
    repo: null,
    noColor: false,
  };
  const rest: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--json") {
      global.json = true;
      continue;
    }
    if (arg === "--quiet") {
      global.quiet = true;
      continue;
    }
    if (arg === "--no-color") {
      global.noColor = true;
      continue;
    }
    if (arg === "--verbose") {
      continue;
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      const option = readValue(argv, index, arg, "--config");
      global.config = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--repo" || arg.startsWith("--repo=")) {
      const option = readValue(argv, index, arg, "--repo");
      global.repo = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    rest.push(arg);
  }

  if (global.json && global.quiet) {
    throw new UsageError("--json and --quiet are mutually exclusive");
  }

  const first = rest[0];
  if (first === undefined) return { global, command: { kind: "help", topic: null } };
  if (first === "--help" || first === "-h") {
    return { global, command: { kind: "help", topic: null } };
  }
  if (first === "help") {
    return { global, command: { kind: "help", topic: HELP_COMMAND_TOPICS[rest[1] ?? ""] ?? null } };
  }
  if (first === "--version" || first === "-V" || first === "version") {
    return { global, command: { kind: "version" } };
  }
  if (first === "init") {
    return { global, command: parseInit(rest.slice(1)) };
  }
  if (first === "doctor") {
    return { global, command: parseDoctor(rest.slice(1)) };
  }
  if (first === "gate") {
    return { global, command: parseGate(rest.slice(1)) };
  }
  if (first === "ledger") {
    return { global, command: parseLedger(rest.slice(1)) };
  }
  if (first === "tick") {
    return { global, command: parseTick(rest.slice(1)) };
  }
  if (first === "audit") {
    return { global, command: parseAudit(rest.slice(1)) };
  }
  if (first === "studio") {
    return { global, command: parseStudio(rest.slice(1)) };
  }
  if (first === "code") {
    return { global, command: parseCode(rest.slice(1)) };
  }
  if (first === "review") {
    return { global, command: parseReview(rest.slice(1)) };
  }
  if (first === "merge") {
    return { global, command: parseMerge(rest.slice(1)) };
  }
  if (first === "crew") {
    return { global, command: parseCrew(rest.slice(1)) };
  }

  throw new UsageError(`unknown command: ${first}`);
}

function parseCrew(argv: string[]): Command {
  const sub = argv[0];
  if (sub === undefined || sub === "--help" || sub === "-h") return { kind: "help", topic: "crew" };
  if (sub === "status") {
    if (argv.length > 1) throw new UsageError("crew status takes no arguments");
    return { kind: "crew-status" };
  }
  if (sub === "plan") {
    const id = argv[1];
    if (id === undefined || id.startsWith("-")) throw new UsageError("crew plan requires a task id");
    let title: string | null = null;
    let issue: number | null = null;
    let force = false;
    let dryRun = false;
    const done: string[] = [];
    const scope: string[] = [];
    const outOfScope: string[] = [];
    const dependsOn: string[] = [];
    for (let index = 2; index < argv.length; index += 1) {
      const arg = argv[index] as string;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "crew" };
      if (arg === "--force") { force = true; continue; }
      if (arg === "--dry-run") { dryRun = true; continue; }
      const option = readValue(argv, index, arg, arg.split("=")[0] ?? arg);
      if (option.consumedNext) index += 1;
      switch (arg.split("=")[0]) {
        case "--title": title = option.value; break;
        case "--issue": issue = positive(option.value, "--issue"); break;
        case "--done": done.push(option.value); break;
        case "--scope": scope.push(option.value); break;
        case "--out-of-scope": outOfScope.push(option.value); break;
        case "--depends-on": dependsOn.push(option.value); break;
        default: throw new UsageError(`unknown option for crew plan: ${arg}`);
      }
    }
    if (title === null) throw new UsageError("crew plan requires --title");
    return { kind: "crew-plan", id, title, issue, done, scope, outOfScope, dependsOn, force, dryRun };
  }
  if (sub === "claim") {
    const id = argv[1];
    if (id === undefined || id.startsWith("-")) throw new UsageError("crew claim requires a task id");
    let owner: string | null = null;
    let base: string | null = null;
    let worktree: string | null = null;
    let ttlMinutes = 120;
    for (let index = 2; index < argv.length; index += 1) {
      const arg = argv[index] as string;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "crew" };
      const option = readValue(argv, index, arg, arg.split("=")[0] ?? arg);
      if (option.consumedNext) index += 1;
      switch (arg.split("=")[0]) {
        case "--owner": owner = option.value; break;
        case "--base": base = option.value; break;
        case "--worktree": worktree = option.value; break;
        case "--ttl": ttlMinutes = positive(option.value, "--ttl"); break;
        default: throw new UsageError(`unknown option for crew claim: ${arg}`);
      }
    }
    if (owner === null) throw new UsageError("crew claim requires --owner <thread-code>");
    return { kind: "crew-claim", id, owner, base, worktree, ttlMinutes };
  }
  if (sub === "verify") {
    const id = argv[1];
    if (id === undefined || id.startsWith("-")) throw new UsageError("crew verify requires a task id");
    let worktree: string | null = null;
    let noRun = false;
    let timeoutSeconds = 600;
    for (let index = 2; index < argv.length; index += 1) {
      const arg = argv[index] as string;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "crew" };
      if (arg === "--no-run") { noRun = true; continue; }
      const option = readValue(argv, index, arg, arg.split("=")[0] ?? arg);
      if (option.consumedNext) index += 1;
      switch (arg.split("=")[0]) {
        case "--worktree": worktree = option.value; break;
        case "--timeout": timeoutSeconds = positive(option.value, "--timeout"); break;
        default: throw new UsageError(`unknown option for crew verify: ${arg}`);
      }
    }
    return { kind: "crew-verify", id, worktree, noRun, timeoutMs: timeoutSeconds * 1000 };
  }
  if (sub === "release") {
    const id = argv[1];
    if (id === undefined || id.startsWith("-")) throw new UsageError("crew release requires a task id");
    let owner: string | null = null;
    let force = false;
    for (let index = 2; index < argv.length; index += 1) {
      const arg = argv[index] as string;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "crew" };
      if (arg === "--force") { force = true; continue; }
      const option = readValue(argv, index, arg, arg.split("=")[0] ?? arg);
      if (option.consumedNext) index += 1;
      switch (arg.split("=")[0]) {
        case "--owner": owner = option.value; break;
        default: throw new UsageError(`unknown option for crew release: ${arg}`);
      }
    }
    if (owner === null) throw new UsageError("crew release requires --owner <thread-code>");
    return { kind: "crew-release", id, owner, force };
  }
  throw new UsageError("crew requires a subcommand: plan, claim, verify, release, or status");
}

function parseReview(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help", topic: "review sign" };
  if (subcommand !== "sign") throw new UsageError("review requires a subcommand: sign");
  let pr: number | null = null;
  let head: string | null = null;
  let by: string | null = null;
  let ran: string | null = null;
  let broke: string | null = null;
  let notTried: string | null = null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "review sign" };
    for (const [name, set] of [
      ["--pr", (value: string) => { pr = positive(value, "--pr"); }],
      ["--head", (value: string) => { head = value; }],
      ["--by", (value: string) => { by = value; }],
      ["--ran", (value: string) => { ran = value; }],
      ["--broke", (value: string) => { broke = value; }],
      ["--not-tried", (value: string) => { notTried = value; }],
    ] as Array<[string, (value: string) => void]>) {
      if (arg === name || arg.startsWith(`${name}=`)) {
        const option = readValue(argv, index, arg, name);
        set(option.value);
        if (option.consumedNext) index += 1;
        break;
      }
    }
    if (arg.startsWith("-") && !arg.startsWith("--pr") && !arg.startsWith("--head") && !arg.startsWith("--by") && !arg.startsWith("--ran") && !arg.startsWith("--broke") && !arg.startsWith("--not-tried")) {
      throw new UsageError(`unknown option for review sign: ${arg}`);
    }
  }
  if (pr === null || head === null || by === null || ran === null) {
    throw new UsageError("review sign requires --pr <n>, --head <40-hex>, --by <thread>, and --ran \"<commands>\"");
  }
  return { kind: "review-sign", pr, head, by, ran, broke, notTried };
}

function parseMerge(argv: string[]): Command {
  let pr: number | null = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "merge" };
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg.startsWith("--pr=")) {
      pr = positive(arg.slice(5), "--pr");
      continue;
    }
    if (/^[0-9]+$/.test(arg)) {
      if (pr !== null) throw new UsageError("merge accepts exactly one PR number");
      pr = positive(arg, "PR number");
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`unknown option for merge: ${arg}`);
    throw new UsageError(`merge expects a PR number, got ${arg}`);
  }
  if (pr === null) throw new UsageError("merge requires a PR number: ratchet merge <n>");
  return { kind: "merge", pr, dryRun };
}

function positive(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new UsageError(`${name} must be a positive integer`);
  return parsed;
}

function parseCode(argv: string[]): Command {
  let print = false;
  let brief = false;
  let resume: string | null = null;
  let last = false;
  let noColor = false;
  const prompt: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "code" };
    if (arg === "--print") {
      print = true;
      continue;
    }
    if (arg === "--brief") {
      brief = true;
      continue;
    }
    if (arg === "--last") {
      last = true;
      continue;
    }
    if (arg === "--no-color") {
      noColor = true;
      continue;
    }
    if (arg === "--resume" || arg.startsWith("--resume=")) {
      if (resume !== null) throw new UsageError("--resume may be passed once");
      const option = readValue(argv, index, arg, "--resume");
      resume = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`unknown option for code: ${arg}`);
    prompt.push(arg);
  }
  if (last && resume !== null) throw new UsageError("--last and --resume are mutually exclusive");
  if (brief && (print || resume !== null || last || prompt.length > 0)) throw new UsageError("--brief takes no prompt and cannot be combined with --print/--resume/--last");
  return { kind: "code", prompt, print, brief, resume, last, noColor };
}

function parseStudio(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h" || subcommand === undefined) {
    return { kind: "help", topic: "studio" };
  }
  let lang: StudioLang = "en";
  const readLang = (option: { value: string }): StudioLang => {
    if (option.value !== "en" && option.value !== "zh") {
      throw new UsageError("--lang must be en or zh", "studio.bad_lang");
    }
    return option.value;
  };

  if (subcommand === "build") {
    let out = "docs/studio";
    for (let index = 1; index < argv.length; index += 1) {
      const arg = argv[index];
      if (arg === undefined) break;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "studio" };
      if (arg === "--out" || arg.startsWith("--out=")) {
        const option = readValue(argv, index, arg, "--out");
        out = option.value;
        if (option.consumedNext) index += 1;
        continue;
      }
      if (arg === "--lang" || arg.startsWith("--lang=")) {
        const option = readValue(argv, index, arg, "--lang");
        lang = readLang(option);
        if (option.consumedNext) index += 1;
        continue;
      }
      throw new UsageError(`unknown option for studio build: ${arg}`);
    }
    if (out.startsWith("/") || out.split("/").includes("..")) {
      throw new UsageError("--out must be a repository-relative path without ..", "studio.bad_out");
    }
    return { kind: "studio-build", out, lang };
  }

  if (subcommand === "serve") {
    let port = 4173;
    for (let index = 1; index < argv.length; index += 1) {
      const arg = argv[index];
      if (arg === undefined) break;
      if (arg === "--help" || arg === "-h") return { kind: "help", topic: "studio" };
      if (arg === "--port" || arg.startsWith("--port=")) {
        const option = readValue(argv, index, arg, "--port");
        const value = Number(option.value);
        if (!Number.isInteger(value) || value < 0 || value > 65535) {
          throw new UsageError("--port must be an integer between 0 and 65535", "studio.bad_port");
        }
        port = value;
        if (option.consumedNext) index += 1;
        continue;
      }
      if (arg === "--lang" || arg.startsWith("--lang=")) {
        const option = readValue(argv, index, arg, "--lang");
        lang = readLang(option);
        if (option.consumedNext) index += 1;
        continue;
      }
      throw new UsageError(`unknown option for studio serve: ${arg}`);
    }
    return { kind: "studio-serve", port, lang };
  }

  throw new UsageError(`unknown studio subcommand: ${subcommand}`);
}

function parseInit(argv: string[]): Command {
  let dir = ".";
  let ledgerDir: string | null = null;
  let shards: string[] | null = null;
  let ownerHandle: string | null = null;
  let preset: "minimal" | "standard" = "minimal";
  let github = false;
  let crew = false;
  let force = false;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "init" };
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--dir" || arg.startsWith("--dir=")) {
      const option = readValue(argv, index, arg, "--dir");
      dir = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--ledger-dir" || arg.startsWith("--ledger-dir=")) {
      const option = readValue(argv, index, arg, "--ledger-dir");
      ledgerDir = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--shards" || arg.startsWith("--shards=")) {
      const option = readValue(argv, index, arg, "--shards");
      shards = option.value.split(",").map((item) => item.trim()).filter(Boolean);
      if (shards.length === 0) throw new UsageError("--shards requires at least one name");
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--owner-handle" || arg.startsWith("--owner-handle=")) {
      const option = readValue(argv, index, arg, "--owner-handle");
      ownerHandle = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--preset" || arg.startsWith("--preset=")) {
      const option = readValue(argv, index, arg, "--preset");
      if (option.value !== "minimal" && option.value !== "standard") {
        throw new UsageError("--preset must be minimal or standard");
      }
      preset = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--github") {
      github = true;
      continue;
    }
    if (arg === "--crew") {
      crew = true;
      github = true;
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (
      arg === "--with-workflows" ||
      arg === "--with-rulesets" ||
      arg === "--apply" ||
      arg === "--upgrade"
    ) {
      throw new UsageError(`${arg} is not implemented in the bootstrap; use --github for the workflows`);
    }
    throw new UsageError(`unknown option for init: ${arg}`);
  }

  if (shards !== null) {
    for (const shard of shards) {
      if (!/^[a-z][a-z0-9-]*$/.test(shard)) {
        throw new UsageError(`invalid shard name: ${shard} (expected ^[a-z][a-z0-9-]*$)`);
      }
    }
    if (new Set(shards).size !== shards.length) {
      throw new UsageError("--shards contains duplicate names");
    }
  }
  if (ledgerDir !== null && (ledgerDir.startsWith("/") || ledgerDir.split("/").includes(".."))) {
    throw new UsageError("--ledger-dir must be a repository-relative path without ..");
  }

  return { kind: "init", dir, ledgerDir, shards, ownerHandle, preset, github, crew, force, dryRun };
}

function parseDoctor(argv: string[]): Command {
  let offline = false;
  let strict = false;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "doctor" };
    if (arg === "--offline") {
      offline = true;
      continue;
    }
    if (arg === "--online") {
      offline = false;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    throw new UsageError(`unknown option for doctor: ${arg}`);
  }
  return { kind: "doctor", offline, strict };
}

function parseGate(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help", topic: "gate verify" };
  if (subcommand !== "verify") {
    throw new UsageError(
      subcommand === undefined
        ? "gate requires a subcommand: verify"
        : `unknown gate subcommand: ${subcommand}`,
    );
  }

  let sha: string | undefined;
  const workflows: string[] = [];
  let event: GateEvent = "push";
  let pr: number | null = null;
  let branch: string | null = null;
  let tag: string | null = null;
  let requireAncestor: boolean | null = null;

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "gate verify" };
    if (arg === "--require-ancestor") {
      requireAncestor = true;
      continue;
    }
    if (arg === "--no-require-ancestor") {
      requireAncestor = false;
      continue;
    }
    if (arg === "--sha" || arg.startsWith("--sha=")) {
      const option = readValue(argv, index, arg, "--sha");
      sha = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--workflow" || arg.startsWith("--workflow=")) {
      const option = readValue(argv, index, arg, "--workflow");
      workflows.push(option.value);
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--event" || arg.startsWith("--event=")) {
      const option = readValue(argv, index, arg, "--event");
      if (option.value !== "push" && option.value !== "pull_request" && option.value !== "merge_group") {
        throw new UsageError(`--event must be push, pull_request, or merge_group (got ${option.value})`);
      }
      event = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--pr" || arg.startsWith("--pr=")) {
      const option = readValue(argv, index, arg, "--pr");
      const parsed = Number(option.value);
      if (!Number.isInteger(parsed) || parsed < 1) throw new UsageError("--pr must be a positive integer");
      pr = parsed;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--branch" || arg.startsWith("--branch=")) {
      const option = readValue(argv, index, arg, "--branch");
      branch = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--tag" || arg.startsWith("--tag=")) {
      const option = readValue(argv, index, arg, "--tag");
      tag = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for gate verify: ${arg}`);
  }

  if (sha === undefined) {
    throw new UsageError("gate verify requires --sha <full 40-character commit SHA>", "gate.bad_sha");
  }

  return { kind: "gate-verify", sha, workflows, event, pr, branch, tag, requireAncestor };
}

function parseLedger(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help", topic: "ledger" };
  if (subcommand === undefined) {
    throw new UsageError("ledger requires a subcommand: lint, add, promote, retire, verify, or list");
  }
  const rest = argv.slice(1);
  if (subcommand === "lint") return parseLedgerLint(rest);
  if (subcommand === "add") return parseLedgerAdd(rest);
  if (subcommand === "promote") return parseLedgerPromote(rest);
  if (subcommand === "retire") return parseLedgerRetire(rest);
  if (subcommand === "verify") return parseLedgerVerify(rest);
  if (subcommand === "list") return parseLedgerList(rest);
  throw new UsageError(`unknown ledger subcommand: ${subcommand}`);
}

function parseLedgerLint(argv: string[]): Command {
  let path: string | null = null;
  let strict = false;
  let online = false;
  let budget = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--budget") {
      budget = true;
      continue;
    }
    if (arg === "--online") {
      online = true;
      continue;
    }
    if (arg === "--path" || arg.startsWith("--path=")) {
      const option = readValue(argv, index, arg, "--path");
      path = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for ledger lint: ${arg}`);
  }
  return { kind: "ledger-lint", path, strict, online, budget };
}

function parseLedgerAdd(argv: string[]): Command {
  let from: string | null = null;
  let statement: string | null = null;
  let why: string | null = null;
  let entryKind: "seen" | "open_since" | null = null;
  let classKey: string | null = null;
  let severity: "S1" | "S2" | "S3" | null = null;
  const evidence: string[] = [];
  let observedAt: string | null = null;
  const dates: string[] = [];
  let since: string | null = null;
  let shard: string | null = null;
  let owner: string | null = null;
  let id: string | null = null;
  let by: string | null = null;
  let authorAgent: string | null = null;
  let allowDirty = false;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--allow-dirty") {
      allowDirty = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--from" || arg.startsWith("--from=")) {
      const option = readValue(argv, index, arg, "--from");
      from = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--statement" || arg.startsWith("--statement=")) {
      const option = readValue(argv, index, arg, "--statement");
      statement = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--why" || arg.startsWith("--why=")) {
      const option = readValue(argv, index, arg, "--why");
      why = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--kind" || arg.startsWith("--kind=")) {
      const option = readValue(argv, index, arg, "--kind");
      if (option.value !== "seen" && option.value !== "open_since") {
        throw new UsageError("--kind must be seen or open_since");
      }
      entryKind = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--class-key" || arg.startsWith("--class-key=")) {
      const option = readValue(argv, index, arg, "--class-key");
      classKey = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--severity" || arg.startsWith("--severity=")) {
      const option = readValue(argv, index, arg, "--severity");
      if (option.value !== "S1" && option.value !== "S2" && option.value !== "S3") {
        throw new UsageError("--severity must be S1, S2, or S3");
      }
      severity = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--evidence" || arg.startsWith("--evidence=")) {
      const option = readValue(argv, index, arg, "--evidence");
      evidence.push(option.value);
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--observed-at" || arg.startsWith("--observed-at=")) {
      const option = readValue(argv, index, arg, "--observed-at");
      observedAt = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--date" || arg.startsWith("--date=")) {
      const option = readValue(argv, index, arg, "--date");
      dates.push(option.value);
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--since" || arg.startsWith("--since=")) {
      const option = readValue(argv, index, arg, "--since");
      since = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--shard" || arg.startsWith("--shard=")) {
      const option = readValue(argv, index, arg, "--shard");
      shard = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--owner" || arg.startsWith("--owner=")) {
      const option = readValue(argv, index, arg, "--owner");
      owner = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--id" || arg.startsWith("--id=")) {
      const option = readValue(argv, index, arg, "--id");
      id = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--by" || arg.startsWith("--by=")) {
      const option = readValue(argv, index, arg, "--by");
      by = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--author-agent" || arg.startsWith("--author-agent=")) {
      const option = readValue(argv, index, arg, "--author-agent");
      authorAgent = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for ledger add: ${arg}`);
  }

  if (from !== null && (statement !== null || why !== null || entryKind !== null || classKey !== null || evidence.length > 0 || observedAt !== null || dates.length > 0 || since !== null)) {
    throw new UsageError("--from cannot be combined with content flags; edit the YAML entry instead");
  }

  return {
    kind: "ledger-add",
    from,
    statement,
    why,
    entryKind,
    classKey,
    severity,
    evidence,
    observedAt,
    dates,
    since,
    shard,
    owner,
    id,
    by,
    authorAgent,
    allowDirty,
    dryRun,
  };
}

function parseLedgerPromote(argv: string[]): Command {
  let id: string | null = null;
  let reviewedBy: string | null = null;
  let by: string | null = null;
  const scope: string[] = [];
  let ruleId: string | null = null;
  let mechanizable: boolean | null = null;
  let waiverDays: number | null = null;
  let waiverReason: string | null = null;
  let reasonCode: string | null = null;
  let manualQuestion: string | null = null;
  let manualWhere: string | null = null;
  let pr: string | null = null;
  let online = false;
  let allowDirty = false;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--online") {
      online = true;
      continue;
    }
    if (arg === "--allow-dirty") {
      allowDirty = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--reviewed-by" || arg.startsWith("--reviewed-by=")) {
      const option = readValue(argv, index, arg, "--reviewed-by");
      reviewedBy = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--by" || arg.startsWith("--by=")) {
      const option = readValue(argv, index, arg, "--by");
      by = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--scope" || arg.startsWith("--scope=")) {
      const option = readValue(argv, index, arg, "--scope");
      scope.push(option.value);
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--rule-id" || arg.startsWith("--rule-id=")) {
      const option = readValue(argv, index, arg, "--rule-id");
      ruleId = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--mechanizable" || arg.startsWith("--mechanizable=")) {
      if (arg === "--mechanizable") {
        const next = argv[index + 1];
        if (next === "true" || next === "false") {
          mechanizable = next === "true";
          index += 1;
        } else {
          mechanizable = true;
        }
        continue;
      }
      const option = readValue(argv, index, arg, "--mechanizable");
      if (option.value !== "true" && option.value !== "false") {
        throw new UsageError("--mechanizable must be true or false");
      }
      mechanizable = option.value === "true";
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--waiver-days" || arg.startsWith("--waiver-days=")) {
      const option = readValue(argv, index, arg, "--waiver-days");
      const parsed = Number(option.value);
      if (!Number.isInteger(parsed)) throw new UsageError("--waiver-days must be an integer");
      waiverDays = parsed;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--waiver-reason" || arg.startsWith("--waiver-reason=")) {
      const option = readValue(argv, index, arg, "--waiver-reason");
      waiverReason = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--reason-code" || arg.startsWith("--reason-code=")) {
      const option = readValue(argv, index, arg, "--reason-code");
      reasonCode = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--manual-question" || arg.startsWith("--manual-question=")) {
      const option = readValue(argv, index, arg, "--manual-question");
      manualQuestion = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--manual-where" || arg.startsWith("--manual-where=")) {
      const option = readValue(argv, index, arg, "--manual-where");
      manualWhere = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--pr" || arg.startsWith("--pr=")) {
      const option = readValue(argv, index, arg, "--pr");
      pr = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (!arg.startsWith("-") && id === null) {
      id = arg;
      continue;
    }
    throw new UsageError(`unknown option for ledger promote: ${arg}`);
  }

  if (id === null) throw new UsageError("ledger promote requires an entry id");
  return {
    kind: "ledger-promote",
    id,
    reviewedBy,
    by,
    scope,
    ruleId,
    mechanizable,
    waiverDays,
    waiverReason,
    reasonCode,
    manualQuestion,
    manualWhere,
    pr,
    online,
    allowDirty,
    dryRun,
  };
}

function parseLedgerRetire(argv: string[]): Command {
  let id: string | null = null;
  let reason: string | null = null;
  let by: string | null = null;
  let reviewedBy: string | null = null;
  let replacedBy: string | null = null;
  let pr: string | null = null;
  let note: string | null = null;
  let date: string | null = null;
  let allowDirty = false;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--allow-dirty") {
      allowDirty = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--reason" || arg.startsWith("--reason=")) {
      const option = readValue(argv, index, arg, "--reason");
      reason = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--by" || arg.startsWith("--by=")) {
      const option = readValue(argv, index, arg, "--by");
      by = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--reviewed-by" || arg.startsWith("--reviewed-by=")) {
      const option = readValue(argv, index, arg, "--reviewed-by");
      reviewedBy = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--replaced-by" || arg.startsWith("--replaced-by=")) {
      const option = readValue(argv, index, arg, "--replaced-by");
      replacedBy = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--pr" || arg.startsWith("--pr=")) {
      const option = readValue(argv, index, arg, "--pr");
      pr = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--note" || arg.startsWith("--note=")) {
      const option = readValue(argv, index, arg, "--note");
      note = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--date" || arg.startsWith("--date=")) {
      const option = readValue(argv, index, arg, "--date");
      date = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (!arg.startsWith("-") && id === null) {
      id = arg;
      continue;
    }
    throw new UsageError(`unknown option for ledger retire: ${arg}`);
  }

  if (id === null) throw new UsageError("ledger retire requires an entry or rule id");
  return { kind: "ledger-retire", id, reason, by, reviewedBy, replacedBy, pr, note, date, allowDirty, dryRun };
}

function parseLedgerVerify(argv: string[]): Command {
  let path: string | null = null;
  let strict = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--path" || arg.startsWith("--path=")) {
      const option = readValue(argv, index, arg, "--path");
      path = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError("unknown option for ledger verify: " + arg);
  }
  return { kind: "ledger-verify", path, strict };
}

function parseLedgerList(argv: string[]): Command {
  let shard: string | null = null;
  let states: string | null = null;
  let entryKind: "seen" | "open_since" | null = null;
  let owner: string | null = null;
  let classKey: string | null = null;
  let sha: string | null = null;
  let ref: string | null = null;
  let since: string | null = null;
  let until: string | null = null;
  let sort: "severity" | "age" | "last-evidence" = "severity";
  let limit: number | null = null;
  let short = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "ledger" };
    if (arg === "--short") {
      short = true;
      continue;
    }
    if (arg === "--shard" || arg.startsWith("--shard=")) {
      const option = readValue(argv, index, arg, "--shard");
      shard = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--state" || arg.startsWith("--state=")) {
      const option = readValue(argv, index, arg, "--state");
      states = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--kind" || arg.startsWith("--kind=")) {
      const option = readValue(argv, index, arg, "--kind");
      if (option.value !== "seen" && option.value !== "open_since") {
        throw new UsageError("--kind must be seen or open_since");
      }
      entryKind = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--owner" || arg.startsWith("--owner=")) {
      const option = readValue(argv, index, arg, "--owner");
      owner = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--class-key" || arg.startsWith("--class-key=")) {
      const option = readValue(argv, index, arg, "--class-key");
      classKey = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--sha" || arg.startsWith("--sha=")) {
      const option = readValue(argv, index, arg, "--sha");
      sha = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--ref" || arg.startsWith("--ref=")) {
      const option = readValue(argv, index, arg, "--ref");
      ref = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--since" || arg.startsWith("--since=")) {
      const option = readValue(argv, index, arg, "--since");
      since = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--until" || arg.startsWith("--until=")) {
      const option = readValue(argv, index, arg, "--until");
      until = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--sort" || arg.startsWith("--sort=")) {
      const option = readValue(argv, index, arg, "--sort");
      if (option.value !== "severity" && option.value !== "age" && option.value !== "last-evidence") {
        throw new UsageError("--sort must be severity, age, or last-evidence");
      }
      sort = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--limit" || arg.startsWith("--limit=")) {
      const option = readValue(argv, index, arg, "--limit");
      const parsed = Number(option.value);
      if (!Number.isInteger(parsed) || parsed < 1) throw new UsageError("--limit must be a positive integer");
      limit = parsed;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for ledger list: ${arg}`);
  }

  return { kind: "ledger-list", shard, states, entryKind, owner, classKey, sha, ref, since, until, sort, limit, short };
}

function readValue(
  argv: string[],
  index: number,
  arg: string,
  name: string,
): { value: string; consumedNext: boolean } {
  if (arg.startsWith(`${name}=`)) {
    const value = arg.slice(name.length + 1);
    if (value.length === 0) throw new UsageError(`${name} requires a value`);
    return { value, consumedNext: false };
  }

  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new UsageError(`${name} requires a value`);
  }
  return { value: next, consumedNext: true };
}

function parseTick(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help", topic: "tick run" };
  if (subcommand !== "run") {
    throw new UsageError(subcommand === undefined ? "tick requires a subcommand: run" : `unknown tick subcommand: ${subcommand}`);
  }
  let since: string | null = null;
  let until: string | null = null;
  const sources: Array<"commits" | "prs" | "issues" | "releases" | "checks"> = [];
  let dryRun = false;
  let strict = false;
  let reportDir = "docs/ticks";
  let maxApiCalls: number | null = null;
  let allowDirty = false;
  let issues = false;

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "tick run" };
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--allow-dirty") {
      allowDirty = true;
      continue;
    }
    if (arg === "--issues") {
      issues = true;
      continue;
    }
    if (arg === "--since" || arg.startsWith("--since=")) {
      const option = readValue(argv, index, arg, "--since");
      since = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--until" || arg.startsWith("--until=")) {
      const option = readValue(argv, index, arg, "--until");
      until = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--report-dir" || arg.startsWith("--report-dir=")) {
      const option = readValue(argv, index, arg, "--report-dir");
      reportDir = option.value;
      if (reportDir.startsWith("/") || reportDir.split("/").includes("..")) {
        throw new UsageError("--report-dir must be a repository-relative path without ..");
      }
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--max-api-calls" || arg.startsWith("--max-api-calls=")) {
      const option = readValue(argv, index, arg, "--max-api-calls");
      const parsed = Number(option.value);
      if (!Number.isInteger(parsed) || parsed < 1) throw new UsageError("--max-api-calls must be a positive integer");
      maxApiCalls = parsed;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--source" || arg.startsWith("--source=")) {
      const option = readValue(argv, index, arg, "--source");
      const allowed = ["commits", "prs", "issues", "releases", "checks"] as const;
      if (!(allowed as readonly string[]).includes(option.value)) {
        throw new UsageError(`--source must be one of ${allowed.join(", ")} (got ${option.value})`);
      }
      sources.push(option.value as (typeof allowed)[number]);
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for tick run: ${arg}`);
  }
  return { kind: "tick-run", since, until, sources, dryRun, strict, reportDir, maxApiCalls, allowDirty, issues };
}

function parseAudit(argv: string[]): Command {
  let period: string | null = null;
  let since: string | null = null;
  let until: string | null = null;
  let offline = false;
  let strict = false;
  let out: string | null = null;
  let releaseLimit: number | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help", topic: "audit" };
    if (arg === "--offline") {
      offline = true;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--period" || arg.startsWith("--period=")) {
      const option = readValue(argv, index, arg, "--period");
      if (!/^\d{4}-Q[1-4]$/.test(option.value)) throw new UsageError("--period must look like 2026-Q4");
      period = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--since" || arg.startsWith("--since=")) {
      const option = readValue(argv, index, arg, "--since");
      since = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--until" || arg.startsWith("--until=")) {
      const option = readValue(argv, index, arg, "--until");
      until = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--out" || arg.startsWith("--out=")) {
      const option = readValue(argv, index, arg, "--out");
      out = option.value;
      if (option.consumedNext) index += 1;
      continue;
    }
    if (arg === "--releases" || arg.startsWith("--releases=")) {
      const option = readValue(argv, index, arg, "--releases");
      const parsed = Number(option.value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) throw new UsageError("--releases must be 1..50");
      releaseLimit = parsed;
      if (option.consumedNext) index += 1;
      continue;
    }
    throw new UsageError(`unknown option for audit: ${arg}`);
  }
  if (period !== null && (since !== null || until !== null)) {
    throw new UsageError("--period and --since/--until are mutually exclusive");
  }
  if ((since === null) !== (until === null)) {
    throw new UsageError("--since and --until must be given together");
  }
  return { kind: "audit", period, since, until, offline, strict, out, releaseLimit };
}
