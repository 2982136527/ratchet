# Ratchet v0.1 产品需求文档

> 状态：v0.1 规格冻结（2026-12-11）· 读者：实现工程师、试点仓库维护者、审计者
> 关联文档：[CLI 契约](cli.md) · [数据模型](data-model.md) · `docs/architecture.md`（bootstrap 所有，待并入）
> 本文定义**用户可见行为与外部契约**；模块边界与运行时拓扑以 `docs/architecture.md` 为准，落盘字段以 `docs/data-model.md` 为准，命令面以 `docs/cli.md` 为准。

---

## 1. 一句话与三条主张

**Ratchet 是一个跑在仓库和 CI 里的命令行工具，让「发布必须测过、教训必须落地、评审必须按时发生」不依赖任何人的记忆。**

三条主张，对应三个命令族：

1. **精确 SHA 才算绿。** `ratchet gate verify --sha <40位>` 只承认该 SHA 上、指定事件（push / pull_request / merge_group）的 `completed/success` 运行；后续提交绿过不算，`skipped`/`neutral` 不算。非绿 SHA 打不了 tag。
2. **账本随代码走。** 教训以结构化 entry 存在 `docs/ledger/`，和代码一起 review；有证据、有预算、有晋升、有退役、可重建。`ratchet ledger lint` 在预算超限时让 PR 变红，不是警告。
3. **tick 只产候选。** 定时作业按源水位线扫描增量，产出候选条目 + 报告 + 水位线三件套；不改规则、不改门禁、不合并、不修代码。

第四件事是审计：`ratchet audit` 从仓库文件 + GitHub API 重算指标，回答「最近 10 个 release 是否都在精确 SHA 上绿过」「tick 有没有漏 PR」「账本有没有超预算」「例外有没有到期」。

---

## 2. 问题：三种静默失效

调研对象 magpie 的公开数据给出了一组可复核的失效模式（一手统计见调研报告 FINAL.md、magpie-gate-harness.md；报告在 Captain drive，不随本仓库发布）：

| 失效 | 证据（调研基线） | 后果 |
| --- | --- | --- |
| **发布门禁靠自觉** | 2026-10-05 的 170 个 tag 中，只有 13 个（7.6%）在 tag commit 上全套 CI success；130 个被下一次 push 取消 | 发出去的树没被完整测过；返修发生在用户侧 |
| **规则文本不等于执行** | ruleset 只有 deletion + non_fast_forward，没有 required checks；门禁纪律只硬了约 16 天，10 月底发版量回到 175/天 | 规则还在，执行没了，且没人发现 |
| **账本靠人记得** | `LESSONS.md` 单文件 135KB / 2314 行；`reviewed-through` 水位线停在 10-13，内容写到 12-10 | 入口税越来越高，增量评审静默停摆 |
| **持续被记成复发** | 同一个未修问题按天记 `Seen`，时间越久越像「反复发生」 | 晋升条件被时间伪造，规则写出来不可执行 |

这些不是 magpie 独有的问题，而是**任何「文档 + 提醒 + 好人」组合的默认结局**。Ratchet 不试图让人更自律，只把其中三段变成机械事实：

- 「发布前等绿」→ 非绿 SHA 在平台层打不了 tag（tag ruleset + release gate；admin 绕过会留审计记录）。
- 「今晚评审」→ CI schedule 自己醒，水位线自己前进，未合并的 tick 不算跑过。
- 「同类别再犯」→ 规则有 ID、证据、状态、预算、退役，能变成跑不过的测试。

---

## 3. 用户故事

### 3.1 发布负责人（单人维护 + agent 写码）

**场景**：agent 每天开 5–15 个 PR，合并很快；发版时凭印象挑一个「看起来绿」的提交打 tag。
**不用会怎样**：tag 指向的树没跑过完整测试；用户在 24 小时内遇到回归，再发一个 fix release。调研基线里，发布后 24 小时内返修的比例约 24%（magpie 10-05 前后）。
**用了之后**：发版入口只有一个 `workflow_dispatch`，输入完整 40 位 SHA；`ratchet gate verify --sha ... --tag v0.1.1` 拒绝任何非精确绿、非 main 祖先、tag 已存在的请求。例外由 admin 在平台执行，并留下第二人批准、有到期日的 break-glass 记录；`gate verify` 本身**永不因例外返回 0**。没有第二人时，门禁没有例外通道——这是有意的。
**验收**：最近 10 个 release 的发布满足率 100%，未记录绕过 0。

