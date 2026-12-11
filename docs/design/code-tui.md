# `ratchet code` — Terminal UX Specification (v0.4)

> 状态：v0.4 设计稿（2026-12-11），**尚未实现**。本文件规定 `ratchet code` 的目标行为，不是当前命令面的契约；已实现的命令以 [CLI 契约](../cli.md) 为准。
> 起草：Antigravity CLI（模型 `gemini-4-hydrogen-high`），Capy 线程审阅并做事实核对（2026-12-11）。
> 关联：[CLI 契约](../cli.md)（全局退出码、失败消息格式）· [发布门禁](../gates.md) · [数据模型](../data-model.md)
> 审阅改了哪些行、与上游设计稿的冲突怎么处理、哪些假设还没验证，见 §8。

`ratchet code` is a raw-mode terminal harness (`Bun.stdin` / ANSI stdout) with **no TUI framework** and **no alternate screen buffer**. Terminal scrollback stays native. Every layout rule below is mandatory.

---

## 1. Screen Layouts (`80x24` and `120x40`)

The terminal is partitioned into two regions using DECSTBM (`\x1b[1;<ROWS-2>r`):
- **Transcript region** (`rows 1..ROWS-2`): appends downward; lines scrolled off the top enter native terminal scrollback.
- **Footer region** (`rows ROWS-1..ROWS`): 1-line **Status Bar** + 1-line **Prompt**. Never wraps; truncated from the left on paths, from the right on badges.

### `80x24` Minimum Supported Terminal (exact 80-column frame)

```text
+------------------------------------------------------------------------------+
| [session:rc_01J9K]  model:claude-sonnet-4  brief:1.4KB  head:a19f02c         |
| > Refactor parseManifest() and run tests                                     |
|                                                                              |
| * read src/manifest.ts (142 lines)                                           |
| * edit src/manifest.ts (+6/-4)                                               |
| * bash: bun test src/manifest.test.ts                                        |
|   | 14 pass, 0 fail (312ms)                                                  |
|                                                                              |
| Updated `parseManifest()` to reject empty version strings; all 14 tests      |
| pass.                                                                        |
|                                                                              |
| (rows 1..22: scrolling transcript - native terminal scrollback above row 1)  |
+------------------------------------------------------------------------------+
| [IDLE] claude-sonnet-4 | ~4.2k/32k tok | turn 3/40 | rc_01J9K | ^C exit      |
| > _                                                                          |
+------------------------------------------------------------------------------+
```

### `120x40` Standard Desktop Terminal (rows `1..38` transcript, `39` status, `40` prompt)

```text
+----------------------------------------------------------------------------------------------------------------------+
| [session:rc_01J9K]  repo:ratchet  branch:feat/manifest  head:a19f02c  brief:1.4KB (review:2-writer, rules:3)         |
| > Check readiness and publish v0.4.1                                                                                 |
|                                                                                                                      |
| * read package.json (48 lines)                                                                                       |
| * bash: bun test                                                                                                     |
|   | 89 pass, 0 fail (1.14s)                                                                                          |
|                                                                                                                      |
| (rows 1..38: 38 visible transcript lines; tool output caps at 20 head + 20 tail lines in-transcript, full log in     |
|  .ratchet/local/sessions/rc_01J9K.jsonl; diffs wrap at col 118 with `\` continuation marker)                         |
|                                                                                                                      |
+----------------------------------------------------------------------------------------------------------------------+
| [STREAM] claude-sonnet-4 | ~6.8k/32k tok | turn 4/40 | rc_01J9K | perm:ask | ^C cancel stream                        |
|   ... generating (1.2s)                                                                                              |
+----------------------------------------------------------------------------------------------------------------------+
```

**Column budget on Status Bar (`row ROWS-1`)**:
- Priority 1 (never dropped): `[STATE]`, `turn N/40`, `perm/question/gate alert`, `^C hint`.
- Priority 2 (dropped below 90 cols): `session_id`, `~tokens/compact_at`.
- Priority 3 (dropped below 72 cols): `model`.

---

## 2. The Six States

