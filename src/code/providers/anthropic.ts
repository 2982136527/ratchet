import {
  ProviderAbortError,
  type Message,
  type ModelEvent,
  type Provider,
  type ProviderRequest,
} from "../provider";
import { httpErrorMessage, redactSecrets, safeEndpoint } from "./errors";
import { postStream, ProviderHttpError, ProviderTransportError, type PostStreamResult } from "./http";
import { parseSse } from "./sse";

export const ANTHROPIC_DEFAULT_BASE = "https://api.anthropic.com";
export const ANTHROPIC_DEFAULT_TIMEOUT_MS = 120_000;
export const ANTHROPIC_MAX_TOKENS = 8192;
export const ANTHROPIC_VERSION = "2023-06-01";

export interface AnthropicProviderOptions {
  apiKey: string;
  model: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicBlock[];
}

interface AnthropicPayload {
  type?: unknown;
  index?: unknown;
  content_block?: { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
  delta?: { type?: unknown; text?: unknown; partial_json?: unknown; stop_reason?: unknown };
  error?: { message?: unknown };
}

interface ToolBlock {
  type: "tool_use";
  id: string;
  name: string;
  initial: unknown;
  partial: string;
}

export class AnthropicProvider implements Provider {
  readonly id = "anthropic";
  private readonly options: AnthropicProviderOptions;

  constructor(options: AnthropicProviderOptions) {
    this.options = options;
  }

  async *stream(req: ProviderRequest): AsyncGenerator<ModelEvent> {
    const url = anthropicEndpoint(this.options.baseUrl);
    let body: Record<string, unknown>;
    try {
      body = anthropicBody(req, this.options.model);
    } catch (error) {
      yield {
        type: "error",
        message: `Anthropic request could not be built: ${redactSecrets(error instanceof Error ? error.message : String(error), [this.options.apiKey])}`,
      };
      return;
    }

    let stream: PostStreamResult;
    try {
      stream = await postStream({
        url,
        headers: {
          "x-api-key": this.options.apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body,
        signal: req.signal,
        fetchImpl: this.options.fetchImpl,
        timeoutMs: this.options.timeoutMs,
        providerLabel: "Anthropic endpoint",
      });
    } catch (error) {
      if (error instanceof ProviderAbortError) throw error;
      if (error instanceof ProviderHttpError) {
        yield {
          type: "error",
          message: httpErrorMessage(
            "Anthropic endpoint",
            "ANTHROPIC_API_KEY",
            error.status,
            error.retryAfter,
            this.options.model,
            url,
          ),
        };
        return;
      }
      if (error instanceof ProviderTransportError) {
        yield { type: "error", message: error.message };
        return;
      }
      throw error;
    }

    const blocks = new Map<number, ToolBlock>();
    const toolCalls: Array<{ id: string; name: string; args: unknown }> = [];
    let stopReason: string | null = null;
    try {
      for await (const event of parseSse(stream.body)) {
        if (event.data === "") continue;
        let payload: AnthropicPayload;
        try {
          payload = JSON.parse(event.data) as AnthropicPayload;
        } catch {
          yield {
            type: "error",
            message: `Anthropic endpoint sent a non-JSON stream event; check that ${safeEndpoint(url)} serves the streaming /v1/messages protocol.`,
          };
          return;
        }
        const type = typeof payload.type === "string" ? payload.type : event.event;

        if (type === "error") {
          const detail = typeof payload.error?.message === "string" ? payload.error.message : "unknown stream error";
          yield {
            type: "error",
            message: `Anthropic stream returned an error: ${redactSecrets(detail, [this.options.apiKey])}`,
          };
          return;
        }
        if (type === "content_block_start") {
          if (payload.content_block?.type === "tool_use") {
            const index = typeof payload.index === "number" ? payload.index : 0;
            const id = typeof payload.content_block.id === "string" ? payload.content_block.id : "";
            const name = typeof payload.content_block.name === "string" ? payload.content_block.name : "";
            blocks.set(index, { type: "tool_use", id, name, initial: payload.content_block.input, partial: "" });
          }
          continue;
        }
        if (type === "content_block_delta") {
          if (payload.delta?.type === "text_delta" && typeof payload.delta.text === "string") {
            yield { type: "text_delta", text: payload.delta.text };
          }
          if (payload.delta?.type === "input_json_delta" && typeof payload.delta.partial_json === "string") {
            const index = typeof payload.index === "number" ? payload.index : 0;
            const block = blocks.get(index);
            if (block !== undefined) block.partial += payload.delta.partial_json;
          }
          continue;
        }
        if (type === "content_block_stop") {
          const index = typeof payload.index === "number" ? payload.index : 0;
          const block = blocks.get(index);
          if (block !== undefined) {
            const parsed = parseToolInput(block);
            if (!parsed.ok) {
              yield { type: "error", message: parsed.message };
              return;
            }
            toolCalls.push({ id: block.id === "" ? `toolu_${index}` : block.id, name: block.name, args: parsed.args });
            blocks.delete(index);
          }
          continue;
        }
        if (type === "message_delta" && typeof payload.delta?.stop_reason === "string") {
          stopReason = payload.delta.stop_reason;
          continue;
        }
        if (type === "message_stop") break;
      }

      for (const [index, block] of [...blocks.entries()].sort(([a], [b]) => a - b)) {
        const parsed = parseToolInput(block);
        if (!parsed.ok) {
          yield { type: "error", message: parsed.message };
          return;
        }
        toolCalls.push({ id: block.id === "" ? `toolu_${index}` : block.id, name: block.name, args: parsed.args });
      }

      for (const call of toolCalls) {
        yield { type: "tool_call", id: call.id, name: call.name, args: call.args };
      }
      const stop =
        stopReason === "tool_use" || toolCalls.length > 0
          ? "tool_calls"
          : stopReason === "max_tokens"
            ? "max_tokens"
            : "end";
      yield { type: "done", stop };
    } catch (error) {
      if (req.signal.aborted) throw new ProviderAbortError();
      if (stream.timedOut()) {
        yield {
          type: "error",
          message: `Anthropic endpoint timed out after ${this.options.timeoutMs}ms while streaming; retry or check the endpoint.`,
        };
        return;
      }
      if (error instanceof ProviderAbortError) throw error;
      yield {
        type: "error",
        message: `Anthropic stream ended unexpectedly: ${redactSecrets(error instanceof Error ? error.message : String(error), [this.options.apiKey])}`,
      };
    } finally {
      stream.cleanup();
    }
  }
}

function anthropicEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
  return `${trimmed}/v1/messages`;
}

function anthropicBody(req: ProviderRequest, model: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    stream: true,
    messages: anthropicMessages(req.messages),
  };
  if (req.system.length > 0) body.system = req.system;
  if (req.tools.length > 0) {
    body.tools = req.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }
  return body;
}

