export type ModelEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "done"; stop: "end" | "tool_calls" | "max_tokens" }
  | { type: "error"; message: string };

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface Message {
  role: "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  signal: AbortSignal;
}

export interface Provider {
  id: string;
  stream(req: ProviderRequest): AsyncIterable<ModelEvent>;
}

export class ProviderConfigError extends Error {
  constructor(
    readonly code: "provider.missing_key" | "provider.invalid_key" | "provider.base_url" | "provider.unknown",
    message: string,
  ) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

export class ProviderAbortError extends Error {
  constructor() {
    super("provider request aborted");
    this.name = "AbortError";
  }
}