### 3.2 审查 agent 代码的人

**场景**：PR 描述很长，测试只改了快照；review 变成点「approve」。
**不用会怎样**：同一个坑第二次出现时，仍然靠某个人记得上次修过；第三次出现时，大家开始说「这个模块一直这样」。
**用了之后**：同类问题在账本里只有一条 entry（`class_key` 唯一），第二次事件追加 evidence 而不是新建；三个独立日期或一个 S1 后晋升为 rule，再机械化成一个 guard。guard 失败消息直接写「为什么贵、改哪里、要写什么、怎么验证」。
**验收**：抽 10 条 `seen`，日期都能对应独立证据；至少 2 个 guard 在旧代码上必红、新代码上绿。

### 3.3 值班 / on-call

**场景**：main 红了三天，发布被堵，但没人开 issue，因为「反正有人在看」。
**不用会怎样**：红的存量上升，修复被插队；发布要么延期，要么绕过门禁。
**用了之后**：tick 的 S3 扫描器按 required check 名 + 失败签名聚合，记录 first-red / last-green；候选进入账本，报告列全量 merged PR 的分类。red 存量与半衰期进审计。
**验收**：tick 窗口覆盖 100% merged PR；滞后 p95 < 48h；重跑幂等。

### 3.4 新成员 / 接手的 agent

**场景**：进入一个子系统，不知道历史上踩过什么坑。
**不用会怎样**：把 135KB 的教训文件塞进上下文，或者干脆不读；重复已知错误。
**用了之后**：`AGENTS.md` 只做路由（<200 行），按子系统加载一个分片（≤150 行）；`ratchet ledger list --shard runtime/queue` 给出该子系统的规则、证据、守卫状态。最坏会话加载 ≤24KB / 450 行。
**验收**：只改一个子系统时，agent 加载的账本体积 ≤24KB；`ledger lint` 对超预算 PR 返回 4。

### 3.5 规则 owner 与审计者

**场景**：季度审计要回答「哪些规则还有效、哪些例外该关了」。
**不用会怎样**：规则只增不减，账本变成考古层；例外永久有效。
**用了之后**：`ratchet audit --period 2027-Q1` 输出六项指标、晋升/退役清单、到期条目、break-glass 状态；`--strict` 在任何例外过期时返回 4。审计抽样 10% 晋升 + 5% findings，可复现率 ≥90%。
**验收**：季度裁决率 ≥10%、退役/合并 ≥5%；0 条无证据 entry；过期例外 0。

---

## 4. 产品形态与运行位置

```
┌─ 记忆平面（git）──────────────┐   ┌─ 时钟平面（GitHub Actions）──┐   ┌─ 判断平面（人/agent）──────┐
│ docs/ledger/                 │   │ schedule / workflow_dispatch  │   │ tick 的扫描与分类           │
│ ratchet.yaml                 │◄──│ required checks / rulesets    │──►│ 晋升/退役的人工判断         │
│ 证据 = commit/PR/issue/run   │   │ tag 只落在精确绿 SHA          │   │ guard 骨架与红证明          │
└──────────────────────────────┘   └───────────────────────────────┘   └────────────────────────────┘
```

- **记忆在 git**：账本是仓库文件，真相源唯一；SQLite/面板/索引都可重建（v0.1 不建）。
- **时钟在 CI**：tick 由 Actions schedule 或 `workflow_dispatch` 驱动；CLI 本身不常驻、不轮询、不起服务。
- **判断在人/agent**：晋升、退役、break-glass 批准必须由人完成；v0.1 的 tick 不做模型分类（见 §5.3）。

**形态**：单个静态二进制 `ratchet`（Bun 编译），无守护进程、无数据库、无网络服务。CI 里以 `ratchet` 命令或 composite action 调用。

---

## 5. v0.1 能力边界

