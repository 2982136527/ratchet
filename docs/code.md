# Code — a terminal agent that cannot ship what it cannot prove

`ratchet code` is the v0.4 harness: a small terminal coding agent that streams from a model, calls a
deliberately short tool list, and refuses every release action that the Ratchet gate has not verified
for the exact commit. It is not a hosted service and it does not own inference. You bring a key and a
model; Ratchet supplies the process.

This page documents the command, configuration, provider contract, kernel behavior, and privacy
boundary of the v0.4 implementation. The gate, ledger, tick, and Studio commands do not require a
provider key.

## Configure

Add a `code` block to `ratchet.yaml`. Every field is optional; a missing block uses the defaults
below.

```yaml
code:
  provider: openai-compatible      # openai-compatible | anthropic
  model: gpt-4.1-mini
  base_url: https://api.openai.com/v1   # optional
  max_turns: 40
  compact_at: 60000
  permissions:
    read: allow
    write: ask
    edit: ask
    grep: allow
    glob: allow
    bash: ask
    ask_user: allow
    note: allow
  gated_commands:
    - git tag
    - git push --tags
    - npm publish
    - gh release create
    - cargo publish
    - docker push
```

Unknown keys are rejected. `code.gated_commands` must contain at least one pattern; removing every
release guard is not a configuration option.

| Field | Default | Meaning |
| --- | --- | --- |
| `provider` | `openai-compatible` | Wire protocol. `anthropic` selects `/v1/messages`; everything else uses `/chat/completions`. |
| `model` | `gpt-4.1-mini` | Exact model id sent to the provider. Set the id your account serves. |
| `base_url` | provider default | Optional endpoint origin/path. Must be absolute `http` or `https`; credentials, queries, and fragments are rejected so a key cannot be committed by accident. |
| `max_turns` | `40` | Hard stop for the prompt → model → tool loop. Integer from 1 to 1000. |
| `compact_at` | `60000` | Estimated token count (characters / 4) at which older tool results are compacted deterministically. No model call is made for compaction. Integer from 1000 to 2,000,000. |
| `permissions` | reads and `note` allow; `write`, `edit`, `bash` ask | Per-tool policy: `allow`, `ask`, or `deny`. `ask` prints the exact command or diff before it runs. |
| `gated_commands` | `git tag`, `git push --tags`, `npm publish`, `gh release create`, `cargo publish`, `docker push` | Commands that require a green gate for the current HEAD in the same run. Permissions cannot override this list. |

`compact_at` is a token estimate, not a provider-reported count. It is deterministic so a resumed
session grows the same way twice. Older tool results become their first and last lines plus a pointer
to the session file; the session itself is not rewritten.

## Credentials

Keys are read only from the environment. They never go into `ratchet.yaml`, session files, logs, or
error messages.

OpenAI-compatible:

```bash
export OPENAI_API_KEY="..."
# optional; takes precedence over code.base_url
export OPENAI_BASE_URL="https://api.openai.com/v1"
```

Anthropic:

```bash
export ANTHROPIC_API_KEY="..."
```

A missing key fails before the first model request and prints the exact line to run, for example
`export OPENAI_API_KEY=<your-key>`. A key containing whitespace or control characters is rejected
without echoing it.

`ratchet doctor` adds a `code.config` check without making a network call:

- missing key → `warn`, exit 0, so a repository that only uses the gate and ledger is not blocked;
- malformed key → `error`, exit 3;
- valid key → `ok`, and the key value is never printed.

`ratchet doctor --offline` checks the same thing.

## Endpoints

| Provider | Key | Default base | Request |
| --- | --- | --- | --- |
| `openai-compatible` | `OPENAI_API_KEY` | `https://api.openai.com/v1` | `POST {base}/chat/completions`, `stream: true`, function tool calls |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com` | `POST {base}/v1/messages`, `stream: true`, `tool_use` blocks |

Base URL precedence for `openai-compatible`: `OPENAI_BASE_URL` → `code.base_url` → the default.
For `anthropic`, use `code.base_url`; the default is the public API origin. If a URL already ends in
`/chat/completions` or `/v1/messages`, it is used as given; a URL ending in `/v1` gets the matching
resource appended.

The OpenAI-compatible protocol covers OpenAI, DeepSeek, Moonshot, xAI, local Ollama, and most
gateways. Examples:

```yaml
# DeepSeek
code:
  provider: openai-compatible
  model: deepseek-chat
  base_url: https://api.deepseek.com/v1
```

```yaml
# Ollama on the same machine; the placeholder key is sent but ignored
code:
  provider: openai-compatible
  model: llama3.1
  base_url: http://127.0.0.1:11434/v1
