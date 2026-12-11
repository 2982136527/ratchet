# Ratchet（棘轮）

**让正确的事不需要被记住。**
**Make the right thing happen without anyone remembering it.**

[English](README.md) | 简体中文

[![ci](https://github.com/2982136527/ratchet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/2982136527/ratchet/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## 为什么是 Ratchet

agent 可以在几分钟内开出一个 PR。真正昂贵的是后面的事：证明**这个 commit** 被测试过、记住一条规则为什么存在、在三周后认出同一类 bug 又回来了。吞吐一高，纪律就会被吞吐挤掉：CI run 被取消，tag 落在没人验证过的 commit 上，“我测过了”悄悄退化成 happy path。

Ratchet 把这些检查从记忆里搬到仓库里。进步可以一格格往上，但不能悄悄滑回去。

## 它做什么

### 门禁：只发布精确验证过的 commit

发布门禁只接受完整的 40 位 SHA，不接受分支名或短 SHA。这个 commit 必须在默认分支上，并且在该精确 commit 上有一次 completed、success 的 CI run。拿不到证据或证据有歧义时，门禁失败关闭，不猜。建 tag 前验证一次，tag push 后再验证一次。

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

### 账本：和代码一起放在 git 里的教训

账本放在代码旁边：每条教训都有证据、owner、复查日期和检查方式。它是可 review 的 diff，不是 wiki。linter 会强制 schema 和严格的分片预算，防止账本长成第二个没人读的知识库。教训晋升为硬规则需要独立事件，不靠“我觉得这条很重要”。预算超限是硬失败：单分片超过 150 行、或最坏会话超过 24KB，PR 直接变红并给出修复指令，因为超预算的账本会被之后每一次会话加载。晋升必须能追到真实评审，并写清是谁复核的：`second-party`（另一个人，用 `--online` 由 GitHub 证明 PR 作者、复核人与权限）、`agent`（受信 agent 回读证据并写下核对内容）、`self`（作者自己的记录，规则 active 期间 linter 会报警告）。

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

### Crew：多个写者，一个账本

`init --crew` 把自动化身份登记到 `docs/ledger/agents.yaml`，把每个分片映射到
`.github/CODEOWNERS` 里的 owner，并加一个合并后的预算 workflow。agent 写的条目记录
`author_agent`；lint 会拒绝未登记的 key、给自己签 `verified_by` 的 agent，以及同时充当作者和
独立评审的 agent。登记表也决定 reviewer 是不是 agent：写在某行 `github_handles` 里的登录会记
`review_basis: agent`，而 `ratchet.yaml` 里旧的 `ledger.promotion.agent_handles` 已弃用，非空时报警告。
条目可以钉 `attested_at_commit`，`ratchet ledger verify` 重新读 GitHub，
检查证据是否还在、commit 是否在默认分支上、作者是否与条目一致。登记表格式与错误码见 [docs/crew-mode.zh-CN.md](docs/crew-mode.zh-CN.md)。

### Tick：按钟点评审已经合并的工作

定时评审从水位线开始，读窗口内所有已合并的改动，写出候选教训和 `docs/ticks/<tick_id>.md`。四个确定性扫描器（revert、同一问题反复修、main 变红、发布后修复）不调用任何模型。每个源有自己的 `(at, id)` 水位线；同一窗口重跑字节级一致；源读不到时 fail closed，不假装窗口是空的。报告里的 `window` 行和 `tick_id` 是真正扫描的区间——每个源都会从水位线再往前退 `overlap_hours`——所以回填时 `--since` 只是事件下界，不是扫描起点。tick 可以补证据、提规则建议；不能晋升规则、不能改 workflow、不能合并自己的产物。时钟在 CI 里，不需要谁记得去跑。

```bash
ratchet tick run --since 2026-12-01T00:00:00Z
```

### Audit：重算六个数字

`ratchet audit` 读账本和 GitHub，报告发布满足率、main 红存量与半衰期、tick 覆盖率与滞后 p95、晋升率、账本体积、守卫测试覆盖。数据缺失显示 `unknown`，绝不写成 0。阈值默认只观察：不达标显示 `warn`；`--strict` 才变成 exit 4。

```bash
ratchet audit --period 2026-Q4 --json
```

### Studio：不打开 YAML 也能看账本

`ratchet studio build` 把账本渲染成一页离线 HTML：状态、条目、候选、tick 和六个审计数字，全部来自
与 `ratchet ledger lint`、`ratchet audit --offline` 相同的函数。绿色表示有第二方证明；琥珀色表示
自记录或 agent 复核，页面会数出缺少第二方的条目，而不是把它们叫成 approved。看本仓库的实时快照：
[2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/)，或用
`ratchet studio build` 构建自己的。

### Code：交不出证据就不允许发布的 agent

`ratchet code` 是 v0.4 的终端编程 harness，支持 OpenAI 兼容与 Anthropic 两个 provider，并仅提供一组精简工具：`read`、`write`、`edit`、`grep`、`glob`、`bash`、
`ask_user` 和 `note`。默认权限下，`write`、`edit` 与 `bash` 在写文件或执行 shell 命令前会先打印
diff 或完整命令并询问确认，同时每条完整消息与工具结果都会追加保存到本地可恢复的 session 文件中。
命中 `code.gated_commands` 的发布命令（默认包含 `git tag`、`git push --tags`、`npm publish`、
`gh release create`、`cargo publish` 和 `docker push`）不能被工具权限覆盖，必须在同一轮内通过
`ratchet gate verify` 对当前精确 `HEAD` 的验证后才能执行。provider key（`OPENAI_API_KEY`、
`ANTHROPIC_API_KEY`）只从环境变量读取，不会写入 `ratchet.yaml`、session 文件、日志或错误输出；
详细配置、端点规则、process brief 与隐私边界见 [docs/code.zh-CN.md](docs/code.zh-CN.md)。

## Ratchet 在什么位置

Ratchet 是执行与验证平面，不是编排器。它负责精确 SHA 的门禁、放在 git 里的账本，以及按钟点评审已合并工作的 tick；任何编排器——人工评审队列、CI，或「船长/船员」式的多 agent 团队——都坐在它上面调用这些操作，Ratchet 自己不调度 agent、不派活、也不决定谁审谁。v0.1 是 CLI + CI；v0.2 加上多写者共用一个账本的 crew 语义，但仍然没有调度器。v0.3 加上 Studio——把账本渲染成离线
页面的阅读层；桌面客户端更晚。

## 30 秒快速开始

五条路，任选一条。安装脚本、release 二进制和 `bunx` 不需要 sudo；`npm install -g` 可能需要可写的
npm prefix。

**安装脚本 — macOS 与 Linux。** 下载对应平台的 release 二进制，校验 `SHA256SUMS` 后装到
`~/.local/bin`：

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
```

**Windows — PowerShell。** 装到 `%LOCALAPPDATA%\Programs\ratchet\bin`，并加入用户 `PATH`：

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**有 Bun，不下载二进制。** Bun >= 1.4 时直接从仓库运行 CLI：

```bash
bunx --bun github:2982136527/ratchet --version
```

**或者直接下二进制。** 每个 release 都带 `ratchet-darwin-arm64`、`ratchet-darwin-x64`、
`ratchet-linux-arm64`、`ratchet-linux-x64`、`ratchet-windows-x64.exe` 与 `SHA256SUMS`，见
[releases 页面](https://github.com/2982136527/ratchet/releases)。运行前先校验：
`sha256sum -c SHA256SUMS`（Linux）或 `shasum -a 256 -c SHA256SUMS`（macOS）。

**npm — Node >= 20。** `@ratchet-dev/cli` 已发布到 npm registry：

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

不想全局安装时，每条命令前加 `npx @ratchet-dev/cli`，例如 `npx @ratchet-dev/cli doctor --offline`。

然后在任意仓库里，两条命令接好门禁并告诉你还缺什么：

```bash
mkdir -p /tmp/ratchet-demo && cd /tmp/ratchet-demo
git init -q -b main
git commit --allow-empty -q -m init
ratchet init --github --repo acme/demo
git add -A && git commit -q -m "chore: adopt Ratchet"
ratchet doctor --offline
```

运行 `init` 前把 `acme/demo` 换成你自己的 `owner/name`：已有的 `ratchet.yaml` 会被复用，现在写进去的
占位符会一直留着。

`init --github` 会写 `.github/workflows/ratchet-gate.yml`、`ratchet-reviewed-head.yml`、
`ratchet-tick.yml`、PR 模板、`ratchet.yaml` 和 `docs/ledger/`。它幂等：已有的
`ratchet.yaml` 复用，已有的 PR 模板只追加缺失的段，被改过的 workflow 算冲突（exit 6），
`--force` 才覆盖。`doctor` 检查 git、token、三个 workflow、模板、账本和当前分支的
required checks。error 非 0 退出；warning（需要 admin、缺 token、仓库只有一个写权限账号）默认 exit 0，加 `--strict` 才变 4。
不加 `--offline` 时还会调 GitHub 验证 token 的权限。

`init --github` 会读协作者列表来决定 `review.mode`：>1 个写权限账号 → `approval`（reviewed-head
要求另一个账号 APPROVED，并在 review body 或 PR 评论里写当前 head）；正好 1 个 → `self-signed`，
并说明没有第二双眼睛；读不到 → `approval` 安全默认。已有的 `ratchet.yaml` 不会被改写。

门禁本身还是一条命令。先拿短 SHA 问它：

```bash
ratchet gate verify --sha "$(git rev-parse --short HEAD)"
```

你会看到一次拒绝，这正是产品在工作：

```text
[ratchet:gate.bad_sha] --sha must be a full 40-character commit SHA (got 7 characters)
```

换成完整 SHA：

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

有能读 Actions 的 token（`GH_TOKEN` 或 `GITHUB_TOKEN`，需要 `contents:read` 与 `actions:read`）时，
门禁会查询 GitHub：只有该精确 SHA 在 `main` 上有 completed/success 的 `ci` **push** run、且是
`main` 的祖先，才 exit 0。没有 token 时 exit 5（EXTERNAL）——它拒绝猜。

这里的 `ci` 指 workflow 的 `name:`，不是文件名，也不是 job 名。测试 workflow 叫别的名字时，先在
`ratchet.yaml` 里改 `gate.required_workflows`；仓库里没有匹配的 workflow 时 exit 3
（`workflow_unknown`），消息里带修法——这是配置错误，不是一次绿色通过。

所有命令用同一个解析器：先读 `RATCHET_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`，都没有才回退到
`gh auth token`。CI 里设 `RATCHET_NO_KEYRING=1`，避免 token 缺失时隐式依赖开发机的 keyring。

如果 `~/.local/bin` 不在 `PATH` 里，加上它（`export PATH="$HOME/.local/bin:$PATH"`）。用 `bunx`
路线时，每条命令前加 `bunx --bun github:2982136527/ratchet`，例如
`bunx --bun github:2982136527/ratchet gate verify --sha <40-hex>`。

## 在 OpenCode 里使用

`plugins/opencode-ratchet` 把 Ratchet 放到 agent 已经工作的地方：三条斜杠命令，以及发布命令前的
fail-closed 守卫。守卫调用同一个 CLI，`ratchet.yaml` 仍是发布策略的唯一配置处；插件只检查它存在，
从不写仓库。

### 命令

| 命令 | 作用 |
| --- | --- |
| `/ratchet-gate [<sha\|ref>] [--tag <tag>]` | 对 `HEAD` 或指定 ref 跑 `ratchet gate verify`，把判定（失败时含四段式）贴回会话。 |
| `/ratchet-doctor [--offline]` | 跑体检：git、token、workflow、PR 模板、账本、required checks。 |
| `/ratchet-tick [--dry-run]` | 跑一次确定性 tick，列出候选，并说明每个写入的文件。 |

### 守卫

`shell` 调用执行前，插件读取命令。只要它会创建 tag、创建 release 或发布包，就必须先让门禁对「将要
永久化的精确 SHA」exit 0，否则拒绝：

| 命令 | 守卫验证什么 |
| --- | --- |
| `git tag <name> [ref]` | `gate verify --sha <ref 或 HEAD> --tag <name>` |
| `gh release create <tag> [--target <完整 sha>]` | tag 指向的提交；release 会创建 tag 时追加 `--tag` |
| `npm publish` / `pnpm` / `yarn` / `bun publish` | `gate verify --sha HEAD` |
| `git push origin <tag>` | tag 指向的提交 |
| `git push --tags` / `--mirror` | 拒绝；一次只推一个 tag |

拒绝消息是指令：拦了什么、要跑的完整门禁命令、为什么贵、改哪里、要写什么、怎么验证。门禁跑不起来
——二进制缺失、没有 token、超时、输出读不懂、插件自身异常——一律拒绝，绝不落回放行。

`git tag -l`、`git tag -d`、`npm publish --dry-run` 以及不发布的命令不受影响。使用命令替换
（`$(...)`、反引号、进程替换）且提到发布命令的调用会被拒绝，因为无法从文本读出目标；在 `cd`
之后执行的发布同样被拒绝，因为门禁会检查到另一个仓库。

### 安装

```bash
npm install --save-dev @ratchet-dev/opencode-ratchet
```

它要求 `ratchet` 0.3.0 或更新（写在 peer dependency 里）；OpenCode 启动时用 Bun 安装 npm 插件。
在 `opencode.jsonc` 里启用：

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

从 checkout 本地加载也可以：把 `plugins/opencode-ratchet` 复制到
`.opencode/plugins/opencode-ratchet`，或用 `"package"` 指向该目录。

`binary` 可省略：省略时依次找 `node_modules/.bin/ratchet`、`dist/ratchet`、`PATH` 上的
`ratchet`。`timeoutMs` 默认 120000。只在项目根有 `ratchet.yaml` 时生效。

### 它不是安全边界

钩子和 agent 在同一个进程里，进程与配置都由操作者掌握。OpenCode v2.5.1 上，`--auto` 下钩子仍然
阻断（实测：带 `--auto` 时未过门禁的 `git tag` 仍被拒绝），但 `--auto` 会跳过权限确认，所以权限
确认不是门禁。把插件从 `opencode.jsonc` 移除、在终端里跑发布、或把它藏进包装脚本
（`make release`、`printf … | bash`、`xargs git tag`、`gh api -X POST …/releases`）都能绕过。
真正的隔离是容器或无写权限凭据的 CI job，并且 tag 创建前仍由 `release-gate` 强制
`ratchet gate verify`。

接口基于 OpenCode v2（`@opencode/plugin` 2.5.1）：`ctx.tool.hook("execute.before")`（抛错即阻断）、
`ctx.command.transform`、`ctx.session.prompt`。不支持 OpenCode 1.x。

## 它怎么工作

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

记忆放在 git 里，所以可 review、可迁移。时钟放在 CI 里，所以不需要谁记得。判断放在 harness 里，所以换模型不用重写规则和门禁。任何一方停摆，另外两方仍然可审计，而不是静默通过。

## 和现有方案的关系

| | Ratchet | CI required checks | Review bot | Issue tracker |
| --- | --- | --- | --- | --- |
| 证明什么 | 精确 commit + 审过的 head + 证据 | PR 上的检查通过 | 评论与发现 | 工作状态 |
| 真相源 | git | 平台配置 | bot 服务 | SaaS 数据库 |
| 能挡发布吗 | 能，按精确 SHA | 只挡合并 | 不能 | 不能 |
| 会从事故学习吗 | 会，有证据与晋升 | 不会 | 很弱 | 不会 |
| 换工具后还在吗 | 在 | 绑平台 | 绑 bot | 绑厂商 |

Ratchet 不替代 CI、review 或 issue tracker。它把这三者接到一条在发布时无法争辩的规则上。

## 路线图

- **v0.1 — v0.1.0。** `init`、接 GitHub 的 `gate verify`（精确 SHA 的 push 证据、祖先、tag/release
  不存在）、YAML 账本 schema、`ci` / `reviewed-head` / `release-gate`、分支与 tag ruleset 已就位。
  每个 release 带五个平台的二进制与 `SHA256SUMS`，安装走免 sudo 的 `scripts/install.sh` /
  `scripts/install.ps1`。v0.1 的命令面（gate、ledger、确定性 `tick run` S1-S4、`audit`）已经实现；
  生成 workflow 与 preset 是下一步。
- **v0.2 — 加固。** 带红证明的守卫测试、账本查询命令、merge queue 集成、第一次季度审计。
  - **Crew mode（v0.2，未发布）。** 多个 agent 共用一本账本与同一套门禁：内容寻址的条目 ID、
    合并后的预算强制、自动化身份登记表、每条 agent 写入都记 `author_agent`，以及用
    `ledger verify` 重查证据与证明。没有 claim/lease，也没有调度器；git 仍是唯一的协调原语。
- **v0.3 — Studio（未发布）。** 给不写 CI 的人的一页离线页面：读账本、证据、候选、tick 和审计数字，
  并看清哪些复核声明被证明。它是渲染器，不是托管面板；桌面客户端更晚。
- **v0.4 — Code 内核（未发布）。** 交互式与 `--print` 会话，支持 OpenAI 兼容、Anthropic，以及 CI
  用的脚本化 `fake` provider：含 `note` 的八个工具、逐工具权限、session 保存/恢复、确定性压缩、
  2 KB process brief，以及无法靠说服绕过的发布命令门禁。
- **1.0 — 之后。** 多仓库账本、用 App 创建 tag、从 git 重建的审计面板。

## 贡献

Ratchet 还在 pre-release，命令面故意很小。开 PR 前先读 [CONTRIBUTING.md](CONTRIBUTING.md)。PR 模板要求写清被评审的精确 head，以及跑了什么、手工破了什么、没试什么。任何改变用户可见行为的改动都要同时更新 `README.md` 和 `README.zh-CN.md`；CI 会检查这对文件是否一起改。

## License

MIT。见 [LICENSE](LICENSE)。