原则：**每个能力都要说清「做什么」「不做什么」「验收什么」**。不做的部分不是以后再说，而是 v0.1 的显式边界。

### 5.1 Gate（门禁）

| | 内容 |
| --- | --- |
| **做** | `gate verify`：精确 SHA 的 release-green 判定；main 祖先判定；tag/release 不存在判定；PR / merge_group / push 三种事件分开查询；`--json` 输出证据；失败消息即修复指令。生成 `ratchet-gate.yml` / `ratchet-reviewed-head.yml`，给出 ruleset 的 `gh api` 命令（`init --apply` 可选执行）。 |
| **不做** | 不自动创建/修改 ruleset（除非显式 `--apply` 且有 admin）；不替代 CI，不跑测试；不实现 merge queue 配置（只校验并给出建议）；不支持 GitHub Enterprise Server（v0.1 只支持 github.com）；不做 tag 签名。 |
| **验收** | cancelled / skipped / neutral / timed_out / 旧 SHA / 非 push 事件 / 非 main 祖先，全部拒绝，退出码非 0；`--json` 中每个 workflow 的 run id、conclusion、event、head_branch 可复核；负例至少 6/6 通过（cancelled、skipped、neutral、旧 SHA、非 main 祖先、tag 已存在）。 |

关键谓词（完整算法见 [cli.md §4](cli.md)）：

```
release_green(sha, workflow) :=
  ∃ run: run.head_sha == sha
      ∧ run.event == "push"
      ∧ run.head_branch == default_branch
      ∧ run.status == "completed"
      ∧ run.conclusion == "success"
```

`skipped`、`neutral`、`cancelled`、`timed_out`、`action_required`、`stale`、`startup_failure` 一律不是绿。**后续提交绿过，不能证明这个 SHA 被测过。**

### 5.2 Ledger（账本）

| | 内容 |
| --- | --- |
| **做** | `add` / `observe` / `verify` / `list` / `promote` / `retire` / `lint`；entry / rule / shard / watermark / guard 的 schema 与校验；Seen 与 Open since 分离；预算硬失败；ID 稳定且不复用；墓碑与审计事件；`--json`。 |
| **不做** | 不是 issue tracker：没有 assignee（个人）、due date、priority、评论线程、任意标签；不做自动晋升/自动退役（v0.1 必须人执行）；不做跨仓库聚合；不做 Markdown 批量回填（v0.2）；不建数据库/面板。 |
| **验收** | 8 类坏条目全部被 lint 拒绝；预算超限 exit 4；`open_since` 带 `dates[]` 被拒；`seen` 缺日期被拒；晋升缺第二人复核被拒；退役保留墓碑。 |

**账本不是工作队列。** `docs/ledger/README.md` 第一句必须写明这一点；lint 拒绝禁用字段（见 [data-model.md §10](data-model.md) 的 `forbidden.field`）。

### 5.3 Tick（定时评审）

| | 内容 |
| --- | --- |
| **做** | 按源水位线的增量扫描；四个确定性信号：S1 revert、S2 同一 issue 多次修复、S3 red-on-main、S4 发布后窗口内 fix release；产出候选（新建 / 追加证据 / 验证持续 / 建议晋升）；写 tick 报告（md + json）与水位线；幂等；部分失败按源隔离；成本/API 调用预算；`--dry-run`。 |
| **不做** | 不调用模型（v0.1 无 LLM 分类、无 token 成本）；不做 S5「review 漏掉的验证」（噪声最高，v0.2 再评估）；不直接改 `rules.yaml`、不改 workflow/ruleset、不合并、不修代码；不创建远端 PR（由生成的 workflow 负责提交分支和开 PR）；不跨仓库。 |
| **验收** | 同一窗口跑 3 次，输出字节级一致（除 `started_at`/`finished_at` 与 `tick_id` 的时间部分）；窗口内每个 merged PR 都有 `reviewed` 或 `excluded` 分类；水位线只在源成功后前进；72h 空窗补跑无重复候选；tick PR 不含 `rules.yaml` 变更。 |

