import type { Message, Provider, ToolCall, ToolSpec } from "./provider";
import { appendEvent, appendMessage, compactMessages, estimateTokens, sessionPath } from "./session";
import type { ToolOutcome } from "./tools";

export type LoopStop = "end" | "max_tokens" | "max_turns" | "error" | "aborted";

export interface LoopCallbacks {
  onText?: (text: string) => void;
  onToolCall?: (call: ToolCall) => void;
  onToolResult?: (call: ToolCall, outcome: ToolOutcome) => void;
  onCompaction?: (compacted: number) => void;
  onTurn?: (turn: number, maxTurns: number) => void;
}

export interface LoopOptions {
  root: string;
  sessionId: string;
  provider: Provider;
  system: string;
  messages: Message[];
  specs: ToolSpec[];
  runTool: (call: ToolCall) => Promise<ToolOutcome>;
  maxTurns: number;
  compactAt: number;
  signal: AbortSignal;
  callbacks?: LoopCallbacks;
}

export interface LoopResult {
  messages: Message[];
  stop: LoopStop;
  error: string | null;
  credential: boolean;
  pending: ToolCall[];
  gateRefused: boolean;
  tokens: number;
}

function append(options: LoopOptions, message: Message): void {
  options.messages.push(message);
  appendMessage(options.root, options.sessionId, message);
}

export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  const callbacks = options.callbacks ?? {};
  let gateRefused = false;
  let pending: ToolCall[] = [];

  for (let turn = 1; turn <= options.maxTurns; turn += 1) {
    if (options.signal.aborted) {
      return finish(options, "aborted", null, false, pending, gateRefused);
    }
    callbacks.onTurn?.(turn, options.maxTurns);
    const compacted = compactMessages(options.messages, { compactAt: options.compactAt, sessionFile: sessionPath(options.root, options.sessionId) });
    if (compacted.compacted > 0) {
      options.messages = compacted.messages;
      appendEvent(options.root, options.sessionId, { type: "compaction", at: new Date().toISOString(), detail: `${compacted.compacted} tool results compacted` });
      callbacks.onCompaction?.(compacted.compacted);
    }

    let text = "";
    const calls: ToolCall[] = [];
    let stop: "end" | "tool_calls" | "max_tokens" = "end";
    try {
      for await (const event of options.provider.stream({ system: options.system, messages: options.messages, tools: options.specs, signal: options.signal })) {
        if (event.type === "text_delta") {
          text += event.text;
          callbacks.onText?.(event.text);
        } else if (event.type === "tool_call") {
          calls.push({ id: event.id, name: event.name, args: event.args });
        } else if (event.type === "done") {
          stop = event.stop;
        } else if (event.type === "error") {
          appendEvent(options.root, options.sessionId, { type: "error", at: new Date().toISOString(), detail: event.message });
          const credential = /API_KEY|authentication failed|HTTP 401|HTTP 403/.test(event.message);
          return finish(options, "error", event.message, credential, pending, gateRefused);
        }
      }
    } catch (caught) {
      if (options.signal.aborted) return finish(options, "aborted", null, false, pending, gateRefused);
      const message = caught instanceof Error ? caught.message : String(caught);
      const credential = /API_KEY|authentication failed|HTTP 401|HTTP 403/.test(message);
      appendEvent(options.root, options.sessionId, { type: "error", at: new Date().toISOString(), detail: message });
      return finish(options, "error", message, credential, pending, gateRefused);
    }

    if (text.length > 0 || calls.length > 0) {
      append(options, { role: "assistant", content: text, tool_calls: calls });
    }

    if (calls.length === 0) {
      const stopReason = stop === "max_tokens" ? "max_tokens" : "end";
      return finish(options, stopReason, null, false, pending, gateRefused);
    }

    pending = calls;
    for (const call of calls) {
      callbacks.onToolCall?.(call);
      let outcome: ToolOutcome;
      try {
        outcome = await options.runTool(call);
      } catch (caught) {
        outcome = { content: `ERROR: tool ${call.name} failed: ${caught instanceof Error ? caught.message : String(caught)}` };
      }
      if (outcome.gate === "refused") gateRefused = true;
      if (outcome.gate === "passed") gateRefused = false;
      append(options, { role: "tool", tool_call_id: call.id, content: outcome.content });
      callbacks.onToolResult?.(call, outcome);
      if (options.signal.aborted) {
        return finish(options, "aborted", null, false, pending, gateRefused);
      }
    }

    if (turn === options.maxTurns) {
      appendEvent(options.root, options.sessionId, { type: "turn_limit", at: new Date().toISOString(), detail: `stopped after ${turn} turns with ${pending.length} pending tool call(s)` });
      return finish(options, "max_turns", null, false, pending, gateRefused);
    }
  }

  return finish(options, "max_turns", null, false, pending, gateRefused);
}

function finish(options: LoopOptions, stop: LoopStop, error: string | null, credential: boolean, pending: ToolCall[], gateRefused: boolean): LoopResult {
  return {
    messages: options.messages,
    stop,
    error,
    credential,
    pending,
    gateRefused,
    tokens: estimateTokens(options.messages),
  };
}