| State | Status Badge | Transcript Behavior | Prompt Line (`row ROWS`) | `Ctrl-C` Action |
|---|---|---|---|---|
| **1. `idle`** | `[IDLE]` | Static; cursor rests in prompt | `> <user input>_` (editable) | Prints resume command & exits `0` |
| **2. `streaming`** | `[STREAM]` | Appends `text_delta` tokens live | Locked: `  ... streaming (Ns)` | Aborts `AbortSignal`, saves partial turn, returns to `idle` |
| **3. `tool running`** | `[TOOL:name]` | Shows `* <tool>: <target>` + live tail (max 5 lines) | Locked: `  ... running bash (Ns)` | Sends `SIGINT` to child tool, appends `[aborted]`, returns to `idle` |
| **4. `permission prompt`** | `[ASK:tool]` | Prints exact command or unified diff above prompt | `Allow <tool>? [y] once [s] session [n/Esc] deny: _` | Denies tool (`user_denied`), returns control to model |
| **5. `ask_user`** | `[ASK:ask_user]` | Prints the exact question above the prompt; the model turn stays paused | `answer (Enter to send): <user input>_` (editable); `Enter` submits (an empty answer is allowed); `Esc` denies | Denies the question (`user_denied`), returns control to the model |
| **6. `GATE REFUSAL`** | `[GATE REFUSED]` | Prints the refusal box, then `ratchet gate verify`'s own output verbatim (§3) | Locked during tool-return; then `> _` (`idle`) after model turn ends | If mid-turn, aborts remaining turn; refusal stays visible |

**State invariants**:
- Tool results longer than 40 lines display first 20 + `... (N lines omitted; see session:rc_01J9K)` + last 20 lines, matching deterministic compaction.
- `ask_user` asks at most one question at a time. While it waits, the footer is locked, the model turn is paused, and no other tool runs. It is `allow` by default in `code.permissions`; a `deny` policy refuses the call with `[denied] ask_user is set to deny in ratchet.yaml`, and `--print` always fails closed (§6).
- `note` tool calls render as a quiet single line: `+ note (seen): "<summary>" -> session:rc_01J9K` — never styled like a promoted rule.
- On `code.max_turns` (40) exhaustion, status switches to `[BUDGET EXHAUSTED]` and the transcript prints pending tool calls / unfinished work before exiting to prompt.

---

## 3. Exact Copy: Gate Refusal Screen

Triggered **before** `bash` executes whenever the command matches `code.gated_commands` (`git tag`, `git push --tags`, `npm publish`, `gh release create`, `cargo publish`, `docker push`) and `ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor` exits non-zero.

The gate accepts only a full 40-hex SHA; `HEAD`, a branch name, or a short SHA exits `2` ([CLI contract §4.1](../cli.md)). The harness resolves `HEAD` itself before calling it. The gate also stops at the first step that fails ([CLI contract §4.2](../cli.md)), so one refusal reports one failure: when CI evidence is missing, the ancestry check never runs.

**No `[y]` or `[s]` prompt is ever shown.** The refusal prints to the transcript and is fed back to the model as a hard tool error:

```text
+-[ GATE REFUSED ]-------------------------------------------------------------+
| BLOCKED : npm publish                                                        |
| MATCHED : code.gated_commands -> "npm publish"                               |
| REASON  : ratchet gate verify exited 4 (gate.not_green) for HEAD a19f02c9    |
| FIX     : ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor |
+------------------------------------------------------------------------------+
```

Immediately below the box, the harness prints the gate's own output byte for byte: the stdout verdict lines, then the stderr failure block — the same text a person sees when running `ratchet gate verify` by hand.

```text
release-green FAILED  ratchet@a19f02c9b3c4d5e6f708192a3b4c5d6e7f8091a2b
  ci               MISSING
not_green: ratchet@a19f02c9b3c4d5e6f708192a3b4c5d6e7f8091a2b
[ratchet:gate.not_green] no release-green ci run for a19f02c9: missing

Why it is expensive: ...
Where to fix: ...
What to write: ...
How to verify: ratchet gate verify --sha a19f02c9b3c4d5e6f708192a3b4c5d6e7f8091a2b
```

In that example the `...` stand for the gate's own sentences. The harness prints them untouched; it never regenerates, shortens, or summarizes them.

**Copy rules**:
1. `BLOCKED` shows the exact raw command the model tried to run.
2. `REASON` states the exact `HEAD` short SHA and the exit code of `ratchet gate verify`: `4` when the predicate is false (no green run, not an ancestor), `5` when evidence cannot be read.
3. `GATE OUTPUT` under the box is `ratchet gate verify`'s stdout verdict lines followed by its four-part stderr failure block (`[ratchet:<code>]`, `Why it is expensive:`, `Where to fix:`, `What to write:`, `How to verify:`), printed verbatim, never paraphrased by the LLM.
4. `FIX` gives the exact copy-pasteable shell command(s) required to generate evidence and re-verify.
5. Status bar locks `[GATE REFUSED]` (red/reverse) until the user submits the next prompt.
6. One refusal shows one failure. The gate reports the first failed step only, so a refusal never lists a missing CI run and a failed ancestry check together.