tick 的「形式主义」防线：`classified_prs + excluded_prs == merged_prs` 是硬校验；覆盖率 < `tick.coverage_target`（默认 1.0：每个 merged PR 都必须有分类或排除理由）时 exit 4；连续两个季度有效发现密度 <3/100 时，审计报告建议停掉该信号源，而不是继续跑。

### 5.4 Audit（审计）

| | 内容 |
| --- | --- |
| **做** | 从仓库文件 + GitHub API 重算：release 满足率、tick 覆盖与滞后、晋升率、账本体积、守卫转化率、break-glass 到期；输出 Markdown / JSON；`--strict` 在核心指标 unknown 或例外过期时 exit 4；`--out` 写季度报告。 |
| **不做** | 不读组织级 audit log（v0.1 token 通常没有 `read:audit_log`；绕过次数报告 `unknown` 而不是 0）；不做 Grafana/面板；不写账本状态；不做个人绩效统计。 |
| **验收** | 六项指标都能由第二个人用同一命令复现，差异为 0；分母为 0 时显示 `n/a`，不显示 0%；`sources[]` 列出每个数据源的新鲜度；数据缺失时明确 `unknown`。 |

### 5.5 全局非目标（v0.1 明确不做）

- 不做 UI（Web/桌面/IDE 插件）。
- 不做数据库（SQLite 也不做；文件是唯一真相）。
- 不做自动修代码、自动改规则、自动晋升/退役。
- 不做托管服务、不做 SaaS、不引入付费依赖。
- 不做跨仓库聚合、不做组织级 ruleset 自动铺设。
- 不做 GitHub Enterprise Server / GitLab / 其他平台。
- 不做模型评测，不比较模型好坏。

---

## 6. GitHub 集成契约

> 这一节是 `ratchet init` 生成物与 `ratchet gate verify` 查询口径的**唯一依据**。实现与文档冲突时，以本节为准。

### 6.1 生成的 workflow

| 文件 | 名称 / job | 触发 | 作用 |
| --- | --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | workflow `name: ratchet-gate`；job id `gate`，job `name: ratchet-gate` | `pull_request`、`merge_group`、`push`(main)、`workflow_dispatch` | 调 `ratchet gate verify`；**不得有 `paths` 过滤，不得被 `if` 跳过** |
| `.github/workflows/ratchet-reviewed-head.yml` | workflow `name: ratchet-reviewed-head`；job `name: ratchet-reviewed-head` | `pull_request`（`edited`、`synchronize`、`opened`、`reopened`） | 校验 PR body 最后一个 `Reviewed-head: <40hex>` == 当前 head |
| `.github/workflows/ratchet-tick.yml` | `ratchet-tick` | `schedule` + `workflow_dispatch` | 跑 `ratchet tick run --strict`，把产物提交到 `ratchet/tick/<tick_id>` 分支并开 PR |
| `.github/workflows/ratchet-audit.yml` | `ratchet-audit` | 每周 `schedule` + `workflow_dispatch` | 跑 `ratchet audit --strict`，上传 artifact；可选开报告 PR |

> **bootstrap 过渡（2026-12-11）：** 本仓库当前的 required checks 是 `ci`、`reviewed-head`、
> `readme-pair`，不是上表的 `ratchet-gate` / `ratchet-reviewed-head`。`ci` 负责 lint/test/build
> 并产出精确 SHA 的 release-green 证据；`ratchet-gate` 是未来消费这份证据的 PR 检查，两者不是
> 同一个谓词。改名会短暂移除 required check 并卡住合并，所以 v0.1 bootstrap 保留现有名字；
> 迁移顺序见 [ADR-0003](decisions/0003-check-names.md)。

**事件口径必须分开**（混用会把「PR 上跑过」当成「main 上跑过」）：

| 场景 | `event` | `head_sha` | `head_branch` |
| --- | --- | --- | --- |
| PR 门禁 | `pull_request` | PR head SHA | PR head 分支 |
| merge queue | `merge_group` | merge group SHA | `gh-readonly-queue/...` |
| main 发布门禁 | `push` | main 上的提交 SHA | `main`（默认分支） |

`gate verify` 的默认事件是 `push`；PR 场景必须显式 `--event pull_request --pr <number>`，merge queue 必须 `--event merge_group`。

