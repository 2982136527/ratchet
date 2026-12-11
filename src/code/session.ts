import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "./provider";

export interface SessionMeta {
  schema_version: 1;
  id: string;
  created_at: string;
  repo: string;
  model: string;
  system: string;
}

export interface SessionEvent {
  type: "compaction" | "turn_limit" | "aborted" | "error" | "note";
  at: string;
  detail: string;
}

export interface LoadedSession {
  meta: SessionMeta;
  messages: Message[];
  events: SessionEvent[];
}

export function sessionDir(root: string): string {
  return join(root, ".ratchet", "local", "sessions");
}

export function sessionPath(root: string, id: string): string {
  return join(sessionDir(root), `${id}.jsonl`);
}

export function newSessionId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const random = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
  return `${stamp}-${random}`.toLowerCase();
}

export function createSession(root: string, meta: SessionMeta): void {
  mkdirSync(sessionDir(root), { recursive: true });
  appendFileSync(sessionPath(root, meta.id), `${JSON.stringify({ type: "header", meta })}\n`);
}

export function appendMessage(root: string, id: string, message: Message): void {
  mkdirSync(sessionDir(root), { recursive: true });
  appendFileSync(sessionPath(root, id), `${JSON.stringify({ type: "message", message })}\n`);
}

export function appendEvent(root: string, id: string, event: SessionEvent): void {
  mkdirSync(sessionDir(root), { recursive: true });
  appendFileSync(sessionPath(root, id), `${JSON.stringify({ type: "event", event })}\n`);
}

export function loadSession(root: string, id: string): LoadedSession | null {
  const path = sessionPath(root, id);
  if (!existsSync(path)) return null;
  let meta: SessionMeta | null = null;
  const messages: Message[] = [];
  const events: SessionEvent[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (record.type === "header") meta = record.meta as SessionMeta;
    if (record.type === "message") messages.push(record.message as Message);
    if (record.type === "event") events.push(record.event as SessionEvent);
  }
  return meta === null ? null : { meta, messages, events };
}

export function latestSessionId(root: string): string | null {
  const dir = sessionDir(root);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
  return files.length === 0 ? null : (files[files.length - 1] as string).replace(/\.jsonl$/, "");
}

export function estimateTokens(messages: Message[]): number {
  let chars = 0;
  for (const message of messages) {
    if (message.role === "assistant") {
      chars += message.content.length;
      for (const call of message.tool_calls ?? []) chars += JSON.stringify(call.args ?? {}).length + call.name.length + call.id.length;
    } else {
      chars += message.content.length;
    }
  }
  return Math.ceil(chars / 4);
}

export interface CompactResult {
  messages: Message[];
  compacted: number;
}

export function compactMessages(
  messages: Message[],
  options: { compactAt: number; sessionFile: string; keepLast?: number; headLines?: number; tailLines?: number },
): CompactResult {
  if (estimateTokens(messages) <= options.compactAt) return { messages, compacted: 0 };
  const keepLast = options.keepLast ?? 8;
  const headLines = options.headLines ?? 20;
  const tailLines = options.tailLines ?? 20;
  const cutoff = Math.max(0, messages.length - keepLast);
  let compacted = 0;
  const next = messages.map((message, index) => {
    if (index >= cutoff || message.role !== "tool") return message;
    const lines = message.content.split("\n");
    if (lines.length <= headLines + tailLines + 1) return message;
    const marker = `…[compacted ${lines.length} lines to first/last ${headLines}/${tailLines}; full output in ${options.sessionFile}]…`;
    const content = [...lines.slice(0, headLines), marker, ...lines.slice(lines.length - tailLines)].join("\n");
    compacted += 1;
    return { ...message, content };
  });
  return { messages: next, compacted };
}