---

## 4. Color Semantics & Monochrome Resilience

Colors use **ANSI 16-color palette only** (inherits user's terminal theme; no 24-bit RGB assumptions). Every color signal has a mandatory **non-color twin** (prefix tag, border, or bold/reverse attribute).

| Semantic Role | Color (`tty` + color) | Monochrome / `NO_COLOR=1` Fallback |
|---|---|---|
| Gate Refusal | Bold Red (`\x1b[1;31m`), Reverse badge | `+-[ GATE REFUSED ]---+` box + `[GATE REFUSED]` bold/reverse |
| Permission Prompt | Bold Yellow (`\x1b[1;33m`) | `[ASK:<tool>]` prefix + `[y/s/n]` explicit brackets |
| User Prompt & Input | Bold Cyan (`\x1b[1;36m`) | `> ` prefix on col 1 |
| Tool Header / Diff `+`/`-` | Dim Gray (`\x1b[90m`), Green `+`, Red `-` | `* <tool>` prefix; unified diff `+` / `-` markers |
| Assistant Text | Default terminal foreground | Plain text; markdown headers bolded (`\x1b[1m`) |
| `note` (candidate) | Magenta (`\x1b[35m`) | `+ note (seen):` literal tag |
| Status Bar | Inverse (`\x1b[7m`) | Inverse video (`\x1b[7m`) or `---` ASCII divider if `TERM=dumb` |

**Color disable triggers**: `NO_COLOR` set (any non-empty value), `TERM=dumb`, `--no-color`, or non-TTY stdout.

---

## 5. Keyboard Bindings

| Action | Key(s) | Behavior |
|---|---|---|
| **Send prompt** | `Enter` | Submits non-empty prompt line. Empty `Enter` is a no-op. Trailing `\` + `Enter` inserts a newline continuation (up to 4 lines). |
| **Cancel / Interrupt** | `Ctrl-C` | **Streaming**: aborts HTTP stream, keeps partial response, saves session, returns to `idle`. **Tool running**: `SIGINT` child process (500ms grace, then `SIGKILL`). **Permission**: denies (`n`). **Idle**: prints `Resume: ratchet code --resume <id>` and exits `0`. Two `Ctrl-C` within 1s force-exits `130`. |
| **Permission answer** | `y` / `s` / `n` / `Esc` | **Single keystroke** (no `Enter` required in raw mode). `y` = allow once; `s` = allow `<tool>` for current session (never valid for `gated_commands`); `n` or `Esc` = deny and return reason to model. |
| **Answer a question** | `Enter` / `Esc` | `ask_user` locks the footer with `answer (Enter to send): `. `Enter` submits the typed answer; an empty answer is a valid answer. `Esc` denies and returns `user_denied` to the model. |
| **Line editing** | `Left`/`Right`, `Home`/`End`, `Ctrl-A`/`E`, `Ctrl-U`, `Ctrl-W`, `Backspace` | Standard single-line readline subset on prompt row. |
| **Scrollback** | `Shift+PgUp`/`PgDn`, mouse wheel, terminal scrollbar | Native terminal scrollback (primary screen buffer). `Ctrl-L` clears screen and reprints last 20 lines + footer. |
| **Session resume** | CLI: `--resume <id>` / `--last` | Restores transcript tail + compacted history. In-session: `/resume <id>` switches session; exit always prints `ratchet code --resume <id>`. |

---

## 6. Non-TTY `--print` Mode (`stdout` vs `stderr`)

Used in CI, scripts, and piped stdin (`echo "fix lint" | ratchet code --print`). Zero raw mode, zero ANSI escapes, zero interactive prompts.

- **`stdout`** (clean machine output only):
  - Normal `--print`: **every** assistant message, in order (no tool headers, no status bar, no `> ` prompt). Earlier messages are the agent's own progress notes; the final answer is the last message. A reader can see what the agent said it was doing without mistaking a progress note for the answer.
  - `--brief`: prints the deterministic <=2 KB process brief and exits `0`.
- **`stderr`** (diagnostics, audit trail, errors):
  - Startup config failure (e.g. missing key prints exact `export ANTHROPIC_API_KEY=...` or `export OPENAI_API_KEY=...` line).
  - One-line tool trace: `[tool] read src/manifest.ts`, `[tool] bash: bun test -> exit 0`.
  - Session id: `[session] rc_01J9K`, so a CI log points at the file to resume.
  - Permission policy `ask` in `--print`: **fails closed** (`[denied] bash requires interactive approval or ratchet.yaml allow`).
  - `ask_user` in `--print`: **fails closed** (`[denied] ask_user is unavailable in --print mode; ask the operator to run interactively`). There is no way to answer a question without a TTY, so the tool returns a denied result instead of blocking.
  - **Gate refusal**: prints the exact Section 3 refusal block (plain ASCII, no ANSI) to `stderr`.
- **Exit codes** are the shipped ones in [docs/code.md](../code.md) (`exitForLoop` in [src/cli/commands/code.ts](../../src/cli/commands/code.ts)). `ratchet code` is the documented exception to the global table in [CLI contract §1.3](../cli.md), which still governs the other commands:
  - `0` the session completed normally;
  - `1` provider or runtime error, or `max_turns` reached;
  - `2` missing credentials or invalid config (fails before the first model request);
  - `3` a gated command was blocked and the session ended without resolving evidence.

  If the project later unifies the two tables, this section and `docs/code.md` change with the implementation; the exception must not be dropped silently.

---

## 7. What the Agent & Harness Must NEVER Show

1. **Never claim a release succeeded** if a gated command was refused, exited non-zero, or did not run — and never invent release URLs, git tags, or npm package versions.
2. **Never show an approval prompt (`[y/s/n]`) for a gated command.** Gated commands cannot be allowed by user keystroke or `ratchet.yaml` policy; only `ratchet gate verify` exit `0` unlocks them.
3. **Never hide, summarize away, or collapse** `ratchet gate verify`'s own failure lines or the exact fix command.
4. **Never leak ANSI escape codes, spinners, or status chrome** into `--print` `stdout` or when `NO_COLOR=1` / `TERM=dumb`.
5. **Never print secret key values** (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`); on failure, print only the variable name and empty `export` template.
6. **Never present `note` writes as active rules** — always label them `seen` / `candidate` so the user never mistakes session memory for promoted ledger policy.
7. **Never silently drop compacted tool output** — always render the `... (N lines omitted; see session:<id>)` pointer.

