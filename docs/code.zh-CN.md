# Code：交不出证据就不允许发布的终端 agent

`ratchet code` 是 v0.4 的 harness：一个刻意做小的终端编程 agent。它从模型流式接收事件，只调用一
组很短的工具，并且拒绝执行任何没有被 Ratchet 门禁按精确 commit 验证过的发布动作。它不是托管服务，也不
自己做推理。你带 key 和模型；Ratchet 提供过程。

本页记录 v0.4 实现遵循的命令、配置、provider 契约、内核行为和隐私边界。gate、ledger、tick 与
Studio 不需要 provider key。

## 配置

在 `ratchet.yaml` 中加一个 `code` 块。所有字段都是可选的；整块缺失时使用下面的默认值。

```yaml
code:
  provider: openai-compatible      # openai-compatible | anthropic
  model: gpt-4.1-mini
  base_url: https://api.openai.com/v1   # 可选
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

未知键会被拒绝。`code.gated_commands` 至少要有一个 pattern；把所有发布守卫删掉不是配置选项。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `provider` | `openai-compatible` | 线协议。`anthropic` 走 `/v1/messages`；其余走 `/chat/completions`。 |
| `model` | `gpt-4.1-mini` | 发给 provider 的精确模型 id。改成你的账号实际提供的 id。 |
| `base_url` | provider 默认值 | 可选的端点 origin/path。必须是绝对 `http` 或 `https`；凭据、query、fragment 会被拒绝，避免 key 被误提交。 |
| `max_turns` | `40` | prompt → model → tool 循环的硬上限。1 到 1000 的整数。 |
| `compact_at` | `60000` | 估算 token 数（字符数 / 4）达到该值时，旧的工具结果会被确定性压缩。压缩不调用模型。1000 到 2,000,000 的整数。 |
| `permissions` | 读与 `note` 允许；`write`、`edit`、`bash` 询问 | 每个工具的 `allow`、`ask` 或 `deny`。`ask` 会先打印准确的命令或 diff。 |
| `gated_commands` | `git tag`、`git push --tags`、`npm publish`、`gh release create`、`cargo publish`、`docker push` | 必须在同一轮里拿到当前 HEAD 的绿色 gate 才能执行的命令。权限不能覆盖这份清单。 |

`compact_at` 是 token 估算，不是 provider 回报的计数。它是确定性的，所以恢复的会话会以同样的方式
增长。旧的工具结果变成首尾若干行加一个指向 session 文件的指针；session 本身不会被重写。

## 凭据

key 只从环境变量读。它不会进入 `ratchet.yaml`、session 文件、日志或错误消息。

OpenAI 兼容：

```bash
export OPENAI_API_KEY="..."
# 可选；优先于 code.base_url
export OPENAI_BASE_URL="https://api.openai.com/v1"
```

Anthropic：

```bash
export ANTHROPIC_API_KEY="..."
```

缺少 key 会在第一次模型请求之前失败，并打印要执行的那一行，例如
`export OPENAI_API_KEY=<your-key>`。包含空白或控制字符的 key 会被拒绝，且不会回显。

`ratchet doctor` 增加一个不发起网络请求的 `code.config` 检查：

- 缺少 key → `warn`，exit 0，只使用 gate 和 ledger 的仓库不会被挡住；
- key 格式错误 → `error`，exit 3；
- key 有效 → `ok`，且永远不会打印 key 值。

`ratchet doctor --offline` 检查的是同一件事。

## 端点

| Provider | Key | 默认 base | 请求 |
| --- | --- | --- | --- |
| `openai-compatible` | `OPENAI_API_KEY` | `https://api.openai.com/v1` | `POST {base}/chat/completions`，`stream: true`，function tool calls |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com` | `POST {base}/v1/messages`，`stream: true`，`tool_use` blocks |

`openai-compatible` 的 base 优先级：`OPENAI_BASE_URL` → `code.base_url` → 默认值。`anthropic`
用 `code.base_url`，默认是公开 API origin。URL 已经以 `/chat/completions` 或 `/v1/messages` 结尾
时按原样使用；以 `/v1` 结尾时会补上对应的资源路径。

