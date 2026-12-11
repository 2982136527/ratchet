import { afterAll, expect, test } from "bun:test";
import { defaultCodeConfig, type CodeConfig } from "../src/config";
import { ProviderConfigError, type ModelEvent, type ProviderRequest } from "../src/code/provider";
import { createProvider } from "../src/code/providers";

const servers: Array<{ stop: (force?: boolean) => void }> = [];

afterAll(() => {
  for (const server of servers) server.stop(true);
});

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function sseResponse(events: Array<{ event?: string; data: string }>, split = false): Response {
  const text = events
    .map((event) => `${event.event === undefined ? "" : `event: ${event.event}\n`}data: ${event.data}\n\n`)
    .join("");
  const bytes = new TextEncoder().encode(text);
  const chunks = split ? [bytes.slice(0, 7), bytes.slice(7, 31), bytes.slice(31)] : [bytes];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function startServer(
  capture: (value: Captured) => void,
  handler: (request: Request) => Response | Promise<Response>,
): string {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      capture({ url: request.url, headers: request.headers, body });
      return handler(request);
    },
  });
  servers.push(server);
  return server.url.toString();
}

function code(overrides: Partial<CodeConfig> = {}): CodeConfig {
  return { ...defaultCodeConfig(), ...overrides };
}

function request(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    system: "You are a careful coding agent.",
    messages: [{ role: "user", content: "say hi" }],
    tools: [
      {
        name: "read",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    ],
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function errorMessage(events: ModelEvent[]): string {
  const event = events.find((item) => item.type === "error");
  if (event?.type !== "error") throw new Error("expected an error event");
  return event.message;
}

test("openai-compatible streams text and assembles streaming tool calls", async () => {
  let captured: Captured | undefined;
  const baseUrl = startServer(
    (value) => {
      captured = value;
    },
    () =>
      sseResponse(
        [
          { data: JSON.stringify({ choices: [{ delta: { content: "Hel" } }] }) },
          { data: JSON.stringify({ choices: [{ delta: { content: "lo" } }] }) },
          {
            data: JSON.stringify({
              choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read", arguments: '{"path":' } }] } }],
            }),
          },
          {
            data: JSON.stringify({
              choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] }, finish_reason: "tool_calls" }],
            }),
          },
          { data: "[DONE]" },
        ],
        true,
      ),
  );
  const provider = createProvider(code({ base_url: `${baseUrl}v1` }), {
    env: { OPENAI_API_KEY: "test-key" },
  });

  const events = await collect(
    provider.stream(
      request({
        messages: [
          { role: "user", content: "say hi" },
          { role: "assistant", content: "calling", tool_calls: [{ id: "call_0", name: "read", args: { path: "a.ts" } }] },
          { role: "tool", content: "file contents", tool_call_id: "call_0" },
        ],
      }),
    ),
  );

  expect(provider.id).toBe("openai-compatible");
  expect(events).toEqual([
    { type: "text_delta", text: "Hel" },
    { type: "text_delta", text: "lo" },
    { type: "tool_call", id: "call_1", name: "read", args: { path: "a.ts" } },
    { type: "done", stop: "tool_calls" },
  ]);

  expect(captured?.url).toContain("/v1/chat/completions");
  expect(captured?.headers.get("authorization")).toBe("Bearer test-key");
  expect(captured?.body.stream).toBe(true);
  expect(captured?.body.model).toBe("gpt-4.1-mini");
  expect(captured?.body.tools).toEqual([
    {
      type: "function",
      function: {
        name: "read",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ]);
  const messages = captured?.body.messages as Array<Record<string, unknown>>;
  expect(messages[0]).toEqual({ role: "system", content: "You are a careful coding agent." });
  expect(messages[1]).toEqual({ role: "user", content: "say hi" });
  expect(messages[2]).toEqual({
    role: "assistant",
    content: "calling",
    tool_calls: [{ id: "call_0", type: "function", function: { name: "read", arguments: '{"path":"a.ts"}' } }],
  });
  expect(messages[3]).toEqual({ role: "tool", tool_call_id: "call_0", content: "file contents" });
});

