import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RatchetConfig } from "../config";
import { parseYaml } from "../config/yaml";
import { globToRegExp } from "./tools";

export const BRIEF_MAX_BYTES = 2048;

export interface BriefOptions {
  root: string;
  config: RatchetConfig;
  task?: string | null;
}

interface RuleSummary {
  id: string;
  statement: string;
  scope: string[];
  status: string;
}

interface ShardSummary {
  name: string;
  path: string;
}

interface TickSummary {
  id: string;
  finished_at: string;
  warnings: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readYaml(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return record(parseYaml(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

function scopeMatches(scope: string, files: string[]): boolean {
  if (files.length === 0) return true;
  const expression = globToRegExp(scope);
  return files.some((file) => expression.test(file));
}

function taskFiles(task: string | null | undefined): string[] {
  if (task === null || task === undefined) return [];
  return task
    .split(/[\s,()]+/)
    .map((token) => token.replace(/^["'`]|["'`,.;:]+$/g, ""))
    .filter((token) => /^[\w.-]+(\/[\w.*-]+)+$/.test(token) || /^[\w-]+\.\w+$/.test(token));
}

function activeRules(root: string, files: string[]): RuleSummary[] {
  const doc = readYaml(join(root, "docs/ledger/rules.yaml"));
  const rules = Array.isArray(doc?.rules) ? doc.rules : [];
  const out: RuleSummary[] = [];
  for (const raw of rules) {
    const rule = record(raw);
    if (rule === null || rule.status !== "active") continue;
    const scope = Array.isArray(rule.scope) ? rule.scope.filter((item): item is string => typeof item === "string") : [];
    if (!scope.some((item) => scopeMatches(item, files))) continue;
    if (typeof rule.id !== "string" || typeof rule.statement !== "string") continue;
    out.push({ id: rule.id, statement: rule.statement, scope, status: rule.status });
  }
  return out;
}

function shards(root: string): ShardSummary[] {
  const doc = readYaml(join(root, "docs/ledger/index.yaml"));
  const list = Array.isArray(doc?.shards) ? doc.shards : [];
  const out: ShardSummary[] = [];
  for (const raw of list) {
    const shard = record(raw);
    if (shard === null || typeof shard.name !== "string" || typeof shard.path !== "string") continue;
    out.push({ name: shard.name, path: shard.path });
  }
  return out;
}

function headroom(root: string, config: RatchetConfig): string[] {
  const out: string[] = [];
  const budget = config.ledger.budget;
  for (const shard of shards(root)) {
    const path = join(root, config.ledger.dir, shard.path);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const bytes = Buffer.byteLength(text, "utf8");
    const lines = text.length === 0 ? 0 : text.replace(/\n$/, "").split("\n").length;
    const entries = Array.isArray(readYaml(path)?.entries) ? (readYaml(path)?.entries as unknown[]).length : 0;
    const pct = Math.round((bytes / budget.shard_max_bytes) * 100);
    out.push(`- ${shard.name}: ${bytes}/${budget.shard_max_bytes}B (${pct}%) ${lines}/${budget.shard_max_lines} lines ${entries}/${budget.shard_max_entries} entries`);
  }
  return out;
}

function lastTick(root: string): TickSummary | null {
  const dir = join(root, "docs/ledger/ticks");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  if (files.length === 0) return null;
  const latest = files[files.length - 1] as string;
  try {
    const doc = record(JSON.parse(readFileSync(join(dir, latest), "utf8")));
    const warningsRaw = doc?.warnings;
    const warnings = Array.isArray(warningsRaw) ? warningsRaw.length : 0;
    return {
      id: typeof doc?.tick_id === "string" ? doc.tick_id : latest.replace(/\.json$/, ""),
      finished_at: typeof doc?.finished_at === "string" ? doc.finished_at : "unknown",
      warnings,
    };
  } catch {
    return { id: latest.replace(/\.json$/, ""), finished_at: "unreadable", warnings: 0 };
  }
}

export function buildBrief(options: BriefOptions): string {
  const { root, config } = options;
  const files = taskFiles(options.task);
  const lines: string[] = [];
  lines.push("# Ratchet process brief");
  lines.push(`repo: ${config.repo} @ ${config.default_branch}`);
  lines.push(
    config.review.mode === "approval"
      ? "review: approval (a second person must approve; you are not that person)"
      : "review: self-signed (single writer; no independent reviewer)",
  );
  lines.push("gate: ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor (must exit 0 before any release action)");
  lines.push("");
  const rules = activeRules(root, files);
  lines.push(`active rules (${rules.length}${files.length > 0 ? ` matching ${files.join(", ")}` : ""}):`);
  if (rules.length === 0) lines.push("- none");
  for (const rule of rules) lines.push(`- ${rule.id}: ${rule.statement} [scope: ${rule.scope.join(", ")}]`);
  lines.push("");
  lines.push("shard headroom:");
  const headroomLines = headroom(root, config);
  lines.push(...(headroomLines.length === 0 ? ["- no shards indexed"] : headroomLines));
  lines.push("");
  const tick = lastTick(root);
  lines.push(tick === null ? "last tick: none recorded" : `last tick: ${tick.id} at ${tick.finished_at} (${tick.warnings} warnings)`);

  let text = `${lines.join("\n")}\n`;
  if (Buffer.byteLength(text, "utf8") <= BRIEF_MAX_BYTES) return text;
  const kept: string[] = [];
  for (const line of lines) {
    const next = `${[...kept, line, "…[brief truncated to fit 2 KB]"].join("\n")}\n`;
    if (Buffer.byteLength(next, "utf8") > BRIEF_MAX_BYTES) break;
    kept.push(line);
  }
  kept.push("…[brief truncated to fit 2 KB]");
  text = `${kept.join("\n")}\n`;
  return text;
}

export function briefSize(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function ledgerFileSize(root: string, config: RatchetConfig): number {
  const path = join(root, config.ledger.dir, "rules.yaml");
  return existsSync(path) ? statSync(path).size : 0;
}