---

## 8. 审阅记录（Capy，2026-12-11）

本文件由 Antigravity CLI（`gemini-4-hydrogen-high`）按 Captain 的交接稿起草。Capy 线程做事实核对，改动如下；编号只是本条记录序号。

| # | 原文 | 改动 | 为什么 |
|---|---|---|---|
| 1 | 无文件头 | 加状态、起草者、审阅者、关联文档 | 读者必须先知道这是未实现的设计稿，不能当成现有 CLI 行为 |
| 2 | §3 触发条件写 `--sha <HEAD>` | 改成 `--sha $(git rev-parse HEAD)` | `gate verify` 只接受 40 位 SHA，`HEAD` / 分支名 / 短 SHA 一律 exit 2（[CLI 契约 §4.1](../cli.md)），harness 必须先解析 |
| 3 | §3 示例 `REASON ... (exit 2)` | 改成 `exited 4 (gate.not_green)` | 非绿是谓词为假 → exit 4；exit 2 是用法错误（[CLI 契约 §1.3](../cli.md)、[gates.md](../gates.md)） |
| 4 | §3 示例同时列“无绿跑”和“祖先落后 2 个提交” | 只保留一个失败（无绿跑） | `gate verify` 在第一个失败步骤停止，不会再查祖先（[CLI 契约 §4.2](../cli.md)） |
| 5 | §3 示例的 `x No passing CI workflow run recorded...`、`x Ancestor check failed...`、`MISSING EVIDENCE` | 换成 gate 真实会打印的行（`release-green FAILED`、`ci MISSING`、`[ratchet:gate.not_green] ...`、四段式失败消息）；盒子放摘要，盒下逐字打印 gate 输出 | 仓库里没有任何代码会打印前一种文案；规格要求“逐字”，示例就必须是真实输出（`buildHuman` 在 [src/cli/commands/gate.ts](../../src/cli/commands/gate.ts)、`renderError` 在 [src/cli/output.ts](../../src/cli/output.ts)） |
| 6 | §6 退出码 `0/1/2/3`（2=缺凭据、3=gated blocked） | 改用全局表 `0/1/2/3/4/5/6/130` | [CLI 契约 §1.3](../cli.md) 是命令面唯一退出码契约；新命令私有编号会让脚本分不清 3 是“配置错”还是“门禁挡住” |
| 7 | §2 状态 5 写 “Prints boxed refusal verbatim” | 写“盒子 + gate 自己的输出” | 与 §3 一致：四段式失败消息有 2,000 字符上限，塞不进 80 列盒子 |
| 8 | 原文没有 `ask_user` 状态 | 新增状态 5：`[ASK:ask_user]`、`answer (Enter to send):`、`Esc` 拒绝、`--print` fail closed | Captain 2026-12-11 决定：实现（#48）已有该工具，规格补齐，而不是删工具 |
| 9 | §6 退出码写成全局表；§1 会话路径写成 `.ratchet/sessions/`；§6 写 `--print` 只输出最终文本 | 退出码改成 `0/1/2/3`；路径改成 `.ratchet/local/sessions/<id>.jsonl`；`--print` 改成按顺序输出每条 assistant 消息 | #48 合并后核对实现：`exitForLoop` 返回 0-3，`session.ts` 用 `.ratchet/local/sessions`，`code.ts` 的 print 分支拼接全部 assistant 消息。共享 main 的文档以实现为准；全局表仍管其他命令，`code` 在 §6 写明是例外 |