### 6.2 Ruleset 契约

**main 分支**（`ratchet init` 打印，`--apply` 可选执行）：

- 要求 PR 合并；禁止直接 push；禁止 force push；禁止删除。
- required status checks：**bootstrap 实际为 `ci`、`reviewed-head`、`readme-pair`**；v0.1 目标为
  `ratchet-gate`、`ratchet-reviewed-head`（迁移条件见 [ADR-0003](decisions/0003-check-names.md)）。
- 要求 1 个 approval；dismiss stale approvals；require approval of the most recent push；require conversation resolution。
- bypass 列表：只允许组织 admin 角色（显式列出，不默认给 bot）。

> **bootstrap 过渡：** 当前仓库是单人维护，required approval 为 0（CODEOWNERS 已声明，但未强制）。
> 残余缺口见 [gates.md §8](../gates.md) 与 [ADR-0001](decisions/0001-bootstrap.md)。

**tag `v*`**：

- 只有 release bot（GitHub App）能创建 `v*`；禁止 update/delete；bypass 为空。
- tag 必须指向一个**已通过 release-green 的完整 40 位 SHA**；不允许本地 `git tag && git push`。
- 已存在的 tag 永不移动/覆盖；发布错了发下一个 patch。

> **bootstrap 过渡：** 当前 tag ruleset 只禁 update，未把 `v*` 创建限制到 release bot
> （不引入 App/PAT secret）；创建仍靠 release-gate 验证兜底。见 [gates.md §8](../gates.md)。

**边界要说清**：「不可绕过」只对没有 admin 权限的人成立。admin 仍可改 ruleset/强制合并，但会留下审计记录，并且必须补一条 break-glass（有第二人、有到期日）。break-glass 是**记录**，不是放行开关：`gate verify` 不会因为它返回 0；绕过由 admin 在平台完成，审计负责把例外单列。规格要求的是**可审计的例外**，不是「物理上永远不可能」。

**门禁自身的保护**：`.github/workflows/**`、`docs/ledger/guards.yaml`、`ratchet.yaml` 走 CODEOWNERS，改动需要 owner review；release workflow 放在 protected environment 后面。否则一个改 workflow 的 PR 就能把门禁关掉。

### 6.3 check-runs 语义

| GitHub 状态 | 是否算绿 | 说明 |
| --- | --- | --- |
| `status=completed`, `conclusion=success` | ✅ | 唯一算绿的状态 |
| `conclusion=skipped` | ❌ | 没跑，不算通过 |
| `conclusion=neutral` | ❌ | 不算通过 |
| `conclusion=cancelled` | ❌ | 取消不是红也不是绿；单独记取消率 |
| `conclusion=timed_out` | ❌ | 超时视为红 |
| `conclusion=action_required` / `stale` / `startup_failure` | ❌ | 都不是绿 |
| 只有 `pull_request` 事件的绿 | ❌ | 发布只认 `push` + 默认分支 |
| PR 事件下 run 关联到 merge commit | 允许，但必须 `run.pull_requests[].number == PR`（旧 API 无 `pull_requests[]` 时才按 head sha） | `gate verify --event pull_request` 必须给 `--pr`，按 `pull_requests[]` 过滤（created 窗口 7 天）；不接受用 merge commit 冒充 PR head |
| 同一 SHA 的后续提交绿 | ❌ | 不是这棵树被测过 |
| 同一 run 重跑 | 以最新 attempt 的 conclusion 为准 | run id 不变 |

分页：push/merge_group 按 `head_sha` 查询，PR 按 head ref 查询，`per_page=100`，找到合格 run 即停止；查询失败或限流按外部错误退出 5，**fail closed**。

### 6.4 发布流程

```mermaid
sequenceDiagram
  participant H as 发布人
  participant G as ratchet gate verify
  participant API as GitHub API
  participant T as tag ruleset
  participant B as build/publish
  H->>G: workflow_dispatch(sha, tag, dry_run)
  G->>G: 校验 40 位 sha、tag 格式
  G->>API: compare(sha...main) 祖先判定
  G->>API: 查 required workflows 的 push run
  API-->>G: completed/success?
  alt 不是精确绿
    G-->>H: exit 4，列出缺失/失败的 run
  else 精确绿
    G->>API: 确认 tag/release 不存在
    G->>T: 以 release bot 创建 tag（指向 sha）
    API->>B: tag push 触发构建
    B->>G: 再次 verify 同一 sha（同一谓词）
    B->>API: 构建/启动/资产齐全后 publish
  end
```