OpenAI 兼容协议覆盖 OpenAI、DeepSeek、Moonshot、xAI、本机 Ollama 和大多数网关。例子：

```yaml
# DeepSeek
code:
  provider: openai-compatible
  model: deepseek-chat
  base_url: https://api.deepseek.com/v1
```

```yaml
# 本机 Ollama；占位 key 会被发送但会被忽略
code:
  provider: openai-compatible
  model: llama3.1
  base_url: http://127.0.0.1:11434/v1
```

```bash
export OPENAI_API_KEY=ollama
```

Anthropic 要求 `max_tokens`；harness 发送 `8192`。模型 id 来自 `code.model`。

## 运行

```bash
ratchet code                    # 交互式会话
ratchet code --print "..."      # 一个 prompt 进，assistant 记录出；不交互
ratchet code --brief            # 只打印 process brief，不调用 provider
```

`--resume <id>` 恢复指定会话，`--last` 恢复最新会话。`--print` 不进入 raw 模式，任何 `ask` 权限都按
失败关闭处理，因此可以安全用在 CI 和管道里。需要无 key、脚本化的会话（测试与 CI）时，设置
`RATCHET_CODE_PROVIDER=fake` 与 `RATCHET_FAKE_SCRIPT=<JSON 事件数组路径>`。

`--print` 可以在非 TTY 管道里用。Ctrl-C 中止进行中的请求，并留下可恢复的 session。每条完整消息和
工具结果都会追加到本地 session 文件。

会话开始时 harness 会构造一份紧凑的 process brief：评审模式、是否存在第二写者、匹配本仓库的活跃
规则、分片预算余量、上一次 tick 的警告，以及发布前必须通过的准确 gate 命令。brief 是确定性的，
上限 2 KB；`--brief` 会打印它，方便人审计模型被告知了什么。

## 工具

agent 有八个工具：`read`、`grep`、`glob`、`write`、`edit`（精确字符串替换；除非设置
`replace_all`，旧字符串必须只匹配一次）、`bash`、`ask_user` 和 `note`。`read`、`grep`、`glob`
限定在仓库内，并跳过 `.git`、`node_modules`、`dist`、`coverage` 与 `.ratchet`。`bash` 在仓库根
执行，输出有上限。

`note` 写入账本候选：`kind: seen`、`source: session:<id>`，永不写规则。入参需要 statement（最多
200 字符）、`class_key`，以及至少一条证据：

- file：`path:line`，文件必须存在于仓库；
- commit：完整 40 位小写 SHA；
- command：`<command>; exit=<n>`，属于自报证据。

command 证据必须与 `commit`、`file`、`check_run` 或 `pr` 证据配对，否则报 `evidence.unpinned`；
`ratchet ledger verify` 把 command 计入 `self_reported`，永不算已核实。

## 终端与会话

交互模式直接在主屏幕使用 raw-mode ANSI，不启用备用屏幕，保留终端原生回滚。转录区上方是对话，
底部两行页脚是状态栏与单行输入提示。状态有 `IDLE`、`STREAM`、`TOOL`、`ASK`、`GATE REFUSED`；
轮次耗尽时额外显示 `BUDGET EXHAUSTED`。

`Ctrl-C` 中止进行中的 provider 请求或子工具，并保持会话可恢复；在空闲提示符下则打印恢复命令并以
0 退出。权限回答是单键：`y` 本次允许、`s` 本会话允许该工具、`n` 或 `Esc` 拒绝。`ask_user` 等待回答时，`Esc` 或
`Ctrl-C` 会把 `user_denied` 返回给模型，而不是挂住。受控命令从不询问。

每条消息追加到 `.ratchet/local/sessions/<id>.jsonl`。转录超过 `code.compact_at` 估算 token
（字符数 / 4）时，较早的工具结果会被替换为前 20 行、后 20 行和指向会话文件的指针。压缩是确定性的，
不调用模型。

