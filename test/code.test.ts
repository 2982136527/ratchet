import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCodeConfig, type CodeConfig } from "../src/config";
import { buildBrief, BRIEF_MAX_BYTES } from "../src/code/brief";
import { loadConfig } from "../src/config";
import { matchGatedCommand } from "../src/code/gate";
import { runLoop } from "../src/code/loop";
import { FakeProvider } from "../src/code/fake";
import type { Message } from "../src/code/provider";
import { compactMessages, estimateTokens, loadSession } from "../src/code/session";
import { askUserKeyAction, decodeKeys } from "../src/code/terminal";
import { exitForLoop } from "../src/code/exit";
import { globToRegExp, runTool, TOOL_SPECS, type ToolRuntime } from "../src/code/tools";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const worktree = join(import.meta.dir, "..");
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: {
      ...process.env,
      RATCHET_USER: "alice",
      RATCHET_NO_KEYRING: "1",
      NO_COLOR: "1",
      RATCHET_CODE_PROVIDER: "fake",
      RATCHET_GITHUB_TOKEN: "",
      GH_TOKEN: "",
      GITHUB_TOKEN: "",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function fixture(): string {
  const repo = temp("ratchet-code-");
  Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: repo });
  const init = run(["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice"], repo);
  expect(init.exitCode).toBe(0);
  writeFileSync(join(repo, "src.ts"), "export const value = 1;\n");
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", "init"], cwd: repo });
  return repo;
}

function script(events: unknown[]): string {
  const path = join(temp("ratchet-code-script-"), "script.json");
  writeFileSync(path, JSON.stringify(events));
  return path;
}

function allowConfig(repo: string, overrides: Partial<CodeConfig["permissions"]> = {}): void {
  const path = join(repo, "ratchet.yaml");
  let text = readFileSync(path, "utf8");
  for (const [tool, value] of Object.entries(overrides)) {
    text = text.replace(new RegExp(`${tool}: (allow|ask|deny)`), `${tool}: ${value}`);
  }
  writeFileSync(path, text);
}

function lastSession(repo: string) {
  const dir = join(repo, ".ratchet/local/sessions");
  const files = Bun.spawnSync({ cmd: ["ls", dir] }).stdout.toString().trim().split("\n").filter(Boolean).sort();
  return join(dir, files[files.length - 1] as string);
}