function anthropicMessages(messages: Message[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      appendUserText(out, message.content);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: AnthropicBlock[] = [];
      if (message.content.length > 0) blocks.push({ type: "text", text: message.content });
      for (const call of message.tool_calls ?? []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: toolInput(call.args, call.name) });
      }
      if (blocks.length > 0) out.push({ role: "assistant", content: blocks });
      continue;
    }
    if (message.role === "tool") {
      if (message.tool_call_id === undefined || message.tool_call_id === "") {
        throw new Error("tool result message is missing tool_call_id");
      }
      const block: AnthropicBlock = { type: "tool_result", tool_use_id: message.tool_call_id, content: message.content };
      const last = out[out.length - 1];
      if (last?.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    }
  }
  return out;
}

function appendUserText(out: AnthropicMessage[], text: string): void {
  if (text.length === 0) return;
  const last = out[out.length - 1];
  if (last?.role === "user") {
    if (typeof last.content === "string") {
      last.content = [
        { type: "text", text: last.content },
        { type: "text", text },
      ];
    } else {
      last.content.push({ type: "text", text });
    }
    return;
  }
  out.push({ role: "user", content: text });
}

function toolInput(args: unknown, name: string): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args === "object" && !Array.isArray(args)) return args as Record<string, unknown>;
  if (typeof args === "string") {
    try {
      const parsed: unknown = JSON.parse(args);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Fall through to the instruction below.
    }
  }
  throw new Error(`tool call ${name} args must be a JSON object`);
}

function parseToolInput(block: ToolBlock): { ok: true; args: unknown } | { ok: false; message: string } {
  if (block.name === "") return { ok: false, message: "Anthropic endpoint streamed a tool call without a name." };
  if (block.partial.trim() === "") return { ok: true, args: block.initial ?? {} };
  try {
    return { ok: true, args: JSON.parse(block.partial) };
  } catch {
    return {
      ok: false,
      message: `Anthropic endpoint streamed invalid JSON arguments for tool ${block.name}; retry or use a model that emits tool calls correctly.`,
    };
  }
}
