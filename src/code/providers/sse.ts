export interface SseEvent {
  event: string | null;
  data: string;
}

export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | null = null;
  let data: string[] = [];

  const consume = (line: string): SseEvent | null => {
    if (line === "") {
      if (data.length === 0) {
        event = null;
        return null;
      }
      const next = { event, data: data.join("\n") };
      event = null;
      data = [];
      return next;
    }
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") data.push(value);
    return null;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        const chunk = consume(line);
        if (chunk !== null) yield chunk;
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const chunk = consume(buffer.replace(/\r$/, ""));
      if (chunk !== null) yield chunk;
    }
    if (data.length > 0) {
      yield { event, data: data.join("\n") };
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The connection is already gone; there is nothing to close.
    }
  }
}
