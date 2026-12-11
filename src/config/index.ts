import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { parseYaml } from "./yaml";

export class ConfigError extends Error {}

export type TickSignal = "S1" | "S2" | "S3" | "S4";
export type TickSource = "commits" | "prs" | "issues" | "releases" | "checks";

export interface GateConfig {
  required_workflows: string[];
  release_tag_pattern: string;
  require_ancestor: boolean;
}

export type ReviewMode = "approval" | "self-signed" | "agent-pair";

export interface ReviewConfig {
  mode: ReviewMode;
}

export type CodeProvider = "openai-compatible" | "anthropic";
export type CodePermission = "allow" | "ask" | "deny";

export interface CodePermissions {
  read: CodePermission;
  write: CodePermission;
  edit: CodePermission;
  grep: CodePermission;
  glob: CodePermission;
  bash: CodePermission;
  ask_user: CodePermission;
  note: CodePermission;
}

export interface CodeConfig {
  provider: CodeProvider;
  model: string;
  base_url: string | null;
  max_turns: number;
  compact_at: number;
  permissions: CodePermissions;
  gated_commands: string[];
}

export const CODE_PERMISSIONS = ["read", "write", "edit", "grep", "glob", "bash", "ask_user", "note"] as const;
export const DEFAULT_GATED_COMMANDS = [
  "git tag",
  "git push --tags",
  "npm publish",
  "gh release create",
  "cargo publish",
  "docker push",
];
export const DEFAULT_CODE_MODEL = "gpt-4.1-mini";
export const DEFAULT_CODE_COMPACT_AT = 60_000;

export function defaultCodeConfig(): CodeConfig {
  return {
    provider: "openai-compatible",
    model: DEFAULT_CODE_MODEL,
    base_url: null,
    max_turns: 40,
    compact_at: DEFAULT_CODE_COMPACT_AT,
    permissions: {
      read: "allow",
      write: "ask",
      edit: "ask",
      grep: "allow",
      glob: "allow",
      bash: "ask",
      ask_user: "allow",
      note: "allow",
    },
    gated_commands: [...DEFAULT_GATED_COMMANDS],
  };
}

export interface LedgerBudget {
  shard_max_lines: number;
  shard_max_entries: number;
  shard_max_bytes: number;
  session_max_bytes: number;
  session_max_lines: number;
  rules_max_lines: number;
  evidence_max: number;
}

export interface LedgerConfig {
  dir: string;
  budget: LedgerBudget;
  sunset_days: number;
  promotion: {
    min_distinct_dates: number;
    allow_s1_single_event: boolean;
    agent_handles: string[];
  };
}

export interface TickConfig {
  signals: TickSignal[];
  overlap_hours: Record<TickSource, number>;
  lag_minutes: Record<TickSource, number>;
  hotfix_window_hours: number;
  repeat_window_days: number;
  max_window_days: number;
  max_api_calls: number;
  coverage_target: number;
  exclude: {
    paths: string[];
    labels: string[];
    authors: string[];
  };
}

export interface AuditConfig {
  targets: {
    release_satisfaction: number;
    tick_coverage: number;
    guard_conversion: number;
  };
}

export interface RatchetConfig {
  schema_version: 1;
  repo: string;
  default_branch: string;
  gate: GateConfig;
  review: ReviewConfig;
  code: CodeConfig;
  ledger: LedgerConfig;
  tick: TickConfig;
  audit: AuditConfig;
}

const SOURCES: TickSource[] = ["commits", "prs", "issues", "releases", "checks"];

export function configPath(root: string): string {
  return join(root, "ratchet.yaml");
}