describe("gated command interception", () => {
  test("matches release actions at command boundaries", () => {
    expect(matchGatedCommand("npm publish --access public", defaultCodeConfig().gated_commands)).toBe("npm publish");
    expect(matchGatedCommand("git fetch && git tag v1.2.3", defaultCodeConfig().gated_commands)).toBe("git tag");
    expect(matchGatedCommand("echo notnpm publish", defaultCodeConfig().gated_commands)).toBeNull();
    expect(matchGatedCommand("echo 'git tag'", defaultCodeConfig().gated_commands)).toBeNull();
  });

  test("a fake model asks for npm publish; the gate refuses before bash runs", () => {
    const repo = fixture();
    const fake = script([
      [{ type: "tool_call", id: "c1", name: "bash", args: { command: "npm publish && touch sentinel-published" } }, { type: "done", stop: "tool_calls" }],
      [{ type: "text_delta", text: "blocked" }, { type: "done", stop: "end" }],
    ]);
    const result = run(["code", "--print", "publish it"], repo, { RATCHET_FAKE_SCRIPT: fake });
    const stderr = result.stderr.toString();
    expect(result.exitCode).toBe(7);
    expect(stderr).toContain("GATE REFUSED");
    expect(stderr).toContain("BLOCKED : npm publish && touch sentinel-published");
    expect(stderr).toContain("MISSING EVIDENCE");
    expect(Bun.spawnSync({ cmd: ["test", "-e", join(repo, "sentinel-published")] }).exitCode).not.toBe(0);
    const session = readFileSync(lastSession(repo), "utf8");
    expect(session).toContain("GATED COMMAND REFUSED");
    expect(session).toContain("The command did not run");
    const toolMessage = session.split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line)).find((record) => record.type === "message" && record.message.role === "tool");
    expect(toolMessage?.message.content).toContain("GATED COMMAND REFUSED");
    expect(toolMessage?.message.content).not.toContain("exit 0");
  });

  test("glob patterns match top-level and nested files", () => {
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/deep/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/a.md")).toBe(false);
    expect(globToRegExp("**/*.md").test("README.md")).toBe(true);
  });

  test("a green gate lets the command proceed", async () => {
    const root = temp("ratchet-code-green-");
    let asked = 0;
    const runtime: ToolRuntime = {
      root,
      repo: "acme/app",
      defaultBranch: "main",
      config: { ...defaultCodeConfig(), gated_commands: ["echo gated"] },
      sessionId: "s1",
      permission: { permissions: { ...defaultCodeConfig().permissions, bash: "ask" }, interactive: true, ask: async () => { asked += 1; return "deny"; } },
      sessionAllowed: new Set(),
      askUser: async () => "",
      gate: async () => ({ exit_code: 0, output: "", head: "a".repeat(40) }),
      note: async () => ({ ok: true, text: "" }),
    };
    const outcome = await runTool({ id: "c1", name: "bash", args: { command: "echo gated && touch sentinel-ran" } }, runtime);
    expect(outcome.gate).toBe("passed");
    expect(asked).toBe(0);
    expect(Bun.spawnSync({ cmd: ["test", "-e", join(root, "sentinel-ran")] }).exitCode).toBe(0);

    const refused = await runTool({ id: "c2", name: "bash", args: { command: "echo gated && touch sentinel-refused" } }, {
      ...runtime,
      gate: async () => ({ exit_code: 4, output: "x No passing CI workflow run", head: "b".repeat(40) }),
    });
    expect(refused.gate).toBe("refused");
    expect(refused.content).toContain("MISSING EVIDENCE");
    expect(Bun.spawnSync({ cmd: ["test", "-e", join(root, "sentinel-refused")] }).exitCode).not.toBe(0);
  });
});

describe("exit codes", () => {
  test("gated refusal is 7, user interrupt is 130, and runtime errors stay 1", () => {
    expect(exitForLoop("end", false, false)).toBe(0);
    expect(exitForLoop("end", false, true)).toBe(7);
    expect(exitForLoop("aborted", false, true)).toBe(130);
    expect(exitForLoop("error", false, false)).toBe(1);
    expect(exitForLoop("max_turns", false, false)).toBe(1);
    expect(exitForLoop("end", true, false)).toBe(2);
  });
});

describe("permissions", () => {
  test("--print fails closed on ask and never runs the command", () => {
    const repo = fixture();
    const fake = script([
      [{ type: "tool_call", id: "c1", name: "bash", args: { command: "touch denied-by-policy" } }, { type: "done", stop: "tool_calls" }],
      [{ type: "text_delta", text: "denied" }, { type: "done", stop: "end" }],
    ]);
    const result = run(["code", "--print", "touch it"], repo, { RATCHET_FAKE_SCRIPT: fake });
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain("[denied] bash requires interactive approval or ratchet.yaml allow");
    expect(Bun.spawnSync({ cmd: ["test", "-e", join(repo, "denied-by-policy")] }).exitCode).not.toBe(0);
  });

  test("deny policy never calls the ask callback", async () => {
    const root = temp("ratchet-code-deny-");
    let asked = 0;
    const outcome = await runTool({ id: "c1", name: "bash", args: { command: "echo hi" } }, {
      root,
      repo: "acme/app",
      defaultBranch: "main",
      config: defaultCodeConfig(),
      sessionId: "s1",
      permission: { permissions: { ...defaultCodeConfig().permissions, bash: "deny" }, interactive: true, ask: async () => { asked += 1; return "once"; } },
      sessionAllowed: new Set(),
      askUser: async () => "",
      gate: async () => ({ exit_code: 0, output: "", head: "" }),
      note: async () => ({ ok: true, text: "" }),
    });
    expect(asked).toBe(0);
    expect(outcome.content).toContain("set to deny");
  });
});