- 发布输入是**完整 40 位 SHA**，不是分支名、不是短 SHA、不是「当时的 HEAD」。
- 验证顺序固定：sha 格式 → main 祖先 → release-green → tag 不存在 → release 不存在 → 创建 tag。
- build workflow 必须用**同一个谓词、同一份代码**再验证一次；不允许「dispatch 时绿，构建时跳过」。
- release body 必须包含 `Release-SHA: <40hex>`、`Gate-Run: <url>`、`Break-Glass: <id|none>`，供 audit 解析。
- gate 自身故障 fail closed：不允许「gate 挂了就直接发」。

### 6.5 权限与 token

| 用途 | 最小权限 |
| --- | --- |
| `gate verify` | `contents: read`、`checks: read`、`actions: read`、`metadata: read` |
| `reviewed-head` | `pull-requests: read` |
| tick 开 PR | `contents: write`（只写分支）、`pull-requests: write`、`issues: read`、`checks: read`、`actions: read` |
| release bot 建 tag | `contents: write`（仅 `v*` tag，ruleset 限制） |

token 读取顺序：`RATCHET_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`；三个都没有时回退 `gh auth token`，`RATCHET_NO_KEYRING=1` 关闭回退（CI 应关闭）。tick workflow 里的 secret 名可以是 `RATCHET_BOT_TOKEN`，但注入容器时必须赋给 `RATCHET_GITHUB_TOKEN`。任何命令都不得把 token 写进日志、报告、账本或 `--json` 输出。

**已知限制（必须在 README/doctor 中提示）**：用 `GITHUB_TOKEN` 开的 PR 不会触发 `pull_request` workflow（GitHub 防递归机制）。因此 tick 默认使用 `RATCHET_BOT_TOKEN`（GitHub App installation token 或 fine-grained PAT）；没有配置时，tick workflow 仍会开 PR，但 `ratchet-gate` 不会自动跑，PR 标记 `ratchet:needs-ci`，需要人推一次空提交或配置 bot token。这是 v0.1 的显式限制，不是隐藏行为。

---

## 7. 安装、初始化与升级

### 7.1 安装（v0.1，无 npm、无付费）

支持两种路径：

1. **发布二进制（推荐）**：GitHub Release 提供 `ratchet-darwin-arm64`、`ratchet-linux-x64` 与 `SHA256SUMS`；`install.sh` 校验 checksum 后安装到 `~/.local/bin/ratchet`。
2. **从源码构建**：`git clone https://github.com/2982136527/ratchet && cd ratchet && bun install && bun run build`，产物 `dist/ratchet`。

前置：GitHub 仓库、Actions 开启；配置 ruleset 需要 admin；从源码构建需要 Bun ≥1.2。`gh` 可选（`init --apply` 与本地调试用）。

### 7.2 初始化（5 分钟）

```bash
ratchet init --repo owner/name --preset standard
ratchet doctor
```

`init` 写入（已存在则跳过，不覆盖用户内容）：

| 文件 | 内容 | 所有权模式 |
| --- | --- | --- |
| `ratchet.yaml` | 仓库配置（gate/ledger/tick/audit） | `once`：只在不存在时创建，之后归用户 |
| `docs/ledger/index.yaml` | 分片与 owner | `once` / `data`：空骨架，不覆盖 |
| `docs/ledger/shards/<name>.yaml` | 空分片（默认 `core`） | `data`：空骨架，不覆盖 |
| `docs/ledger/rules.yaml`、`guards.yaml` | 空注册表 | `data`：空骨架，不覆盖 |
| `docs/ledger/state/watermarks.yaml` | 空水位线 | `data`：空骨架，不覆盖 |
| `docs/ledger/state/seen-events.jsonl`、`audit.jsonl`、`rule-hits.jsonl`、`break-glass.yaml` | 空追加日志/例外登记 | `data`：空骨架，不覆盖 |
| `docs/ledger/README.md` | 政策：不是工作队列、预算、晋升/退役 | `once` |
| `.github/workflows/ratchet-*.yml` | 四个 workflow | `block`：`ratchet:begin/end` 标记块内受管 |
| `.github/pull_request_template.md` | `Reviewed-head` 与验证三问 | `block` |
| `AGENTS.md` | 账本路由块（<200 行） | `block` |