export function defaultConfig(repo: string, defaultBranch = "main", ledgerDir = "docs/ledger"): RatchetConfig {
  return {
    schema_version: 1,
    repo,
    default_branch: defaultBranch,
    gate: {
      required_workflows: ["ci"],
      release_tag_pattern: "^v\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$",
      require_ancestor: true,
    },
    review: {
      mode: "approval",
    },
    code: defaultCodeConfig(),
    ledger: {
      dir: ledgerDir,
      budget: {
        shard_max_lines: 150,
        shard_max_entries: 40,
        shard_max_bytes: 8192,
        session_max_bytes: 24576,
        session_max_lines: 450,
        rules_max_lines: 200,
        evidence_max: 5,
      },
      sunset_days: 180,
      promotion: {
        min_distinct_dates: 3,
        allow_s1_single_event: true,
        agent_handles: [],
      },
    },
    tick: {
      signals: ["S1", "S2", "S3", "S4"],
      overlap_hours: { commits: 48, prs: 48, issues: 72, releases: 72, checks: 24 },
      lag_minutes: { commits: 5, prs: 5, issues: 10, releases: 10, checks: 15 },
      hotfix_window_hours: 24,
      repeat_window_days: 30,
      max_window_days: 30,
      max_api_calls: 500,
      coverage_target: 1.0,
      exclude: {
        paths: ["docs/**", "**/*.md"],
        labels: ["dependencies", "skip-tick"],
        authors: ["dependabot[bot]", "github-actions[bot]"],
      },
    },
    audit: {
      targets: {
        release_satisfaction: 1.0,
        tick_coverage: 1.0,
        guard_conversion: 0.3,
      },
    },
  };
}

function serializeCodeConfig(code: CodeConfig): string {
  const baseUrl = code.base_url === null ? "" : `  base_url: ${JSON.stringify(code.base_url)}\n`;
  return `code:
  provider: ${code.provider}
  model: ${JSON.stringify(code.model)}
${baseUrl}  max_turns: ${code.max_turns}
  compact_at: ${code.compact_at}
  permissions:
${CODE_PERMISSIONS.map((permission) => `    ${permission}: ${code.permissions[permission]}`).join("\n")}
  gated_commands:
${code.gated_commands.map((command) => `    - ${JSON.stringify(command)}`).join("\n")}`;
}

export function serializeConfig(config: RatchetConfig): string {
  return `schema_version: 1
repo: ${config.repo}
default_branch: ${JSON.stringify(config.default_branch)}

gate:
  required_workflows: [${config.gate.required_workflows.join(", ")}]
  release_tag_pattern: '${config.gate.release_tag_pattern}'
  require_ancestor: ${config.gate.require_ancestor}

review:
  mode: ${config.review.mode}

${serializeCodeConfig(config.code)}

ledger:
  dir: ${JSON.stringify(config.ledger.dir)}
  budget:
    shard_max_lines: ${config.ledger.budget.shard_max_lines}
    shard_max_entries: ${config.ledger.budget.shard_max_entries}
    shard_max_bytes: ${config.ledger.budget.shard_max_bytes}
    session_max_bytes: ${config.ledger.budget.session_max_bytes}
    session_max_lines: ${config.ledger.budget.session_max_lines}
    rules_max_lines: ${config.ledger.budget.rules_max_lines}
    evidence_max: ${config.ledger.budget.evidence_max}
  sunset_days: ${config.ledger.sunset_days}
  promotion:
    min_distinct_dates: ${config.ledger.promotion.min_distinct_dates}
    allow_s1_single_event: ${config.ledger.promotion.allow_s1_single_event}
    agent_handles: [${config.ledger.promotion.agent_handles.map((handle) => JSON.stringify(handle)).join(", ")}]

tick:
  signals: [${config.tick.signals.join(", ")}]
  overlap_hours: {${SOURCES.map((source) => `${source}: ${config.tick.overlap_hours[source]}`).join(", ")}}
  lag_minutes: {${SOURCES.map((source) => `${source}: ${config.tick.lag_minutes[source]}`).join(", ")}}
  hotfix_window_hours: ${config.tick.hotfix_window_hours}
  repeat_window_days: ${config.tick.repeat_window_days}
  max_window_days: ${config.tick.max_window_days}
  max_api_calls: ${config.tick.max_api_calls}
  coverage_target: ${config.tick.coverage_target}
  exclude:
    paths: [${config.tick.exclude.paths.map((value) => JSON.stringify(value)).join(", ")}]
    labels: [${config.tick.exclude.labels.map((value) => JSON.stringify(value)).join(", ")}]
    authors: [${config.tick.exclude.authors.map((value) => JSON.stringify(value)).join(", ")}]

audit:
  targets:
    release_satisfaction: ${config.audit.targets.release_satisfaction}
    tick_coverage: ${config.audit.targets.tick_coverage}
    guard_conversion: ${config.audit.targets.guard_conversion}
`;
}

export function loadConfig(root: string, explicitPath?: string): RatchetConfig {
  const file = explicitPath ?? configPath(root);
  if (!existsSync(file)) {
    throw new ConfigError(`no config at ${file}; run \`ratchet init\` first`);
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(file, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`cannot parse ${file}: ${detail} (refusing to use defaults)`);
  }

  return validateConfig(parsed, file);
}