## `--print` 契约与退出码

`--print` 模式下，`stdout` 按顺序输出每一条 assistant 消息，而不只是最后一条。前面的消息是 agent
自己写的进度说明，最终答案是最后一条。`stderr` 输出诊断、单行工具轨迹、权限拒绝、`[session] <id>`
行和纯文本 gate 拒绝框；两条流都不输出 ANSI 转义。

这是有意的：只打印最后一条会藏掉 agent 实际做了什么，读的人分不清进度说明和最终答案。按顺序输出
全部消息，`stdout` 才是完整的 assistant 记录，答案在最后。

| 退出码 | 含义 |
| --- | --- |
| 0 | 完成 |
| 1 | provider/运行错误，或达到 `max_turns` |
| 2 | 缺少凭据或配置无效 |
| 7 | 受控命令被门禁拒绝，且 agent 结束时仍未补齐证据 |
| 130 | 用户中断（Ctrl-C / SIGINT） |

## 权限与门禁命令

`allow` 不询问直接执行。`ask` 打印准确的命令或 diff，等待终端回答；回答可以是“本会话允许”。
`deny` 永不执行。

权限不能覆盖 `gated_commands`。匹配的 `bash` 命令执行前，harness 会用
`ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor` 检查当前 HEAD。非零结果会作为 gate 自己的
拒绝返回给模型，模型无法靠说服绕过。唯一的修法是证据：在同一个会话里验证过的、默认分支上精确 SHA
的绿色运行。

清单要窄到足以拦住发布，但不要换成空列表。你的生态如果有会创建外部发布的命令（`twine upload`、
`gem push`、`mvn deploy`），把它加进去。

## 什么东西会离开本机

一次 provider 请求包含：

- system prompt 和 process brief；
- 对话消息，包括 assistant 的 tool calls 和 tool results；
- 工具定义；
- 模型要求读取的工具结果：文件内容、`grep`/`glob` 结果、命令输出。

它不会自动上传整个仓库。本机端点（如 Ollama）让这些内容留在本机；远程网关会看到它们。API key
只作为认证 header 发送，绝不进入请求体。provider 错误消息里的 key 也会被抹掉。

session 文件和 ledger 候选在提交前都留在本地。`note` 写一条候选 ledger 条目（`kind: seen`，
`source: session:<id>`）；它永远不会晋升规则。

## Provider 失败

| 失败 | 怎么修 |
| --- | --- |
| key 缺失或格式错误 | 按错误里给出的环境变量 export；消息里带准确的 `export ...=<your-key>` 行。 |
| HTTP 401 | provider 拒绝了 key。换一个有效的再试。 |
| HTTP 403 | key 或账号无权使用该模型。检查模型权限和 key 权限。 |
| HTTP 404 | 找不到端点或模型。检查 `code.base_url`、`/v1` 后缀和 `code.model`。 |
| HTTP 429 | 被限流。按 `Retry-After` 等待，降低请求速率，或检查账号额度。 |
| HTTP 5xx | provider 侧失败。稍后重试，并查看 provider 状态页。 |
| 网络错误 | 检查 base URL 和连通性；本机端点要确认进程在跑。 |
| 超时 | 请求超过 120 秒。重试，或在开始更长会话前检查端点。 |
| 流事件不是 JSON | 端点不支持所选的流式协议。检查 `provider`、`base_url`，以及是否支持流式 tool calls。 |

CI 不调用真实 provider。测试使用 `RATCHET_CODE_PROVIDER=fake` 与脚本化的
`RATCHET_FAKE_SCRIPT`，再加本地 mock 流，因此机制验证是零花费的；
真实 provider 验证只在本地用你提供的 key 做。

## 边界

弱模型的工具使用质量会差；这里保证的是过程完整性，不是 benchmark 分数。v0.4 没有 TUI 框架、
备用屏幕、GUI、IDE/LSP 集成、托管模型、付费推理或多仓库编排。

## 另见

- [配置与门禁](gates.md)
- [CLI 契约](cli.md)
- [架构](architecture.md)
