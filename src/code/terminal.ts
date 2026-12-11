export type UiState = "IDLE" | "STREAM" | "TOOL" | "ASK" | "GATE REFUSED" | "BUDGET EXHAUSTED";

export interface TerminalOptions {
  color: boolean;
  rows?: number;
  cols?: number;
  out?: NodeJS.WriteStream;
}

const ESC = "\x1b[";

export class Terminal {
  readonly rows: number;
  readonly cols: number;
  readonly color: boolean;
  private readonly out: NodeJS.WriteStream;
  private active = false;
  private state: UiState = "IDLE";
  private statusFields: string[] = [];
  private promptText = "> ";
  private input = "";
  private cursor = 0;
  private locked: string | null = null;

  constructor(options: TerminalOptions) {
    this.color = options.color;
    this.rows = Math.max(9, options.rows ?? process.stdout.rows ?? 24);
    this.cols = Math.max(40, options.cols ?? process.stdout.columns ?? 80);
    this.out = options.out ?? process.stdout;
  }

  paint(code: string, text: string): string {
    return this.color ? `${ESC}${code}m${text}${ESC}0m` : text;
  }

  start(header: string[]): void {
    if (this.active) return;
    this.active = true;
    this.write(`${ESC}1;${this.rows - 2}r`);
    this.clearFooter();
    for (const line of header) this.transcriptLine(line);
    this.renderFooter();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.write(`${ESC}r`);
    this.write(`${ESC}${this.rows - 1};1H${ESC}2K${ESC}${this.rows};1H${ESC}2K`);
    this.out.write("\x1b[?25h");
  }

  setState(state: UiState, status: string[]): void {
    this.state = state;
    this.statusFields = status;
    if (this.active) this.renderFooter();
  }

  setInput(input: string, cursor: number): void {
    this.input = input;
    this.cursor = cursor;
    this.renderFooter();
  }

  lock(prompt: string): void {
    this.locked = prompt;
    this.renderFooter();
  }

  unlock(): void {
    this.locked = null;
    this.renderFooter();
  }

  transcript(text: string): void {
    for (const line of text.split("\n")) this.transcriptLine(line);
    this.renderFooter();
  }

  private badgeColor(): string {
    switch (this.state) {
      case "GATE REFUSED":
        return "1;31;7";
      case "ASK":
        return "1;33";
      case "BUDGET EXHAUSTED":
        return "1;31";
      case "STREAM":
        return "1;36";
      case "TOOL":
        return "90";
      default:
        return "1;36";
    }
  }

  private statusLine(): string {
    const plain = truncate([`[${this.state}]`, ...this.statusFields].join(" | ").replace("] | ", "] "), this.cols);
    return this.paint(this.badgeColor(), plain);
  }

  private footerPrompt(): string {
    if (this.locked !== null) return this.color ? this.paint("90", this.locked) : this.locked;
    return `${this.paint("1;36", ">")} ${this.input}`;
  }

  private clearFooter(): void {
    this.write(`${ESC}${this.rows - 1};1H${ESC}2K${ESC}${this.rows};1H${ESC}2K`);
  }

  renderFooter(): void {
    if (!this.active) return;
    const status = this.statusLine();
    this.write(`${ESC}${this.rows - 1};1H${ESC}2K`);
    this.write(this.color ? `${ESC}7m${pad(status, this.cols)}${ESC}0m` : status);
    this.write(`${ESC}${this.rows};1H${ESC}2K`);
    this.write(this.footerPrompt());
    if (this.locked === null) {
      const column = Math.min(this.cols, 3 + this.cursor);
      this.write(`${ESC}${this.rows};${column}H${ESC}?25h`);
    } else {
      this.write(`${ESC}?25l`);
    }
  }

  private transcriptLine(text: string): void {
    const width = Math.max(20, this.cols - 2);
    const plain = this.color ? text : text;
    const chunks = wrap(plain, width);
    for (const chunk of chunks) {
      this.write(`${ESC}${this.rows - 2};1H${ESC}2K${chunk}`);
      this.write("\n");
    }
  }

  private write(text: string): void {
    this.out.write(text);
  }
}

function wrap(text: string, width: number): string[] {
  if (text.length === 0) return [""];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > width) {
    chunks.push(`${remaining.slice(0, width - 1)}\\`);
    remaining = remaining.slice(width - 1);
  }
  chunks.push(remaining);
  return chunks;
}

function truncate(text: string, width: number): string {
  return text.length <= width ? text : text.slice(0, Math.max(1, width - 1));
}

function pad(text: string, width: number): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (plain.length >= width) return text;
  return text + " ".repeat(width - plain.length);
}