`init --upgrade` 只更新 `block`；`once/data` 文件只报告差异，不自动改。`--force` 也只覆盖块文件，绝不覆盖已有数据的账本。

`init` 的人类输出以 **Next 3 steps** 结尾，每条是可复制命令，例如：

```
Next 3 steps:
  1. ratchet doctor
  2. gh api ...（或 ratchet init --apply --with-rulesets）
  3. ratchet gate verify --sha <最近一次 main 的 40 位 sha>
```

### 7.3 升级路径

- **二进制**：替换二进制即可；`ratchet version` 显示当前版本与支持的 `schema_version`，`--check` 查询最新 release。v0.1 不做自更新（供应链风险）。
- **仓库受管文件**：`ratchet init --upgrade` 只更新 `ratchet:begin/end` 标记内内容，先打印 diff 计划；工作树不干净时 exit 6；不覆盖标记外内容。
- **账本 schema**：v0.1 只有 `schema_version: 1`。二进制遇到更高版本时 exit 3，消息要求升级二进制；v0.1 不提供迁移命令（v0.2 起提供 `ledger migrate`）。
- **回滚**：账本在 git 里，回滚 = revert 对应 PR；tag 不可移动，发布错误只能发新 patch。

### 7.4 卸载

删除 `docs/ledger/`、`ratchet.yaml`、四个 workflow、PR 模板/AGENTS 标记块，再移除二进制。ruleset 通过 GitHub UI 或 `gh api` 删除。v0.1 不自动删任何文件；清单就是本节与 §7.2 的表。

---

## 8. 成功指标

### 8.1 三条硬指标（v0.1 验收，全部满足才算成立）

| # | 指标 | 口径 | 目标 |
| --- | --- | --- | --- |
| H1 | **发布满足率** | 期间内 release 对应的精确 SHA 上，required workflow 有 `push` + `completed/success` 的比例；break-glass 单列，不计入分子 | **100%**（break-glass 除外，且每个例外有到期日） |
| H2 | **tick 覆盖与连续性** | 窗口内 `classified_prs + excluded_prs == merged_prs`；水位线单调前进；同一窗口重跑结果一致 | **覆盖 100%**；重跑幂等；滞后 p95 < 48h |
| H3 | **账本预算与守卫** | 最坏会话加载 ≤24KB / 450 行；单分片 ≤150 行；至少 2 个 guard 在旧代码上必红、新代码上必绿 | **全部满足**；`ledger lint` 绿 |

### 8.2 业务指标（4 周观察，不作为 v0.1 发布门槛）

| 指标 | 口径 | 参考基线（调研，非承诺） |
| --- | --- | --- |
| 24h 返修率 | 发布后 24h 内出现 fix release 的比例 | magpie 10-05 前后约 24% |
| 每周人时 | 规则维护 + 审计 + 例外处理的人分钟/周 | 目标 <120 分钟 |
| 晋升率 | 当月 promoted / 当月新增 candidate | 10–25% |
| 守卫转化率 | 晋升后 60 天内有 active guard 的规则比例 | ≥30% |
| 审计可复现率 | 抽样中证据可解析且结论可推出的比例 | ≥90% |

### 8.3 反指标（出现即说明在游戏指标）

- 发布满足率 100% 但 break-glass 数量上升。
- tick 覆盖率 100% 但报告里只有「无发现」。
- 晋升率好看但 `class_key` 重复、规则不可执行。
- 账本体积下降靠删除证据或提前退役有效规则。
- 绕过次数为 0 因为 token 读不到 audit log（应显示 `unknown`）。

---

## 9. 风险与未决问题