```

```bash
export OPENAI_API_KEY=ollama
```

Anthropic requires `max_tokens`; the harness sends `8192`. The model id comes from `code.model`.

## Run

```bash
ratchet code                    # interactive session
ratchet code --print "..."      # one prompt in, assistant transcript out; no interaction
ratchet code --brief            # print the process brief without calling a provider
```

`--resume <id>` continues a saved session; `--last` resumes the newest one. `--print` never enters
raw mode and fails closed on every `ask` permission, so it is safe in CI and pipes. For a scripted,
key-free session (tests and CI), set `RATCHET_CODE_PROVIDER=fake` and
`RATCHET_FAKE_SCRIPT=<path to a JSON array of turns>`.

`--print` works in a non-TTY pipe. Ctrl-C aborts the in-flight request and leaves the session
resumable. Every completed message and tool result is appended to a local session file.

At the start of a session the harness builds a compact process brief: review mode, whether a second
writer exists, active rules that match the repository, shard budget headroom, the last tick's
warnings, and the exact gate command that must pass before a release. The brief is deterministic,
capped at 2 KB, and printed by `--brief` so a human can audit what the model was told.

## Tools

The agent gets eight tools: `read`, `grep`, `glob`, `write`, `edit` (exact-string replacement; the old
string must match exactly once unless `replace_all` is set), `bash`, `ask_user`, and `note`. `read`,
`grep`, and `glob` are repository-scoped and skip `.git`, `node_modules`, `dist`, `coverage`, and
`.ratchet`. `bash` runs in the repository root and its output is capped.

`note` records a ledger candidate: `kind: seen`, `source: session:<id>`, never a rule. It requires a
statement (max 200 characters), a `class_key`, and at least one evidence item:

- file: `path:line`, where the file exists in the repository;
- commit: a full 40-character lowercase SHA;
- command: `<command>; exit=<n>`, self-reported.

Command evidence must be paired with `commit`, `file`, `check_run`, or `pr` evidence (`evidence.unpinned`
otherwise). `ratchet ledger verify` counts command evidence as `self_reported` and never as verified.

## Terminal and sessions

Interactive mode uses raw-mode ANSI on the primary screen, never the alternate screen, so native
scrollback is preserved. The transcript sits above a two-line footer (status bar plus one-line prompt).
States are `IDLE`, `STREAM`, `TOOL`, `ASK`, and `GATE REFUSED`, with `BUDGET EXHAUSTED` shown when
`code.max_turns` is reached.

`Ctrl-C` aborts the in-flight provider request or child tool and keeps the session resumable; at the
idle prompt it prints the resume command and exits 0. Permission answers are single keystrokes: `y`
allow once, `s` allow this tool for the session, `n` or `Esc` deny. While `ask_user` is waiting, `Esc` or
`Ctrl-C` returns `user_denied` to the model instead of hanging. Gated commands never prompt.

Every message is appended to `.ratchet/local/sessions/<id>.jsonl`. When the transcript exceeds
`code.compact_at` estimated tokens (characters / 4), older tool results are replaced by their first and
last 20 lines plus a pointer to the session file. Compaction is deterministic and makes no model call.

## `--print` contract and exit codes

In `--print` mode, `stdout` carries every assistant message in order, not only the last one. Earlier
messages are the agent's own progress notes; the final answer is the last message. `stderr` carries
diagnostics, one-line tool traces, permission denials, the `[session] <id>` line, and the plain gate
refusal box. Neither stream emits ANSI escapes.

This is deliberate: printing only the last message would hide what the agent did, and a reader could
not tell a progress note from the answer. Printing every message in order keeps `stdout` a faithful
transcript, with the answer at the end.

| Exit | Meaning |
| --- | --- |
| 0 | completed |
| 1 | provider/runtime error, or `max_turns` reached |
| 2 | missing credentials or invalid config |
| 7 | a gated command was refused by the gate and the agent ended without resolving evidence |
| 130 | user interrupt (Ctrl-C / SIGINT) |

## Permissions and gated commands

`allow` runs without a prompt. `ask` prints the exact command or diff and waits for a terminal
answer; the answer may be “allow for this session”. `deny` never runs.

Permissions do not override `gated_commands`. Before a matching `bash` command runs, the harness
checks the current HEAD with `ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor`. A non-zero result
is returned to the model as the gate's own refusal, so the model cannot talk its way past it. The only
fix is evidence: a green exact-SHA run on the default branch, verified in the same session.

Keep the list narrow enough to catch releases, and do not replace it with an empty list. Add commands
for your ecosystem (`twine upload`, `gem push`, `mvn deploy`) when they create an external release.

## What leaves the machine

A provider request contains:

- the system prompt and the process brief;
- the conversation messages, including assistant tool calls and tool results;
- the tool definitions;
- tool results the model asked for: file contents read, `grep`/`glob` results, and command output.

It does not upload the repository automatically. A local endpoint such as Ollama keeps all of this on
the machine; a remote gateway sees it. The API key is sent only as an authentication header, never in
the request body. Keys are also redacted from provider error messages.

Session files and ledger candidates stay local until you commit them. `note` writes a candidate
ledger entry (`kind: seen`, `source: session:<id>`); it never promotes a rule.

## Provider failures

| Failure | What to do |
| --- | --- |
| Key missing or malformed | Export the key named in the error; the message contains the exact `export ...=<your-key>` line. |
| HTTP 401 | The provider rejected the key. Export a valid one and retry. |
| HTTP 403 | The key or account is not allowed to use that model. Check model access and key permissions. |
| HTTP 404 | The endpoint or model was not found. Check `code.base_url`, the `/v1` suffix, and `code.model`. |
| HTTP 429 | Rate limited. Wait for the `Retry-After` value, lower the request rate, or check the account quota. |
| HTTP 5xx | Provider-side failure. Retry later and check the provider status page. |
| Network error | Check the base URL and connectivity; a local endpoint must be running. |
| Timeout | The request exceeded 120 seconds. Retry or check the endpoint before starting a longer session. |
| Non-JSON stream event | The endpoint does not speak the selected streaming protocol. Check `provider`, `base_url`, and that streaming tool calls are supported. |

CI never calls a real provider. Tests use `RATCHET_CODE_PROVIDER=fake` with a scripted
`RATCHET_FAKE_SCRIPT`, plus local mock streams, so the mechanics are proven with zero spend;
real-provider verification uses a key supplied locally.

## Limits

Tool-use quality with a weak model will be poor; the guarantee is process integrity, not benchmark
performance. v0.4 has no TUI framework, alternate screen, GUI, IDE/LSP integration, hosted model,
paid inference, or multi-repository orchestration.

## See also

- [Configuration and gates](gates.md)
- [CLI contract](cli.md)
- [Architecture](architecture.md)
