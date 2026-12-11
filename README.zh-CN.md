# Ratchet（棘轮）

一个 TypeScript 与 Bun CLI：除非精确 commit 通过 GitHub Actions，否则阻止发布，并把每条规则背后的教训存在 git 中。

[English](README.md) | 简体中文

[![ci](https://github.com/2982136527/ratchet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/2982136527/ratchet/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## 为什么是 Ratchet

agent 可以在几分钟内开出一个 PR。要证明这个精确 commit 跑过 CI，还要记住每条规则为什么存在，靠的都是纪律。压力一大，CI run 会被取消，tag 会落在没人验证过的 commit 上。“我测过了”往往退化成只跑通了正常路径。

Ratchet 把这些检查从人的记忆里搬进代码仓库。检查和规则放在 git 里，并在 CI 中运行。只要缺少该精确 commit 的证据，门禁就会拒绝发布。

## 30 秒安装

以下五条安装路线任选其一。安装脚本、release 二进制、`bunx` 和 `npx` 不需要 sudo。全局 `npm install -g` 可能需要可写的 npm prefix。

**安装脚本（macOS 与 Linux）。** 下载对应平台的 release 二进制，校验 `SHA256SUMS` 后安装到 `~/.local/bin`：

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
```

如果 `~/.local/bin` 不在 `PATH` 里，先执行 `export PATH="$HOME/.local/bin:$PATH"`。

**Windows（PowerShell）。** 安装到 `%LOCALAPPDATA%\Programs\ratchet\bin` 并加入用户 `PATH`：

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**Bun（无需全局安装）。** 在 Bun >= 1.4 环境下，`@ratchet-dev/cli` 已发布到 npm，`bunx` 无需全局安装即可运行：

```bash
bunx @ratchet-dev/cli --version
```

在任意命令前加上 `bunx @ratchet-dev/cli` 即可，例如 `bunx @ratchet-dev/cli doctor --offline`。

**或者直接下载二进制。** 每个 release 都提供 `ratchet-darwin-arm64`、`ratchet-darwin-x64`、`ratchet-linux-arm64`、`ratchet-linux-x64`、`ratchet-windows-x64.exe` 和 `SHA256SUMS`。文件列表见 [releases 页面](https://github.com/2982136527/ratchet/releases)。运行前用 `sha256sum -c SHA256SUMS`（Linux）或 `shasum -a 256 -c SHA256SUMS`（macOS）做校验。

**npm（Node >= 20）。** 安装全局包 `@ratchet-dev/cli`，或不想全局安装时在命令前加 `npx @ratchet-dev/cli`（例如 `npx @ratchet-dev/cli doctor --offline`）：

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

接下来在任意仓库里接入 Ratchet 并检查缺少的配置：

```bash
mkdir -p /tmp/ratchet-demo && cd /tmp/ratchet-demo
git init -q -b main
git commit --allow-empty -q -m init
ratchet init --github --repo acme/demo
git add -A && git commit -q -m "chore: adopt Ratchet"
ratchet doctor --offline
```

运行 `init` 前请把 `acme/demo` 换成你自己的 `owner/name`。已有的 `ratchet.yaml` 会被复用，写进去的占位符会一直保留。`init --github` 会生成 `.github/workflows/ratchet-gate.yml`、`ratchet-reviewed-head.yml`、`ratchet-tick.yml`、PR 模板、`ratchet.yaml` 和 `docs/ledger/`。该操作幂等，会复用已有的 `ratchet.yaml` 并向已有的 PR 模板追加缺失段落。若 workflow 被修改过则报错 exit 6，直到加上 `--force` 才覆盖。

新建 `ratchet.yaml` 时，`init --github` 会读取协作者列表来决定 `review.mode`。写权限账号超过 1 个时写入 `approval`。该模式下，`reviewed-head` 要求另一个账号给出 `APPROVED` review，并在 review body 或 PR 评论里写明当前 head。只有 1 个写权限账号时写入 `self-signed`，并提示缺少第二双眼睛。读不到列表时默认写入 `approval`。

`doctor` 会检查 git、token、三个 workflow、PR 模板、ledger 和当前分支的 required checks。出现 error 时以非 0 退出。需要 admin 权限、缺少 token、单写者仓库这类 warning 默认 exit 0，加上 `--strict` 才退出 4。去掉 `--offline` 时，`doctor` 还会请求 GitHub 并校验 token 权限范围。

先用短 SHA 测试门禁：

```bash
ratchet gate verify --sha "$(git rev-parse --short HEAD)"
```

门禁会拒绝这次请求：

```text
[ratchet:gate.bad_sha] --sha must be a full 40-character commit SHA (got 7 characters)
```

换成完整 40 位 SHA 再试：

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

请提供能读 Actions 的 token（`GH_TOKEN` 或 `GITHUB_TOKEN`），并授予 `contents:read` 与 `actions:read` 权限。只有该精确 SHA 是 `main` 的祖先，且在 `main` 上有 completed 并 success 的 `ci` **push** run 时，门禁才会 exit 0。没有 token 时直接 exit 5（`EXTERNAL`），拒绝猜测。这里的 `ci` 指 workflow 的 `name:`，可在 `ratchet.yaml` 的 `gate.required_workflows` 中修改。仓库里找不到对应 workflow 时 exit 3（`workflow_unknown`），并给出修复提示。

所有命令按同一顺序解析凭据：先读 `RATCHET_GITHUB_TOKEN`、`GH_TOKEN` 或 `GITHUB_TOKEN`。如果都没有，再回退到 `gh auth token`。在 CI 里建议设置 `RATCHET_NO_KEYRING=1`，防止缺少 token 时回退读取开发机 keyring。

## 它做什么

### 门禁（Gate）

发布门禁只接受完整的 40 位 SHA，不接受分支名或短 SHA。目标 commit 必须在默认分支上。同时，该精确 commit 上必须有一次 completed 且 success 的 CI run。证据缺失或存在歧义时门禁直接失败关闭。`release-gate` 在建 tag 前跑同一个检查，发布后再核对上传的资产。

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

### Agent-pair 复核

`ratchet.yaml` 中的 `review.mode: agent-pair` 允许另一个 agent 线程复核精确 head。PR body 需要有 `Agent: ... thread CODE` 行。

复核线程运行 `ratchet review sign --pr <n> --head <sha> --by <thread> --ran "<commands>"`，写入 `Reviewed-head`、`Reviewed-by` 和 `## Ran`。

`ratchet merge <pr>` 只在以下条件都成立时 squash merge：PR 打开且 base 是默认分支、当前 head 所有 check 全绿、`Reviewed-head` 等于当前 head、`Reviewed-by` 是线程号且不等于作者线程、`## Ran` 非空。

它证明第二个线程参与过，不证明第二个人类；Studio 把这种复核显示为 amber。

### 账本（Ledger）

ledger 把项目教训放进代码旁边的 YAML 文件里。每次改动都能在 PR diff 里直接 review。每条记录都要写明证据、owner、复查日期和检查方式。

`ratchet ledger lint` 负责校验 schema 和文件体积。单分片超过 150 行，或者最坏会话超过 24KB 时，PR 会直接变红并输出修复指令。

一条教训晋升为 active 规则前，必须有独立事故做支撑，同时记下是谁核对的证据。`second-party` 表示另一个人通过 `--online` 在 GitHub 上核验。`agent` 表示受信 agent 回读了证据并记下核对内容。`self` 表示作者自记，规则生效期间 linter 会标出提示。

```bash
ratchet init
ratchet ledger add --from entry.yaml     # evidence[] 必填；没有事故链接就不入账
ratchet ledger lint                      # schema 或预算违规时 exit 4，不是警告
ratchet ledger promote L-release-0001 --reviewed-by bob --online --pr acme/app#1201 \
  --scope 'src/**' --mechanizable false \
  --reason-code JUDGMENT --manual-question '<question>' --manual-where '<file:line>'
ratchet ledger retire L-release-0001 --reason sunset --by alice
ratchet ledger list --shard release --json
```

### 多写者协作（Crew）

多人或多 agent 共用仓库时，可以用 `init --crew` 搭好权责分工。它会把自动化身份登记到 `docs/ledger/agents.yaml`。同时把每个分片映射到 `.github/CODEOWNERS` 里的 owner。最后还会添加合并后的预算 workflow。

agent 写入的条目必须记录 `author_agent`。lint 会拒绝未登记的 key，也会拒绝给自己签 `verified_by` 的 agent。如果同一个 agent 同时充当作者和独立评审，同样会被拒绝。登记表某行的 `github_handles` 列出了评审人登录名时，晋升会记为 `review_basis: agent`。`ratchet.yaml` 中旧的 `ledger.promotion.agent_handles` 已弃用，非空时会报警告。

条目可以固定 `attested_at_commit`。之后 `ratchet ledger verify` 会重新读取 GitHub。它会核对证据是否存在、commit 是否在默认分支上以及作者是否匹配。登记表格式与错误码见 [docs/crew-mode.zh-CN.md](docs/crew-mode.zh-CN.md)。

### Crew 执行层

`ratchet crew` 是架在 crew mode 之上的 v0.5 执行层：只用本地 git，没有服务器，也没有调度器。

`ratchet crew plan` 写出带 `done_when` 命令的任务，worker 运行 `ratchet crew claim` 获取 `refs/ratchet/lease/<scope-hash>` 下的本地租约，并在 `crew/<id>` 分支的独立 worktree 里工作；租约记录谁持有哪些路径范围，Ratchet 不派活。

`ratchet crew verify` 在该 worktree 中用 `bash -lc` 重放每条 `done_when` 命令，把退出码、耗时、输出尾部与精确 head 写进 `docs/crew/runs/<id>.yaml`。

验证完成后 worker 开 PR，复核的人看记录下来的证据和 diff，之后走常规 review/merge 规则；`ratchet crew release` 解除租约（[docs/crew.zh-CN.md](docs/crew.zh-CN.md)）。

### 定时评审（Tick）

定时评审（tick）从各数据源的 `(at, id)` 水位线开始扫描已合并的改动。扫描后会写出候选教训，并生成 `docs/ticks/<tick_id>.md`。

四个确定性扫描器分别查找 revert、同一问题反复修、main 变红和发布后修复。它们不调用任何模型，同一窗口重跑时输出字节级一致。数据源不可读时直接失败关闭。

每个源都会从水位线往前多扫描 `overlap_hours`，以免漏掉边界事件。报告里的 `window` 行和 `tick_id` 记录实际扫描区间，回填时的 `--since` 只代表事件下界。tick 在 CI 里运行，负责补充证据、提出规则建议，并在同一个 PR 里重建 Studio 页面。带 `--issues` 时，每条候选还会开一个 GitHub issue，正文带同样的证据和 scanner，用账本标记去重，并在候选晋升或退役时关闭。它不能晋升规则、修改 workflow 或合并自己的 PR。详见 [docs/tick.md](docs/tick.md)。

```bash
ratchet tick run --since 2026-12-01T00:00:00Z
```

### 审计（Audit）

`ratchet audit` 读取 ledger 和 GitHub，计算审计指标。指标包括发布满足率、main 变红存量与半衰期、tick 覆盖率与滞后 p95、晋升率与复核依据、ledger 体积、守卫测试覆盖。缺失的数据显示 `unknown`，绝不写成 0。指标未达标时默认是警告（`warn`），加上 `--strict` 后才会返回 exit 4。

```bash
ratchet audit --period 2026-Q4 --json
```

### Studio

`ratchet studio build` 把状态、条目、候选、tick 和审计数字渲染成一页离线 HTML。它调用的函数与 `ratchet ledger lint`、`ratchet audit --offline` 完全相同。绿色代表经过第二方证明，琥珀色代表自记录或 agent 复核。页面会直接统计缺少第二方的条目数，而不会把它们标成 approved。你可以查看本仓库的实时快照 [2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/)，或运行 `ratchet studio build` 生成本地页面。

### Code

`ratchet code` 是跑在终端里的编程 agent。它从 OpenAI 兼容端点或 Anthropic 流式读取模型输出，只给八个工具：`read`、`grep`、`glob`、`write`、`edit`（替换一处完全匹配的字符串）、`bash`、`ask_user` 和 `note`。`write`、`edit`、`bash` 执行前会询问；`note` 只写账本候选，不会变成规则。

每条消息和每个工具结果都会追加到 `.ratchet/local/sessions/<id>.jsonl`，所以可以用 `--resume <id>` 或 `--last` 恢复会话。当 transcript 超过 `code.compact_at` 估算的 token 数（字符数 / 4）时，较早的工具结果会被替换成首尾各 20 行加一个指向该文件的指针；压缩不调用模型。

`bash` 命令执行前，harness 会拿它去匹配 `code.gated_commands`（默认 `git tag`、`git push --tags`、`npm publish`、`gh release create`、`cargo publish`、`docker push`）。命中后会在同一会话里对当前完整 SHA 跑 `ratchet gate verify`；门禁不返回 0，命令就不执行，模型收到的是门禁自己的拒绝信息。权限设置不能覆盖这份清单。

```bash
ratchet code                                    # 交互式会话
ratchet code --print "fix the failing test"     # 一个 prompt 进，assistant 记录出
ratchet code --brief                            # 打印 2 KB process brief 后退出
```

退出码沿用全局表：`0` 正常完成，`1` provider 或运行错误（含 `max_turns`），`2` 用法或配置错误，`7` 发布命令被门禁拒绝，`130` 用户中断。provider key 只从 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY` 读取，不写进 `ratchet.yaml`、session 文件、日志或错误消息。测试和 CI 可以用 `RATCHET_CODE_PROVIDER=fake` 配合 `RATCHET_FAKE_SCRIPT` 回放脚本化会话，不需要 key。配置与隐私边界见 [docs/code.md](docs/code.md)。

## 在 OpenCode 里使用

`plugins/opencode-ratchet` 把三条斜杠命令和发布前的 fail-closed 守卫放进 OpenCode 会话。守卫直接调用同一个 `ratchet` CLI。因此 `ratchet.yaml` 仍然是发布策略的唯一配置处。插件只检查 `ratchet.yaml` 是否存在，从不修改仓库文件。

### 命令

| 命令 | 作用 |
| --- | --- |
| `/ratchet-gate [<sha\|ref>] [--tag <tag>]` | 对 `HEAD` 或指定 ref 跑 `ratchet gate verify`，把判定（失败时含四段式）贴回会话。 |
| `/ratchet-doctor [--offline]` | 跑体检：git、token、workflow、PR 模板、账本、required checks。 |
| `/ratchet-tick [--dry-run]` | 跑一次确定性 tick，列出候选，并说明每个写入的文件。 |

### 守卫

`shell` 工具调用执行前，插件会先读一遍命令文本。只要命令涉及创建 tag、创建 release 或发布包，守卫就会先检查门禁。除非门禁对即将永久化的精确 SHA 返回 exit 0，否则一律拒绝：

| 命令 | 守卫验证什么 |
| --- | --- |
| `git tag <name> [ref]` | `gate verify --sha <ref 或 HEAD> --tag <name>` |
| `gh release create <tag> [--target <完整 sha>]` | tag 指向的提交；release 会创建 tag 时追加 `--tag` |
| `npm publish` / `pnpm` / `yarn` / `bun publish` | `gate verify --sha HEAD` |
| `git push origin <tag>` | tag 指向的提交 |
| `git push --tags` / `--mirror` | 拒绝；一次只推一个 tag |

拒绝信息会给出拦截原因、完整门禁命令、失败成本、修改位置、修改内容和验证方式。只要门禁本身跑不起来，守卫同样直接拦截，绝不放行。这包括缺少二进制、缺少 token、超时、输出无法解析或插件异常。

`git tag -l`、`git tag -d`、`npm publish --dry-run` 及非发布命令不受影响。带有命令替换（`$(...)`、反引号、进程替换）且包含发布命令的调用会被拒绝，因为文本里读不出目标。在 `cd` 之后执行的发布同样会被拒绝，因为门禁检查到的会是另一个仓库。

### 安装

```bash
npm install --save-dev @ratchet-dev/opencode-ratchet
```

该插件将 `ratchet` 0.3.0 或更新版本声明为 peer dependency，OpenCode 启动时会用 Bun 安装 npm 插件。在 `opencode.jsonc` 中启用：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@ratchet-dev/opencode-ratchet",
      "options": { "binary": "ratchet", "timeoutMs": 120000 }
    }
  ]
}
```

也可以从本地目录加载。把 `plugins/opencode-ratchet` 复制到 `.opencode/plugins/opencode-ratchet`，或者让 `"package"` 指向该目录。`binary` 可省略，插件会依次查找 `node_modules/.bin/ratchet`、`dist/ratchet` 和 `PATH` 中的 `ratchet`。`timeoutMs` 默认 120000，仅当项目根目录有 `ratchet.yaml` 时插件才生效。

### 它不是安全边界

钩子与 agent 运行在同一个进程内，进程和配置都由操作者控制。在 OpenCode v2.5.1 上实测，开启 `--auto` 时未通过门禁的 `git tag` 依然会被钩子拦截。但 `--auto` 会跳过权限确认弹窗，因此权限弹窗无法充当安全门禁。从 `opencode.jsonc` 移除插件，或在终端直接执行发布，都会绕过守卫。把操作放进包装脚本（`make release`、`printf … | bash`、`xargs git tag`、`gh api -X POST …/releases`）同样会绕过它。真正的隔离需要靠容器或无写权限凭据的 CI job。在这个环境里，`release-gate` 会在建 tag 前强制执行 `ratchet gate verify`。

插件基于 OpenCode v2（`@opencode/plugin` 2.5.1）构建。它使用 `ctx.tool.hook("execute.before")`（抛出异常即阻断）、`ctx.command.transform` 与 `ctx.session.prompt`。不支持 OpenCode 1.x。

## 它怎么工作

Ratchet 负责运行 gate、ledger、tick 和 audit。调度和任务分配交给上层系统，例如人工评审队列、CI 或「船长/船员」多 agent 团队。Ratchet 本身不调度 agent、不分配任务，也不决定谁来审谁。

```mermaid
flowchart LR
  subgraph M["记忆 · git"]
    L["教训 + 证据 + 水位线"]
    S["规则 + 守卫测试"]
  end
  subgraph C["时钟 · CI"]
    G["精确 SHA 发布门禁<br/>required checks"]
    T["定时 tick<br/>水位线"]
  end
  subgraph J["判断 · harness"]
    R["读 diff、分类、<br/>产出候选"]
  end
  L <-->|"证据可查"| G
  T -->|"开候选 PR"| R
  R -->|"不改规则"| L
  S -->|"机械检查"| G
```

把记忆放在 git 里，每条教训都可 review 也方便迁移。把时钟放在 CI 里，定时 tick 就会按期运行，不用靠人记着。把判断留在 harness 里，更换模型时就不必重写规则和门禁。其中任意一环停摆时，另外两环依然可审计，不会静默放行。

## 和现有方案的关系

| | Ratchet | CI required checks | Review bot | Issue tracker |
| --- | --- | --- | --- | --- |
| 证明什么 | 精确 commit + 审过的 head + 证据 | PR 上的检查通过 | 评论与发现 | 工作状态 |
| 真相源 | git | 平台配置 | bot 服务 | SaaS 数据库 |
| 能挡发布吗 | 能，按精确 SHA | 只挡合并 | 不能 | 不能 |
| 会从事故学习吗 | 会，有证据与晋升 | 不会 | 很弱 | 不会 |
| 换工具后还在吗 | 在 | 绑平台 | 绑 bot | 绑厂商 |

Ratchet 不替代 CI、代码评审或 issue tracker。它把这三者接到一条在发布前必须满足的精确 SHA 规则上。

## 路线图

- **v0.1.0（已发布）。** 完成 `init` 与对接 GitHub 的 `gate verify`（精确 SHA push 证据、祖先检查、tag/release 存在性校验）。同时提供 YAML 账本 schema、`ci` / `reviewed-head` / `release-gate` 以及分支与 tag ruleset。发布物包含五个平台二进制、`SHA256SUMS`、免 sudo 安装脚本 `scripts/install.sh` / `scripts/install.ps1`，以及完整 CLI 命令面（`gate`、`ledger`、确定性 `tick run` S1-S4、`audit`）。
- **v0.2.0 — Crew mode（已发布）。** 支持多个写者共用一本 ledger 和一套门禁，提供内容寻址的条目 ID 和合并后预算强制。同时提供 `docs/ledger/agents.yaml` 身份登记表、agent 条目的 `author_agent` 字段，以及检查证据与提交证明的 `ledger verify`。git 是唯一的共享状态，没有调度器也没有租约（lease）。
- **v0.3.0 — Studio（已发布）。** 新增 `ratchet studio build` 及本地 `ratchet studio serve`，生成单页离线 HTML。它用与 `ledger lint`、`audit --offline` 相同的函数展示账本状态、条目、候选、tick 和审计指标。
- **v0.4.0 — Code 内核（已发布）。** 包含交互式与 `--print` 会话、OpenAI-compatible 与 Anthropic 端点、fake provider、含 `note` 的八个工具、逐工具权限、会话保存/恢复、确定性压缩、2 KB process brief 及发布命令门禁；npm 包 `@ratchet-dev/cli` `0.4.0` 已发布。命令与配置见 [docs/code.md](docs/code.md)。
- **v0.5.0 — Crew 执行层（已发布）。** 新增 `ratchet crew` 的五个子命令（`plan`、`claim`、`verify`、`release`、`status`）：租约是本地 git ref，通过比较并交换更新；`claim` 创建 `crew/<id>` 分支和独立 worktree，`verify` 重放每条 `done_when` 命令并记录 head、退出码、耗时和输出尾部。Ratchet 不调度 agent，也不分配任务。
- **v0.5.0 — 候选 issue（已发布）。** `ratchet tick run --issues` 为每条账本候选开一个 GitHub issue，用账本标记去重；候选晋升或退役时，tick 评论并关闭该 issue。
- **v0.5.0 — Agent-pair 复核（已发布）。** `review.mode: agent-pair`、`ratchet review sign` 与 `ratchet merge <pr>` 证明第二个 agent 线程复核了同一个 head。这证明的是第二个线程，不是第二个人。
- **1.0 — 之后。** 多仓库账本、基于 GitHub App 的 tag 创建，以及从 git 重建的审计面板。

## 贡献

Ratchet 仍处于 pre-release 阶段，命令面刻意保持克制。提交 PR 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。PR 模板要求填写被评审的精确 head，以及你运行了什么、手工破坏了什么、哪些没有测试。任何改变用户可见行为的修改都必须同步更新 `README.md` 和 `README.zh-CN.md`。CI 会检查这两个文件是否成对变更。

## License

MIT。见 [LICENSE](LICENSE)。