test("anthropic streams text and tool use, and maps tool results back into messages", async () => {
  let captured: Captured | undefined;
  const baseUrl = startServer(
    (value) => {
      captured = value;
    },
    () =>
      sseResponse([
        { event: "message_start", data: JSON.stringify({ type: "message_start" }) },
        { event: "content_block_start", data: JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) },
        { event: "content_block_delta", data: JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }) },
        { event: "content_block_stop", data: JSON.stringify({ type: "content_block_stop", index: 0 }) },
        {
          event: "content_block_start",
          data: JSON.stringify({
            type: "content_block_start",
            index: 1,
            content_block: { type: "tool_use", id: "toolu_1", name: "read", input: {} },
          }),
        },
        {
          event: "content_block_delta",
          data: JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":' } }),
        },
        {
          event: "content_block_delta",
          data: JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"a.ts"}' } }),
        },
        { event: "content_block_stop", data: JSON.stringify({ type: "content_block_stop", index: 1 }) },
        { event: "message_delta", data: JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" } }) },
        { event: "message_stop", data: JSON.stringify({ type: "message_stop" }) },
      ]),
  );
  const provider = createProvider(code({ provider: "anthropic", base_url: baseUrl }), {
    env: { ANTHROPIC_API_KEY: "test-key" },
  });

  const events = await collect(
    provider.stream(
      request({
        messages: [
          { role: "user", content: "read a.ts" },
          { role: "assistant", content: "", tool_calls: [{ id: "toolu_0", name: "read", args: { path: "a.ts" } }] },
          { role: "tool", content: "file contents", tool_call_id: "toolu_0" },
          { role: "user", content: "now summarize" },
        ],
      }),
    ),
  );

  expect(provider.id).toBe("anthropic");
  expect(events).toEqual([
    { type: "text_delta", text: "Hi" },
    { type: "tool_call", id: "toolu_1", name: "read", args: { path: "a.ts" } },
    { type: "done", stop: "tool_calls" },
  ]);

  expect(captured?.url).toContain("/v1/messages");
  expect(captured?.headers.get("x-api-key")).toBe("test-key");
  expect(captured?.headers.get("anthropic-version")).toBe("2023-06-01");
  expect(captured?.body.model).toBe("gpt-4.1-mini");
  expect(captured?.body.max_tokens).toBe(8192);
  expect(captured?.body.system).toBe("You are a careful coding agent.");
  const bodyMessages = captured?.body.messages as Array<{ role: string; content: unknown }>;
  expect(bodyMessages[1]).toEqual({
    role: "assistant",
    content: [{ type: "tool_use", id: "toolu_0", name: "read", input: { path: "a.ts" } }],
  });
  expect(bodyMessages[2]).toEqual({
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "toolu_0", content: "file contents" },
      { type: "text", text: "now summarize" },
    ],
  });
  expect(captured?.body.tools).toEqual([
    {
      name: "read",
      description: "Read a file",
      input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  ]);
});

test("a missing key fails before any fetch with the exact export line", () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response("");
  }) as unknown as typeof fetch;

  expect(() => createProvider(defaultCodeConfig(), { env: {}, fetchImpl })).toThrow(ProviderConfigError);
  expect(() => createProvider(defaultCodeConfig(), { env: {}, fetchImpl })).toThrow(
    "export OPENAI_API_KEY=<your-key>",
  );
  expect(() =>
    createProvider(code({ provider: "anthropic" }), {
      env: {},
      fetchImpl,
    }),
  ).toThrow("export ANTHROPIC_API_KEY=<your-key>");
  expect(called).toBe(false);
});

test("a malformed key is rejected without echoing it", () => {
  let message = "";
  try {
    createProvider(defaultCodeConfig(), { env: { OPENAI_API_KEY: "bad\nkey" } });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toContain("OPENAI_API_KEY contains whitespace or control characters");
  expect(message).toContain("export OPENAI_API_KEY=<your-key>");
  expect(message).not.toContain("bad\nkey");
});

test("401, 403, 404, 429, and 5xx map to distinct repair instructions", async () => {
  const cases: Array<{ status: number; expected: string[] }> = [
    { status: 401, expected: ["HTTP 401", "export OPENAI_API_KEY=<your-key>"] },
    { status: 403, expected: ["HTTP 403", "allowed to use model"] },
    { status: 404, expected: ["HTTP 404", "code.base_url", "code.model"] },
    { status: 429, expected: ["HTTP 429", "Retry after 3s"] },
    { status: 503, expected: ["HTTP 503", "retry later"] },
  ];

  for (const item of cases) {
    const fetchImpl = (async () =>
      new Response("provider error", {
        status: item.status,
        headers: item.status === 429 ? { "retry-after": "3" } : undefined,
      })) as unknown as typeof fetch;
    const provider = createProvider(defaultCodeConfig(), {
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl,
    });
    const events = await collect(provider.stream(request()));
    const message = errorMessage(events);
    for (const expected of item.expected) expect(message).toContain(expected);
    expect(message).not.toContain("test-key");
  }
});

test("network, timeout, and caller abort are distinguishable", async () => {
  const networkFetch = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  const networkProvider = createProvider(defaultCodeConfig(), {
    env: { OPENAI_API_KEY: "test-key" },
    fetchImpl: networkFetch,
  });
  expect(errorMessage(await collect(networkProvider.stream(request())))).toContain("network request failed");

  const timeoutFetch = ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    })) as unknown as typeof fetch;
  const timeoutProvider = createProvider(defaultCodeConfig(), {
    env: { OPENAI_API_KEY: "test-key" },
    fetchImpl: timeoutFetch,
    timeoutMs: 25,
  });
  expect(errorMessage(await collect(timeoutProvider.stream(request())))).toContain("timed out after 25ms");

  const controller = new AbortController();
  controller.abort();
  let called = false;
  const abortProvider = createProvider(defaultCodeConfig(), {
    env: { OPENAI_API_KEY: "test-key" },
    fetchImpl: (async () => {
      called = true;
      return new Response("");
    }) as unknown as typeof fetch,
  });
  await expect(collect(abortProvider.stream(request({ signal: controller.signal })))).rejects.toThrow("provider request aborted");
  expect(called).toBe(false);
});

test("OPENAI_BASE_URL overrides code.base_url", async () => {
  let captured: Captured | undefined;
  const baseUrl = startServer(
    (value) => {
      captured = value;
    },
    () => sseResponse([{ data: "[DONE]" }]),
  );
  const provider = createProvider(code({ base_url: "http://127.0.0.1:1/v1" }), {
    env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: `${baseUrl}v1` },
  });
  await collect(provider.stream(request()));
  expect(captured?.url).toContain("/v1/chat/completions");
});