function validateConfig(value: unknown, file: string): RatchetConfig {
  const fail = (message: string): never => {
    throw new ConfigError(`${file}: ${message}`);
  };
  const object = expectObject(value, "top level", fail);
  onlyKeys(object, ["schema_version", "repo", "default_branch", "gate", "review", "code", "ledger", "tick", "audit"], "top level", fail);

  if (object.schema_version !== 1) fail("schema_version must be 1");

  const repo = expectString(object.repo, "repo", fail);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) fail("repo must be owner/name");

  const defaultBranch = expectString(object.default_branch, "default_branch", fail);

  const gate = expectObject(object.gate, "gate", fail);
  onlyKeys(gate, ["required_workflows", "release_tag_pattern", "require_ancestor"], "gate", fail);
  const workflows = expectStringArray(gate.required_workflows, "gate.required_workflows", fail);
  if (workflows.length === 0) fail("gate.required_workflows must contain at least one workflow");
  const tagPattern = expectString(gate.release_tag_pattern, "gate.release_tag_pattern", fail);
  if (!tagPattern.startsWith("^") || !tagPattern.endsWith("$")) {
    fail("gate.release_tag_pattern must be anchored with ^ and $");
  }
  let tagRegex: RegExp;
  try {
    tagRegex = new RegExp(tagPattern);
  } catch {
    fail("gate.release_tag_pattern is not a valid regular expression");
  }
  if (!tagRegex!.test("v0.0.1")) fail("gate.release_tag_pattern must match v0.0.1");
  const requireAncestor = expectBoolean(gate.require_ancestor, "gate.require_ancestor", fail);

  const review = object.review === undefined ? { mode: "self-signed" as ReviewMode } : expectObject(object.review, "review", fail);
  onlyKeys(review, ["mode"], "review", fail);
  const reviewMode = review.mode === undefined ? "self-signed" : expectString(review.mode, "review.mode", fail);
  if (reviewMode !== "approval" && reviewMode !== "self-signed" && reviewMode !== "agent-pair") {
    fail("review.mode must be approval, self-signed, or agent-pair");
  }

  const defaults = defaultCodeConfig();
  const code = object.code === undefined ? {} : expectObject(object.code, "code", fail);
  onlyKeys(code, ["provider", "model", "base_url", "max_turns", "compact_at", "permissions", "gated_commands"], "code", fail);
  const provider = code.provider === undefined ? defaults.provider : expectString(code.provider, "code.provider", fail);
  if (provider !== "openai-compatible" && provider !== "anthropic") {
    fail("code.provider must be openai-compatible or anthropic");
  }
  const model = code.model === undefined ? defaults.model : expectString(code.model, "code.model", fail);
  const baseUrl = parseCodeBaseUrl(code.base_url, fail);
  const maxTurns = code.max_turns === undefined ? defaults.max_turns : expectInt(code.max_turns, "code.max_turns", 1, 1000, fail);
  const compactAt =
    code.compact_at === undefined ? defaults.compact_at : expectInt(code.compact_at, "code.compact_at", 1_000, 2_000_000, fail);

  const permissionsObject = code.permissions === undefined ? {} : expectObject(code.permissions, "code.permissions", fail);
  onlyKeys(permissionsObject, [...CODE_PERMISSIONS], "code.permissions", fail);
  const permissions = {} as CodePermissions;
  for (const permission of CODE_PERMISSIONS) {
    const value = permissionsObject[permission] === undefined ? defaults.permissions[permission] : expectString(permissionsObject[permission], `code.permissions.${permission}`, fail);
    if (value !== "allow" && value !== "ask" && value !== "deny") {
      fail(`code.permissions.${permission} must be allow, ask, or deny`);
    }
    permissions[permission] = value as CodePermission;
  }

  const gatedCommands =
    code.gated_commands === undefined
      ? [...defaults.gated_commands]
      : expectStringArray(code.gated_commands, "code.gated_commands", fail);
  if (gatedCommands.length === 0) fail("code.gated_commands must contain at least one pattern (removing every release guard is not a config option)");
  for (const command of gatedCommands) {
    if (/[\u0000-\u001f\u007f]/.test(command)) fail("code.gated_commands must not contain control characters or newlines");
  }

  const ledger = expectObject(object.ledger, "ledger", fail);
  onlyKeys(ledger, ["dir", "budget", "sunset_days", "promotion"], "ledger", fail);
  const ledgerDir = expectString(ledger.dir, "ledger.dir", fail);
  if (isAbsolute(ledgerDir) || normalize(ledgerDir).startsWith("..")) {
    fail("ledger.dir must be a repository-relative path without ..");
  }

  const budget = expectObject(ledger.budget, "ledger.budget", fail);
  onlyKeys(
    budget,
    ["shard_max_lines", "shard_max_entries", "shard_max_bytes", "session_max_bytes", "session_max_lines", "rules_max_lines", "evidence_max"],
    "ledger.budget",
    fail,
  );
  const parsedBudget: LedgerBudget = {
    shard_max_lines: expectInt(budget.shard_max_lines, "ledger.budget.shard_max_lines", 1, 10000, fail),
    shard_max_entries: expectInt(budget.shard_max_entries, "ledger.budget.shard_max_entries", 1, 1000, fail),
    shard_max_bytes: expectInt(budget.shard_max_bytes, "ledger.budget.shard_max_bytes", 1, 10_000_000, fail),
    session_max_bytes: expectInt(budget.session_max_bytes, "ledger.budget.session_max_bytes", 1, 10_000_000, fail),
    session_max_lines: expectInt(budget.session_max_lines, "ledger.budget.session_max_lines", 1, 100_000, fail),
    rules_max_lines: expectInt(budget.rules_max_lines, "ledger.budget.rules_max_lines", 1, 100_000, fail),
    evidence_max: expectInt(budget.evidence_max, "ledger.budget.evidence_max", 1, 5, fail),
  };
  if (parsedBudget.session_max_bytes < parsedBudget.shard_max_bytes) {
    fail("ledger.budget.session_max_bytes must be >= shard_max_bytes");
  }

  const sunsetDays = expectInt(ledger.sunset_days, "ledger.sunset_days", 30, 365, fail);

  const promotion = expectObject(ledger.promotion, "ledger.promotion", fail);
  onlyKeys(promotion, ["min_distinct_dates", "allow_s1_single_event", "agent_handles"], "ledger.promotion", fail);
  const minDates = expectInt(promotion.min_distinct_dates, "ledger.promotion.min_distinct_dates", 1, 10, fail);
  const allowS1 = expectBoolean(promotion.allow_s1_single_event, "ledger.promotion.allow_s1_single_event", fail);
  const agentHandles = expectStringArray(promotion.agent_handles ?? [], "ledger.promotion.agent_handles", fail);
  for (const handle of agentHandles) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(handle)) fail(`ledger.promotion.agent_handles: ${handle} is not a GitHub handle`);
  }

  const tick = expectObject(object.tick, "tick", fail);
  onlyKeys(
    tick,
    ["signals", "overlap_hours", "lag_minutes", "hotfix_window_hours", "repeat_window_days", "max_window_days", "max_api_calls", "coverage_target", "exclude"],
    "tick",
    fail,
  );
  const signals = expectSignalArray(tick.signals, fail);
  const overlap = expectSourceMap(tick.overlap_hours, "tick.overlap_hours", 0, 168, fail);
  const lag = expectSourceMap(tick.lag_minutes, "tick.lag_minutes", 0, 120, fail);
  const hotfix = expectInt(tick.hotfix_window_hours, "tick.hotfix_window_hours", 1, 168, fail);
  const repeat = expectInt(tick.repeat_window_days, "tick.repeat_window_days", 1, 90, fail);
  const maxWindow = expectInt(tick.max_window_days, "tick.max_window_days", 1, 30, fail);
  const maxCalls = expectInt(tick.max_api_calls, "tick.max_api_calls", 1, 100_000, fail);
  const coverage = expectNumber(tick.coverage_target, "tick.coverage_target", fail);
  if (coverage < 0.5 || coverage > 1) fail("tick.coverage_target must be between 0.5 and 1.0");

  const exclude = expectObject(tick.exclude, "tick.exclude", fail);
  onlyKeys(exclude, ["paths", "labels", "authors"], "tick.exclude", fail);
  const parsedExclude = {
    paths: expectStringArray(exclude.paths, "tick.exclude.paths", fail),
    labels: expectStringArray(exclude.labels, "tick.exclude.labels", fail),
    authors: expectStringArray(exclude.authors, "tick.exclude.authors", fail),
  };

  const audit = expectObject(object.audit, "audit", fail);
  onlyKeys(audit, ["targets"], "audit", fail);
  const targets = expectObject(audit.targets, "audit.targets", fail);
  onlyKeys(targets, ["release_satisfaction", "tick_coverage", "guard_conversion"], "audit.targets", fail);
  const parsedTargets = {
    release_satisfaction: expectNumber(targets.release_satisfaction, "audit.targets.release_satisfaction", fail),
    tick_coverage: expectNumber(targets.tick_coverage, "audit.targets.tick_coverage", fail),
    guard_conversion: expectNumber(targets.guard_conversion, "audit.targets.guard_conversion", fail),
  };
  for (const [key, number] of Object.entries(parsedTargets)) {
    if (number < 0 || number > 1) fail(`audit.targets.${key} must be between 0 and 1`);
  }

  return {
    schema_version: 1,
    repo,
    default_branch: defaultBranch,
    gate: {
      required_workflows: workflows,
      release_tag_pattern: tagPattern,
      require_ancestor: requireAncestor,
    },
    review: {
      mode: reviewMode as ReviewMode,
    },
    code: {
      provider: provider as CodeProvider,
      model,
      base_url: baseUrl,
      max_turns: maxTurns,
      compact_at: compactAt,
      permissions,
      gated_commands: gatedCommands,
    },
    ledger: {
      dir: ledgerDir,
      budget: parsedBudget,
      sunset_days: sunsetDays,
      promotion: {
        min_distinct_dates: minDates,
        allow_s1_single_event: allowS1,
        agent_handles: agentHandles,
      },
    },
    tick: {
      signals,
      overlap_hours: overlap,
      lag_minutes: lag,
      hotfix_window_hours: hotfix,
      repeat_window_days: repeat,
      max_window_days: maxWindow,
      max_api_calls: maxCalls,
      coverage_target: coverage,
      exclude: parsedExclude,
    },
    audit: {
      targets: parsedTargets,
    },
  };
}