**与上游交接稿（`handoffs/ratchet-code-design.md`，不入仓库）的冲突**，按本设计稿处理：

- **工具集（已裁决，2026-12-11）。** 交接稿的 Tools 列表有 8 个名字（`read`、`write`、`edit`、`grep`、`glob`、`bash`、`ask_user`、`note`），v0.4 实现（#48）已经有 `ask_user`，默认 `allow`。Captain 决定在规格里补状态、不删工具，所以本文件新增状态 5（§2、§5、§6），v0.4 的工具集是这 8 个。
- **状态机。** 交接稿只说 “transcript + single-line prompt + status line”；本设计稿的六状态（`idle` / `streaming` / `tool running` / `permission prompt` / `ask_user` / `GATE REFUSAL`）加 `[BUDGET EXHAUSTED]` 是规范。
- **gated 命令清单。** 两份一致（`git tag`、`git push --tags`、`npm publish`、`gh release create`、`cargo publish`、`docker push`），不冲突。
- **本文件没扩写的部分。** 交接稿里的 `fake` provider、`code.permissions` 默认值（读 allow、`bash` ask、`write`/`edit` ask、`note` allow）、`note` 写成 `kind: seen` 候选条目的语义，属于 provider 与配置规格；等 `docs/code.md` 落地时按交接稿写。本文件只在用到它们的地方写结果。

**实现核对（2026-12-11，#48 合并后）**：

- `ask_user` 的 `Esc` 与 `Ctrl-C` 已在 #48 的 `askUserKeyAction` 里映射到 `[denied] ask_user: user_denied (...)`，规格与实现一致，没有待补的键位。
- 唯一残留的产品问题是 §6 的退出码例外：`ratchet code` 用 `0/1/2/3`，其他命令用全局表。要么把这条例外写进 `docs/cli.md`，要么让实现改用全局表；这是取舍，不是文案能定的。

**未验证的假设（实现前必须先测）**：

- §1 声称 DECSTBM 分区后“滚出顶部的行进入终端原生 scrollback”。真实终端在设置滚动区后是否把顶行写入 scrollback 并不一致（iTerm2 / Terminal.app / tmux 各不相同），本机没有实测，所以这句话现在是待验证项，不是事实。若不成立，回退方案是整屏滚动 + 每帧重绘 footer，不把 footer 放进 DECSTBM。
- §1 的 `brief:1.4KB (review:2-writer, rules:3)` 与 §2 的 `turn 3/40` 是示例值；`40` 是 `code.max_turns` 的默认值。配置改了，状态栏要显示配置值，不能写死 `40`。
- §4 的 16 色语义没在浅色主题实测；`\x1b[7m` 反显在浅色主题下的对比度要人工看一眼。

**保持不变**：§7 的七条 never 规则。第 1 条“没有证据就不说发布成功”是本规格与仓库 gate 语义的共同底线。