| # | 风险/未决 | 影响 | v0.1 处理 |
| --- | --- | --- | --- |
| R1 | 试点仓库没有 merge queue（private 需 Enterprise Cloud） | 合并门禁降级为 `--match-head-commit` + 分支保护 | 路径 B；`init` 检测并打印降级说明；不假设有 queue |
| R2 | 没有第二个人做复核 | 晋升与例外都不可信 | 硬性：`reviewed_by` 必须存在且 ≠ 作者；**单人仓库无法开 break-glass**（需要两个不同的人），只能选择「门禁不可绕过」或先找到第二人 |
| R3 | `GITHUB_TOKEN` 开的 PR 不触发 CI | tick PR 不跑 gate | 默认要求 `RATCHET_BOT_TOKEN`；无 token 时标记 `ratchet:needs-ci` |
| R4 | 组织 audit log 不可读 | 绕过次数无法精确统计 | `audit` 输出 `unknown`，不输出 0；`--strict` 可配置是否失败 |
| R5 | 仓库已有 `docs/lessons/`（bootstrap 骨架） | 目录与产品默认 `docs/ledger/` 冲突 | v0.1 只认 `docs/ledger/`；迁移/双写不做；需 Captain 裁决后统一（见 §10） |
| R6 | 规则文本语言 | 失败消息 lint 依赖固定英文标签 | 标签固定英文；正文允许中文；lint 只校验标签与结构 |
| R7 | 单人 + agent 团队没有 review 带宽 | 门禁变成橡皮图章 | 账本候选 30 天过期；晋升每周固定议程；审计抽样而不是全量 |

**需要 Captain/用户裁决的事**：

1. 试点仓库与平台计划（是否支持 merge queue）。
2. 规则 owner 与审计者是否由两个不同的人承担。
3. `docs/ledger/` 与 bootstrap 的 `docs/lessons/` 如何统一（建议：bootstrap 改目录，产品只保留一个账本根）。
4. 是否允许 `GITHUB_TOKEN` 降级模式（tick PR 需人工推一次）。

---

## 10. 与 bootstrap 骨架的关系（冲突声明）

- `docs/architecture.md`、`README.md`、`AGENTS.md`、`docs/code-standards.md` 由 bootstrap 线程（MAGP-11）创建；本文不修改这些文件。
- **目录冲突（已解决）**：bootstrap 最初写 `docs/lessons/`，本文定义账本根为 `docs/ledger/`。Captain 决定统一为 `docs/ledger/`，bootstrap 已按此落地；不再保留 `docs/lessons/`，也不在两边各放一份。
- **行为冲突**：若 README/architecture 描述的命令、退出码、字段与 [cli.md](cli.md) / [data-model.md](data-model.md) 不一致，以实现契约文档为准；模块边界以 architecture 为准。
- 本文不引入任何代码依赖、付费服务或云端组件；`ratchet init` 生成物与 bootstrap 的 `ci.yml` 通过 required check 名称分层解耦：bootstrap 用 `ci` 产出证据，目标用 `ratchet-gate` 消费证据，不要求改 `ci.yml` 的 job 名。理由与迁移顺序见 [ADR-0003](decisions/0003-check-names.md)。

---

## 11. 交付定义（Definition of Done）

v0.1 可发布，当且仅当：

- [ ] `docs/cli.md` 中每个命令都有实现与至少一个负例测试；退出码与文档一致。
- [ ] `docs/data-model.md` 中每条约束都有对应的 lint 错误码；8 类坏条目全部被拒。
- [ ] `ratchet init` 在空仓库与已有仓库各跑一次：幂等、不覆盖用户内容、输出 Next 3 steps。
- [ ] `gate verify` 对 cancelled / skipped / neutral / 旧 SHA / 非 main 祖先 / tag 已存在 六个负例全部拒绝。
- [ ] tick 在 14 天窗口跑两次，输出一致；72h 空窗补跑无重复；tick PR 不含 `rules.yaml`。
- [ ] 2 个 guard 有红证明与绿证明，失败消息五段齐全。
- [ ] `audit --period` 的六项指标由第二人复现，差异为 0。
- [ ] 无 secrets、无付费依赖、无云端服务、无数据库。