type Fail = (message: string) => never;

function parseCodeBaseUrl(value: unknown, fail: Fail): string | null {
  if (value === undefined || value === null) return null;
  const raw = expectString(value, "code.base_url", fail);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail("code.base_url must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") fail("code.base_url must use http or https");
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    fail("code.base_url must not contain credentials, a query, or a fragment; keep keys in the environment");
  }
  return raw.replace(/\/+$/, "");
}

function expectObject(value: unknown, path: string, fail: Fail): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: string[], path: string, fail: Fail): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    fail(
      `${path} has unknown key(s): ${unknown.join(", ")}. If ratchet.yaml was generated by a newer Ratchet than this binary, your RATCHET_REF (or ratchet binary) is older than the config; bump it to v0.4.0 or newer. Otherwise remove or fix the key.`,
    );
  }
}

function expectString(value: unknown, path: string, fail: Fail): string {
  if (typeof value !== "string" || value.length === 0) fail(`${path} must be a non-empty string`);
  return value as string;
}

function expectBoolean(value: unknown, path: string, fail: Fail): boolean {
  if (typeof value !== "boolean") fail(`${path} must be a boolean`);
  return value as boolean;
}

function expectNumber(value: unknown, path: string, fail: Fail): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${path} must be a number`);
  return value as number;
}

function expectInt(value: unknown, path: string, min: number, max: number, fail: Fail): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${path} must be an integer between ${min} and ${max}`);
  }
  return value as number;
}

function expectStringArray(value: unknown, path: string, fail: Fail): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
    fail(`${path} must be an array of non-empty strings`);
  }
  return value as string[];
}

function expectSignalArray(value: unknown, fail: Fail): TickSignal[] {
  const array = expectStringArray(value, "tick.signals", fail);
  const allowed: TickSignal[] = ["S1", "S2", "S3", "S4"];
  for (const signal of array) {
    if (signal === "S5") fail("tick.signals: S5 is not supported in v0.1; deterministic signals are S1-S4");
    if (!allowed.includes(signal as TickSignal)) fail(`tick.signals: unknown signal ${signal}`);
  }
  return array as TickSignal[];
}

function expectSourceMap(value: unknown, path: string, min: number, max: number, fail: Fail): Record<TickSource, number> {
  const object = expectObject(value, path, fail);
  onlyKeys(object, SOURCES, path, fail);
  const result = {} as Record<TickSource, number>;
  for (const source of SOURCES) {
    result[source] = expectInt(object[source], `${path}.${source}`, min, max, fail);
  }
  return result;
}