export type Key =
  | { type: "char"; value: string }
  | { type: "enter" }
  | { type: "backspace" }
  | { type: "delete" }
  | { type: "left" }
  | { type: "right" }
  | { type: "home" }
  | { type: "end" }
  | { type: "ctrl_a" }
  | { type: "ctrl_e" }
  | { type: "ctrl_u" }
  | { type: "ctrl_w" }
  | { type: "ctrl_c" }
  | { type: "escape" }
  | { type: "other" };

export function decodeKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  let index = 0;
  while (index < chunk.length) {
    const char = chunk[index] as string;
    if (char === "\x1b") {
      if (chunk.startsWith("\x1b[A", index)) { keys.push({ type: "other" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[B", index)) { keys.push({ type: "other" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[C", index)) { keys.push({ type: "right" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[D", index)) { keys.push({ type: "left" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[H", index) || chunk.startsWith("\x1b[1~", index)) { keys.push({ type: "home" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[F", index) || chunk.startsWith("\x1b[4~", index)) { keys.push({ type: "end" }); index += 3; continue; }
      if (chunk.startsWith("\x1b[3~", index)) { keys.push({ type: "delete" }); index += 4; continue; }
      keys.push({ type: "escape" });
      index += 1;
      continue;
    }
    index += 1;
    if (char === "\r" || char === "\n") keys.push({ type: "enter" });
    else if (char === "\x7f" || char === "\b") keys.push({ type: "backspace" });
    else if (char === "\x03") keys.push({ type: "ctrl_c" });
    else if (char === "\x01") keys.push({ type: "ctrl_a" });
    else if (char === "\x05") keys.push({ type: "ctrl_e" });
    else if (char === "\x15") keys.push({ type: "ctrl_u" });
    else if (char === "\x17") keys.push({ type: "ctrl_w" });
    else if (char >= " ") keys.push({ type: "char", value: char });
    else keys.push({ type: "other" });
  }
  return keys;
}

export type AskUserAction =
  | { type: "answer"; value: string }
  | { type: "deny"; value: string }
  | { type: "edit"; buffer: string; cursor: number };

export function askUserKeyAction(key: Key, buffer: string, cursor: number): AskUserAction | null {
  if (key.type === "escape") return { type: "deny", value: "[denied] ask_user: user_denied (Esc)" };
  if (key.type === "ctrl_c") return { type: "deny", value: "[denied] ask_user: user_denied (Ctrl-C)" };
  if (key.type === "enter") return { type: "answer", value: buffer };
  if (key.type === "backspace" && cursor > 0) return { type: "edit", buffer: buffer.slice(0, cursor - 1) + buffer.slice(cursor), cursor: cursor - 1 };
  if (key.type === "delete" && cursor < buffer.length) return { type: "edit", buffer: buffer.slice(0, cursor) + buffer.slice(cursor + 1), cursor };
  if (key.type === "left" && cursor > 0) return { type: "edit", buffer, cursor: cursor - 1 };
  if (key.type === "right" && cursor < buffer.length) return { type: "edit", buffer, cursor: cursor + 1 };
  if (key.type === "home" || key.type === "ctrl_a") return { type: "edit", buffer, cursor: 0 };
  if (key.type === "end" || key.type === "ctrl_e") return { type: "edit", buffer, cursor: buffer.length };
  if (key.type === "ctrl_u") return { type: "edit", buffer: buffer.slice(cursor), cursor: 0 };
  if (key.type === "ctrl_w") {
    const before = buffer.slice(0, cursor).replace(/\s*\S+\s*$/, "");
    return { type: "edit", buffer: before + buffer.slice(cursor), cursor: before.length };
  }
  if (key.type === "char") return { type: "edit", buffer: buffer.slice(0, cursor) + key.value + buffer.slice(cursor), cursor: cursor + 1 };
  return null;
}

export class KeyPump {
  private handler: ((key: Key) => void) | null = null;
  private started = false;
  private buffer: Key[] = [];

  constructor(private readonly stdin: NodeJS.ReadStream = process.stdin) {}

  start(handler: (key: Key) => void): void {
    this.handler = handler;
    if (this.started) return;
    this.started = true;
    this.stdin.setRawMode?.(true);
    this.stdin.resume();
    this.stdin.on("data", (data: Buffer | string) => {
      for (const key of decodeKeys(data.toString())) {
        if (this.handler === null) this.buffer.push(key);
        else this.handler(key);
      }
    });
  }

  setHandler(handler: (key: Key) => void): void {
    this.handler = handler;
    const buffered = this.buffer;
    this.buffer = [];
    for (const key of buffered) handler(key);
  }

  stop(): void {
    this.started = false;
    this.handler = null;
    this.stdin.setRawMode?.(false);
    this.stdin.pause();
  }
}
