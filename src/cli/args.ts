import type { GlobalOptions } from "./types";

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
  | { kind: "help" }
  | { kind: "version" }
  | {
      kind: "init";
      dir: string;
      ledgerDir: string;
      shards: string[];
      ownerHandle: string | null;
      preset: "minimal" | "standard";
      dryRun: boolean;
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
    };

export interface ParsedArgs {
  global: GlobalOptions;
  command: Command;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const global: GlobalOptions = {
    json: false,
    quiet: false,
    config: null,
    repo: null,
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
    if (arg === "--no-color" || arg === "--verbose") {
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
  if (first === undefined) return { global, command: { kind: "help" } };
  if (first === "--help" || first === "-h" || first === "help") {
    return { global, command: { kind: "help" } };
  }
  if (first === "--version" || first === "-V" || first === "version") {
    return { global, command: { kind: "version" } };
  }
  if (first === "init") {
    return { global, command: parseInit(rest.slice(1)) };
  }
  if (first === "gate") {
    return { global, command: parseGate(rest.slice(1)) };
  }

  throw new UsageError(`unknown command: ${first}`);
}

function parseInit(argv: string[]): Command {
  let dir = ".";
  let ledgerDir = "docs/ledger";
  let shards = ["core"];
  let ownerHandle: string | null = null;
  let preset: "minimal" | "standard" = "minimal";
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") return { kind: "help" };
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
    if (
      arg === "--with-workflows" ||
      arg === "--with-rulesets" ||
      arg === "--apply" ||
      arg === "--upgrade" ||
      arg === "--force"
    ) {
      throw new UsageError(`${arg} is not implemented in the bootstrap; see docs/prd-v0.1.md`);
    }
    throw new UsageError(`unknown option for init: ${arg}`);
  }

  for (const shard of shards) {
    if (!/^[a-z][a-z0-9-]*$/.test(shard)) {
      throw new UsageError(`invalid shard name: ${shard} (expected ^[a-z][a-z0-9-]*$)`);
    }
  }
  if (new Set(shards).size !== shards.length) {
    throw new UsageError("--shards contains duplicate names");
  }
  if (ledgerDir.startsWith("/") || ledgerDir.split("/").includes("..")) {
    throw new UsageError("--ledger-dir must be a repository-relative path without ..");
  }

  return { kind: "init", dir, ledgerDir, shards, ownerHandle, preset, dryRun };
}

function parseGate(argv: string[]): Command {
  const subcommand = argv[0];
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help" };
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
    if (arg === "--help" || arg === "-h") return { kind: "help" };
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
