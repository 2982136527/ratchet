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

export const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1";
export const OPENAI_DEFAULT_TIMEOUT_MS = 120_000;

export interface OpenAIProviderOptions {
  apiKey: string;
  model: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}

interface OpenAiToolDelta {
  index?: unknown;
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

interface OpenAiPayload {
  choices?: Array<{
    delta?: { content?: unknown; tool_calls?: OpenAiToolDelta[] };
    finish_reason?: unknown;
  }>;
  error?: { message?: unknown };
}

interface ToolAccumulator {
  id: string;
  name: string;
  args: string;
}

export class OpenAICompatibleProvider implements Provider {
  readonly id = "openai-compatible";
  private readonly options: OpenAIProviderOptions;

  constructor(options: OpenAIProviderOptions) {
    this.options = options;
  }

  async *stream(req: ProviderRequest): AsyncGenerator<ModelEvent> {
    const url = openAiEndpoint(this.options.baseUrl);
    const body = openAiBody(req, this.options.model);
    let stream: PostStreamResult;
    try {
      stream = await postStream({
        url,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body,
        signal: req.signal,
        fetchImpl: this.options.fetchImpl,
        timeoutMs: this.options.timeoutMs,
        providerLabel: "OpenAI-compatible endpoint",
      });
    } catch (error) {
      if (error instanceof ProviderAbortError) throw error;
      if (error instanceof ProviderHttpError) {
        yield {
          type: "error",
          message: httpErrorMessage(
            "OpenAI-compatible endpoint",
            "OPENAI_API_KEY",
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

    const toolCalls = new Map<number, ToolAccumulator>();
    let finishReason: string | null = null;
    try {
      for await (const event of parseSse(stream.body)) {
        if (event.data === "") continue;
        if (event.data.trim() === "[DONE]") break;

        let payload: OpenAiPayload;
        try {
          payload = JSON.parse(event.data) as OpenAiPayload;
        } catch {
          yield {
            type: "error",
            message: `OpenAI-compatible endpoint sent a non-JSON stream event; check that ${safeEndpoint(url)} serves the streaming /chat/completions protocol.`,
          };
          return;
        }

        if (payload.error?.message !== undefined) {
          const detail = typeof payload.error.message === "string" ? payload.error.message : "unknown stream error";
          yield {
            type: "error",
            message: `OpenAI-compatible endpoint returned a stream error: ${redactSecrets(detail, [this.options.apiKey])}`,
          };
          return;
        }

        const choice = payload.choices?.[0];
        if (choice === undefined) continue;
        const content = choice.delta?.content;
        if (typeof content === "string" && content.length > 0) {
          yield { type: "text_delta", text: content };
        }
        for (const delta of choice.delta?.tool_calls ?? []) {
          const index = typeof delta.index === "number" ? delta.index : 0;
          let accumulator = toolCalls.get(index);
          if (accumulator === undefined) {
            accumulator = { id: "", name: "", args: "" };
            toolCalls.set(index, accumulator);
          }
          if (typeof delta.id === "string" && accumulator.id === "") accumulator.id = delta.id;
          if (typeof delta.function?.name === "string" && accumulator.name === "") accumulator.name = delta.function.name;
          if (typeof delta.function?.arguments === "string") accumulator.args += delta.function.arguments;
        }
        if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
      }

      for (const [index, call] of [...toolCalls.entries()].sort(([a], [b]) => a - b)) {
        if (call.name === "") {
          yield { type: "error", message: `OpenAI-compatible endpoint streamed tool call ${index} without a name.` };
          return;
        }
        let args: unknown;
        try {
          args = call.args.trim() === "" ? {} : JSON.parse(call.args);
        } catch {
          yield {
            type: "error",
            message: `OpenAI-compatible endpoint streamed invalid JSON arguments for tool ${call.name}; retry or use a model that emits tool calls correctly.`,
          };
          return;
        }
        yield { type: "tool_call", id: call.id === "" ? `call_${index}` : call.id, name: call.name, args };
      }

      const stop =
        toolCalls.size > 0 || finishReason === "tool_calls"
          ? "tool_calls"
          : finishReason === "length"
            ? "max_tokens"
            : "end";
      yield { type: "done", stop };
    } catch (error) {
      if (req.signal.aborted) throw new ProviderAbortError();
      if (stream.timedOut()) {
        yield {
          type: "error",
          message: `OpenAI-compatible endpoint timed out after ${this.options.timeoutMs}ms while streaming; retry or check the endpoint.`,
        };
        return;
      }
      if (error instanceof ProviderAbortError) throw error;
      yield {
        type: "error",
        message: `OpenAI-compatible stream ended unexpectedly: ${redactSecrets(error instanceof Error ? error.message : String(error), [this.options.apiKey])}`,
      };
    } finally {
      stream.cleanup();
    }
  }
}

function openAiEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

function openAiBody(req: ProviderRequest, model: string): Record<string, unknown> {
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: req.system }];
  for (const message of req.messages) {
    messages.push(openAiMessage(message));
  }
  const body: Record<string, unknown> = {
    model,
    stream: true,
    messages,
  };
  if (req.tools.length > 0) {
    body.tools = req.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    body.tool_choice = "auto";
  }
  return body;
}

function openAiMessage(message: Message): Record<string, unknown> {
  if (message.role === "tool") {
    if (message.tool_call_id === undefined || message.tool_call_id === "") {
      throw new Error("tool result message is missing tool_call_id");
    }
    return { role: "tool", tool_call_id: message.tool_call_id, content: message.content };
  }
  if (message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0) {
    return {
      role: "assistant",
      content: message.content.length === 0 ? null : message.content,
      tool_calls: message.tool_calls?.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}
