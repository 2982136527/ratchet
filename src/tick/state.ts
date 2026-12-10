import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Report } from "../ledger/docs";
import { parseWatermarks } from "../ledger/docs";
import type { WatermarkEntry, WatermarksDoc } from "../ledger/model";
import { parseYamlText } from "../ledger/yaml";
import { yamlScalar } from "../ledger/yaml";
import type { AuditEventLine } from "./plan";

export class TickStateError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface WatermarkFile {
  doc: WatermarksDoc;
  path: string;
}

export function watermarkPath(ledgerDir: string): string {
  return join(ledgerDir, "state/watermarks.yaml");
}

export function seenEventsPath(ledgerDir: string): string {
  return join(ledgerDir, "state/seen-events.jsonl");
}

export function auditEventsPath(ledgerDir: string): string {
  return join(ledgerDir, "state/audit.jsonl");
}

export function loadWatermarks(ledgerDir: string, repo: string): WatermarkFile {
  const path = watermarkPath(ledgerDir);
  if (!existsSync(path)) {
    throw new TickStateError(
      "tick.watermark_missing",
      `${path} is missing; run \`ratchet tick run --since <ISO8601>\` once to create the watermark`,
    );
  }
  const text = readFileSync(path, "utf8");
  const violations: string[] = [];
  const report: Report = (code, message) => {
    violations.push(`${code}: ${message}`);
  };
  const doc = parseWatermarks(parseYamlText(text), path, report);
  if (doc === null || violations.length > 0) {
    throw new TickStateError("tick.watermark", `${path} is not a valid watermark file: ${violations.join("; ")}`);
  }
  return { doc, path };
}

export function serializeWatermarks(doc: WatermarksDoc): string {
  const lines = [
    "schema_version: 1",
    `repo: ${yamlScalar(doc.repo)}`,
    `updated_at: ${yamlScalar(doc.updated_at)}`,
    `last_tick_id: ${yamlScalar(doc.last_tick_id)}`,
    "reviewed_through:",
  ];
  const sources = Object.keys(doc.reviewed_through).sort();
  if (sources.length === 0) {
    lines[4] = "reviewed_through: {}";
  } else {
    for (const source of sources) {
      const entry = doc.reviewed_through[source];
      if (entry === undefined) continue;
      lines.push(`  ${source}:`);
      lines.push(`    at: ${yamlScalar(entry.at)}`);
      lines.push(`    id: ${yamlScalar(entry.id)}`);
      lines.push(`    overlap_hours: ${entry.overlap_hours}`);
      lines.push(`    lag_minutes: ${entry.lag_minutes}`);
      lines.push(`    untrusted: ${entry.untrusted}`);
      if (entry.tag !== null) lines.push(`    tag: ${yamlScalar(entry.tag)}`);
    }
  }
  lines.push("history_rewritten: []");
  return `${lines.join("\n")}\n`;
}

export interface SeenEvent {
  source: string;
  id: string;
  at: string;
  tick_id: string;
}

export function loadSeenEvents(ledgerDir: string): SeenEvent[] {
  const path = seenEventsPath(ledgerDir);
  if (!existsSync(path)) return [];
  const events: SeenEvent[] = [];
  for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (typeof value !== "object" || value === null) throw new Error("not an object");
      const record = value as Record<string, unknown>;
      const source = typeof record.source === "string" ? record.source : "";
      const id = typeof record.id === "string" ? record.id : String(record.id ?? "");
      const at = typeof record.at === "string" ? record.at : "";
      const tickId = typeof record.tick_id === "string" ? record.tick_id : "";
      if (source.length === 0 || id.length === 0 || at.length === 0) throw new Error("missing fields");
      events.push({ source, id, at, tick_id: tickId });
    } catch (caught) {
      throw new TickStateError(
        "tick.watermark",
        `${path}:${index + 1} is not a valid seen event (${caught instanceof Error ? caught.message : String(caught)})`,
      );
    }
  }
  return events;
}

export function serializeSeenEvents(events: SeenEvent[], nowMs: number): string {
  const cutoff = nowMs - 90 * 24 * 60 * 60 * 1000;
  const kept = events.filter((event) => {
    const time = Date.parse(event.at);
    return !Number.isFinite(time) || time >= cutoff;
  });
  return kept.map((event) => JSON.stringify(event)).join("\n") + (kept.length > 0 ? "\n" : "");
}

export function loadAuditEvents(ledgerDir: string): AuditEventLine[] {
  const path = auditEventsPath(ledgerDir);
  if (!existsSync(path)) return [];
  const events: AuditEventLine[] = [];
  for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (typeof value !== "object" || value === null) throw new Error("not an object");
      events.push(value as AuditEventLine);
    } catch (caught) {
      throw new TickStateError(
        "tick.watermark",
        `${path}:${index + 1} is not a valid audit event (${caught instanceof Error ? caught.message : String(caught)})`,
      );
    }
  }
  return events;
}

export function serializeAuditEvents(events: AuditEventLine[]): string {
  return events.map((event) => JSON.stringify(event)).join("\n") + (events.length > 0 ? "\n" : "");
}

export function createdByTick(events: AuditEventLine[], tickId: string): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.tick_id === tickId && event.action === "add") ids.add(event.target);
  }
  return ids;
}

export function watermarkCursor(entry: WatermarkEntry): { at: string; id: string } {
  return { at: entry.at, id: entry.id };
}