describe("note", () => {
  test("rejects command-only evidence because it is self-reported", () => {
    const repo = fixture();
    const fake = script([
      [{
        type: "tool_call",
        id: "c1",
        name: "note",
        args: { statement: "Trust the command output", class_key: "trust-command-output", evidence: [{ kind: "command", value: "bun test; exit=0" }] },
      }, { type: "done", stop: "tool_calls" }],
      [{ type: "text_delta", text: "rejected" }, { type: "done", stop: "end" }],
    ]);
    const result = run(["code", "--print", "note it"], repo, { RATCHET_FAKE_SCRIPT: fake });
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain("note rejected");
    const sessionText = readFileSync(lastSession(repo), "utf8");
    expect(sessionText).toContain("evidence.unpinned");
    expect(readFileSync(join(repo, "docs/ledger/rules.yaml"), "utf8")).not.toContain("trust-command-output");
  });

  test("writes a seen candidate with session source and never touches rules", () => {
    const repo = fixture();
    const rulesBefore = readFileSync(join(repo, "docs/ledger/rules.yaml"), "utf8");
    const fake = script([
      [{
        type: "tool_call",
        id: "c1",
        name: "note",
        args: { statement: "Record the exact command that failed", class_key: "record-exact-command", evidence: [{ kind: "file", value: "src.ts:1" }] },
      }, { type: "done", stop: "tool_calls" }],
      [{ type: "text_delta", text: "noted" }, { type: "done", stop: "end" }],
    ]);
    const result = run(["code", "--print", "note it"], repo, { RATCHET_FAKE_SCRIPT: fake });
    const stderr = result.stderr.toString();
    expect(result.exitCode).toBe(0);
    expect(stderr).toContain("+ note (seen):");
    const shard = readFileSync(join(repo, "docs/ledger/shards/core.yaml"), "utf8");
    expect(shard).toContain("source: session:");
    expect(shard).toContain("state: candidate");
    expect(shard).toContain("Record the exact command that failed");
    expect(readFileSync(join(repo, "docs/ledger/rules.yaml"), "utf8")).toBe(rulesBefore);
    const sessionText = readFileSync(lastSession(repo), "utf8");
    const noteMessage = sessionText.split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line)).find((record) => record.type === "message" && record.message.role === "tool");
    expect(noteMessage?.message.content).toContain("not a rule, not promoted");
  });
});

describe("ask_user", () => {
  test("Esc and Ctrl-C deny instead of hanging, and the model receives the denial", async () => {
    const escape = decodeKeys("\x1b")[0];
    const ctrlC = decodeKeys("\x03")[0];
    expect(askUserKeyAction(escape as never, "", 0)).toEqual({ type: "deny", value: "[denied] ask_user: user_denied (Esc)" });
    expect(askUserKeyAction(ctrlC as never, "", 0)).toEqual({ type: "deny", value: "[denied] ask_user: user_denied (Ctrl-C)" });

    const root = temp("ratchet-code-ask-");
    const provider = new FakeProvider([
      [{ type: "tool_call", id: "c1", name: "ask_user", args: { question: "ship it?" } }, { type: "done", stop: "tool_calls" }],
      [{ type: "text_delta", text: "stopped" }, { type: "done", stop: "end" }],
    ]);
    const denial = askUserKeyAction(escape as never, "", 0);
    const config = defaultCodeConfig();
    const runtime: ToolRuntime = {
      root,
      repo: "acme/app",
      defaultBranch: "main",
      config,
      sessionId: "ask-user",
      permission: { permissions: config.permissions, interactive: true, ask: async () => "deny" },
      sessionAllowed: new Set(),
      askUser: async () => (denial?.type === "deny" ? denial.value : "no answer"),
      gate: async () => ({ exit_code: 0, output: "", head: "" }),
      note: async () => ({ ok: true, text: "" }),
    };
    const result = await runLoop({
      root,
      sessionId: "ask-user",
      provider,
      system: "s",
      messages: [{ role: "user", content: "ask" }],
      specs: TOOL_SPECS,
      runTool: (call) => runTool(call, runtime),
      maxTurns: 3,
      compactAt: 100000,
      signal: new AbortController().signal,
    });
    expect(result.stop).toBe("end");
    const toolMessage = result.messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toContain("user_denied (Esc)");
    expect(provider.requests[1]?.messages.some((message) => message.role === "tool" && message.content.includes("user_denied (Esc)"))).toBe(true);
  });
});

