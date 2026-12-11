import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseYamlText, yamlScalar } from "../ledger/yaml";

export const TASK_ID = /^[a-z][a-z0-9-]{1,63}$/;
export const THREAD_CODE = /^[A-Z][A-Z0-9]*-[0-9]{1,6}$/;
export const CREW_DIR = "docs/crew";

export type TaskStatus = "planned" | "claimed" | "verified" | "merged" | "abandoned";

export interface CrewTask {
  schema_version: 1;
  id: string;
  title: string;
  issue: number | null;
  status: TaskStatus;
  done_when: string[];
  scope: string[];
  out_of_scope: string[];
  depends_on: string[];
  created_at: string;
}

export interface RunCommand {
  command: string;
  exit_code: number;
  duration_ms: number;
  stdout_tail: string;
  stderr_tail: string;
}

export interface CrewRun {
  schema_version: 1;
  task: string;
  head: string;
  worktree: string;
  branch: string;
  owner: string;
  verified: "claimed" | "replay" | "evidence-only" | "failed";
  verified_at: string;
  commands: RunCommand[];
}

export interface CrewLease {
  schema_version: 1;
  scope: string;
  owner: string;
  task: string;
  generation: number;
  acquired_at: string;
  expires_at: string;
}

export class CrewError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return yamlScalar(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  throw new CrewError("crew.serialize", `cannot serialize ${typeof value} as a YAML scalar`);
}

export function serializeYaml(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}[]`;
    return value
      .map((item) => {
        if (item !== null && typeof item === "object") {
          const body = serializeYaml(item, indent + 2);
          return `${pad}-\n${body}`;
        }
        return `${pad}- ${scalar(item)}`;
      })
      .join("\n");
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return `${pad}{}`;
    return entries
      .map(([key, item]) => {
        if (Array.isArray(item) && item.length === 0) return `${pad}${key}: []`;
        if (item !== null && typeof item === "object" && !Array.isArray(item) && Object.keys(item).length === 0) {
          return `${pad}${key}: {}`;
        }
        if (Array.isArray(item) || (item !== null && typeof item === "object")) {
          return `${pad}${key}:\n${serializeYaml(item, indent + 2)}`;
        }
        return `${pad}${key}: ${scalar(item)}`;
      })
      .join("\n");
  }
  return `${pad}${scalar(value)}`;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CrewError("crew.schema", `${path} must be a YAML mapping`);
  }
  return value as Record<string, unknown>;
}

function stringField(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new CrewError("crew.schema", `${name} must be a non-empty string`);
  return value.trim();
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim().length === 0)) {
    throw new CrewError("crew.schema", `${name} must be a non-empty list of strings`);
  }
  return value.map((item) => (item as string).trim());
}

export function taskPath(root: string, id: string): string {
  return join(root, CREW_DIR, "tasks", `${id}.yaml`);
}

export function runPath(worktree: string, id: string): string {
  return join(worktree, CREW_DIR, "runs", `${id}.yaml`);
}

export function parseTask(value: unknown, path: string): CrewTask {
  const item = record(value, path);
  if (item.schema_version !== 1) throw new CrewError("crew.schema", `${path}: schema_version must be 1`);
  const id = stringField(item.id, `${path}: id`);
  if (!TASK_ID.test(id)) throw new CrewError("crew.schema", `${path}: id must match ${TASK_ID}`);
  const title = stringField(item.title, `${path}: title`);
  const issue = item.issue === null || item.issue === undefined ? null : Number(item.issue);
  if (issue !== null && (!Number.isInteger(issue) || issue < 1)) throw new CrewError("crew.schema", `${path}: issue must be a positive integer or null`);
  const status = stringField(item.status, `${path}: status`) as TaskStatus;
  if (!["planned", "claimed", "verified", "merged", "abandoned"].includes(status)) throw new CrewError("crew.schema", `${path}: unknown status ${status}`);
  const done = stringList(item.done_when, `${path}: done_when`);
  const scope = stringList(item.scope, `${path}: scope`);
  for (const value of scope) validateScope(value, `${path}: scope`);
  const out = item.out_of_scope === undefined ? [] : stringList(item.out_of_scope, `${path}: out_of_scope`);
  const deps = item.depends_on === undefined ? [] : stringList(item.depends_on, `${path}: depends_on`);
  for (const dep of deps) if (!TASK_ID.test(dep)) throw new CrewError("crew.schema", `${path}: depends_on must be task ids`);
  return {
    schema_version: 1,
    id,
    title,
    issue,
    status,
    done_when: done,
    scope,
    out_of_scope: out,
    depends_on: deps,
    created_at: stringField(item.created_at, `${path}: created_at`),
  };
}

export function loadTask(root: string, id: string): CrewTask {
  if (!TASK_ID.test(id)) throw new CrewError("crew.task_id", `task id must match ${TASK_ID}`);
  const path = taskPath(root, id);
  if (!existsSync(path)) throw new CrewError("crew.task_missing", `no task at ${path}; run \`ratchet crew plan ${id}\` first`);
  return parseTask(parseYamlText(readFileSync(path, "utf8")), path);
}