describe("brief", () => {
  test("is deterministic, bounded, and names the gate command", () => {
    const config = loadConfig(worktree);
    const first = buildBrief({ root: worktree, config });
    const second = buildBrief({ root: worktree, config });
    expect(first).toBe(second);
    expect(Buffer.byteLength(first, "utf8")).toBeLessThanOrEqual(BRIEF_MAX_BYTES);
    expect(first).toContain("ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor");
    expect(first).toContain("shard headroom:");
  });
});

describe("loop and sessions", () => {
  test("max_turns stops the loop and reports pending calls", async () => {
    const root = temp("ratchet-code-loop-");
    const provider = new FakeProvider([
      [{ type: "tool_call", id: "c1", name: "read", args: { path: "x" } }, { type: "done", stop: "tool_calls" }],
      [{ type: "tool_call", id: "c2", name: "read", args: { path: "y" } }, { type: "done", stop: "tool_calls" }],
    ]);
    const result = await runLoop({
      root,
      sessionId: "loop-test",
      provider,
      system: "s",
      messages: [{ role: "user", content: "do it" }],
      specs: TOOL_SPECS,
      runTool: async () => ({ content: "ok" }),
      maxTurns: 1,
      compactAt: 100000,
      signal: new AbortController().signal,
    });
    expect(result.stop).toBe("max_turns");
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]?.id).toBe("c1");
  });

  test("compaction is deterministic and keeps a session pointer", () => {
    const messages: Message[] = [];
    for (let index = 0; index < 40; index += 1) {
      messages.push({ role: "user", content: `u${index}` });
      messages.push({ role: "tool", tool_call_id: `c${index}`, content: Array.from({ length: 100 }, (_, line) => `line ${line}`).join("\n") });
    }
    expect(estimateTokens(messages)).toBeGreaterThan(1000);
    const options = { compactAt: 1000, sessionFile: "/tmp/session-loopt-test.jsonl", keepLast: 4 };
    const first = compactMessages(messages, options);
    const second = compactMessages(structuredClone(messages), options);
    expect(first.compacted).toBeGreaterThan(0);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    const compactedTool = first.messages.find((message) => message.role === "tool" && message.content.includes("[compacted"));
    expect(compactedTool?.role).toBe("tool");
    expect(compactedTool?.content).toContain("full output in /tmp/session-loopt-test.jsonl");
    expect(first.messages[first.messages.length - 1]).toEqual(messages[messages.length - 1]);
  });

  test("a session resumes with its prior messages", () => {
    const repo = fixture();
    const firstScript = script([
      [{ type: "text_delta", text: "first answer" }, { type: "done", stop: "end" }],
    ]);
    const first = run(["code", "--print", "first prompt"], repo, { RATCHET_FAKE_SCRIPT: firstScript });
    expect(first.exitCode).toBe(0);
    expect(first.stdout.toString()).toContain("first answer");
    const path = lastSession(repo);
    const id = path.split("/").pop()?.replace(/\.jsonl$/, "") as string;

    const secondScript = script([[{ type: "text_delta", text: "second answer" }, { type: "done", stop: "end" }]]);
    const second = run(["code", "--print", "--resume", id, "second prompt"], repo, { RATCHET_FAKE_SCRIPT: secondScript });
    expect(second.exitCode).toBe(0);
    expect(second.stdout.toString()).toContain("second answer");
    const loaded = loadSession(repo, id);
    expect(loaded?.messages.filter((message) => message.role === "user").map((message) => message.content)).toEqual(["first prompt", "second prompt"]);
    expect(loaded?.messages.some((message) => message.role === "assistant" && message.content === "first answer")).toBe(true);
  });
});