export function writeTask(root: string, task: CrewTask): string {
  const path = taskPath(root, task.id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${serializeYaml(task)}\n`);
  return path;
}

export function parseRun(value: unknown, path: string): CrewRun {
  const item = record(value, path);
  if (item.schema_version !== 1) throw new CrewError("crew.schema", `${path}: schema_version must be 1`);
  const commandValues = item.commands === undefined ? [] : item.commands;
  if (!Array.isArray(commandValues)) throw new CrewError("crew.schema", `${path}: commands must be a list`);
  const commands = commandValues.map((entry, index) => {
    const command = record(entry, `${path}: commands[${index}]`);
    const exit = Number(command.exit_code);
    if (!Number.isInteger(exit)) throw new CrewError("crew.schema", `${path}: commands[${index}].exit_code must be an integer`);
    return {
      command: stringField(command.command, `${path}: commands[${index}].command`),
      exit_code: exit,
      duration_ms: Number(command.duration_ms ?? 0),
      stdout_tail: typeof command.stdout_tail === "string" ? command.stdout_tail : "",
      stderr_tail: typeof command.stderr_tail === "string" ? command.stderr_tail : "",
    };
  });
  const verified = stringField(item.verified, `${path}: verified`) as CrewRun["verified"];
  if (!["claimed", "replay", "evidence-only", "failed"].includes(verified)) throw new CrewError("crew.schema", `${path}: unknown verified value ${verified}`);
  return {
    schema_version: 1,
    task: stringField(item.task, `${path}: task`),
    head: stringField(item.head, `${path}: head`),
    worktree: stringField(item.worktree, `${path}: worktree`),
    branch: stringField(item.branch, `${path}: branch`),
    owner: stringField(item.owner, `${path}: owner`),
    verified,
    verified_at: stringField(item.verified_at, `${path}: verified_at`),
    commands,
  };
}

export function loadRun(worktree: string, id: string): CrewRun {
  const path = runPath(worktree, id);
  if (!existsSync(path)) throw new CrewError("crew.run_missing", `no run at ${path}; claim the task first`);
  return parseRun(parseYamlText(readFileSync(path, "utf8")), path);
}

export function writeRun(worktree: string, run: CrewRun): string {
  const path = runPath(worktree, run.task);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${serializeYaml(run)}\n`);
  return path;
}

export function parseLease(value: unknown, path: string): CrewLease {
  const item = record(value, path);
  if (item.schema_version !== 1) throw new CrewError("crew.lease_corrupt", `${path}: schema_version must be 1`);
  const generation = Number(item.generation);
  if (!Number.isInteger(generation) || generation < 1) throw new CrewError("crew.lease_corrupt", `${path}: generation must be a positive integer`);
  return {
    schema_version: 1,
    scope: stringField(item.scope, `${path}: scope`),
    owner: stringField(item.owner, `${path}: owner`),
    task: stringField(item.task, `${path}: task`),
    generation,
    acquired_at: stringField(item.acquired_at, `${path}: acquired_at`),
    expires_at: stringField(item.expires_at, `${path}: expires_at`),
  };
}

export function validateScope(scope: string, where: string): void {
  if (scope.startsWith("/") || scope.includes("..") || scope.trim() !== scope || scope.length === 0) {
    throw new CrewError("crew.scope", `${where}: scope must be a repo-relative path or glob (got ${scope})`);
  }
}

function normalizeScope(scope: string): string {
  return scope.replace(/^\.\//, "").replace(/\/+$/, "");
}

function literalPrefix(scope: string): string {
  const normalized = normalizeScope(scope);
  const wildcard = normalized.search(/[*?[]/);
  return (wildcard === -1 ? normalized : normalized.slice(0, wildcard)).replace(/\/+$/, "");
}

export function scopesOverlap(left: string, right: string): boolean {
  const a = normalizeScope(left);
  const b = normalizeScope(right);
  if (a === b) return true;
  const pa = literalPrefix(a);
  const pb = literalPrefix(b);
  if (pa.length === 0 || pb.length === 0) return true;
  return pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`);
}
