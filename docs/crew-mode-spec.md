> 历史文档：这是 2026-12-11 的 v0.2 设计草案，包含后来没有实现的 lease / claim / 审计配额等方案。
> 已发布模型的说明见 [crew-mode.md](crew-mode.md) 与 [crew-mode.zh-CN.md](crew-mode.zh-CN.md)。
> 保留本文是为了让被否决的选项和理由可追溯；冲突时以已实现文档和 ADR-0005 为准。

# Crew mode：多 agent 共用账本与门禁（v0.2 规格草案）

> 状态：v0.2 规格草案（2026-12-11）· 读者：编排者、工作线程实现者、规则 owner、审计者
> 关联：[PRD v0.1](prd-v0.1.md) · [数据模型](data-model.md) · [架构](architecture.md) · [门禁](gates.md) · [CLI 契约](cli.md) · [Code standards](code-standards.md) · [Ledger policy](ledger/README.md)
> 调研依据：[多 agent 编排对照](drive://captain-magpie/reports/orchestration-patterns.md) · [建论](drive://captain-magpie/reports/BUILD-THESIS.md)
> 本文只定义 v0.2 增量。v0.1 的命令面、字段、退出码不变；冲突时以 v0.1 文档为准，v0.2 新字段以本文为准。

---

## 0. 结论

多 agent 共用账本，改变的不是账本语义，而是**写者数量与身份**。账本仍然是 git 里的文件、PR 是事务、main 是合并点；门禁仍然是无状态判定。真正需要新增的是三件事：

1. **单写者租约放在执行面，不放进账本。** 租约存在 `refs/heads/ratchet/lease/ledger`，`generation` 是 fencing token；`docs/ledger/` 里不出现“谁在改”。账本是记忆面，租约是执行面，两者不能混。
2. **actor 分 claimed / bound 两级。** agent 的身份默认是 claimed（自述），人类通过 GitHub review/merge 产生 bound 身份；S1 晋升、break-glass、budget override 只认 bound human。
3. **验证吞吐机械化。** 固定审计配额、确定性抽样、复核拒绝率、canary 假批准率进入 `audit --crew`；没有这些数字，“多个 agent 互相 review”只是更贵的点头。

v0.2 明确不做：分片/条目级细粒度租约、自动合并、agent 共识即晋升。理由见 §6.3。

---

## 1. 场景

### 1.1 一个编排者带若干工作线程

```mermaid
flowchart LR
  O["编排者 / Captain<br/>拆分、派发、合并"] --> W1["工作线程 1<br/>独立 worktree + branch + PR"]
  O --> W2["工作线程 2<br/>独立 worktree + branch + PR"]
  O --> W3["工作线程 N<br/>独立 worktree + branch + PR"]
  W1 --> G["共享门禁<br/>ruleset + required checks"]
  W2 --> G
  W3 --> G
  G --> M["main"]
  M --> L["docs/ledger/<br/>一本账本"]
  W1 -. "写账本前" .-> R["lease ref<br/>ratchet/lease/ledger"]
  W2 -.-> R
  W3 -.-> R
```

- 每个工作线程有独立工作区、分支和 PR；可以并行读代码、跑测试、写代码。
- **账本写入是单写者**：任何时刻最多一个线程持有 `ledger` 租约；代码写入不需要租约，由各自 PR 与 CI 隔离。
- 门禁是共享的、无状态的：所有 PR 走同一套 required checks；发布走同一个 `gate verify`。
- 合并由编排者/人执行；工作线程不合并自己的 PR，也不合并别人的 PR。

这与 v0.1 的单人单 agent 不是“数量增加”，而是三种新失效面：

| 维度 | 单人单 agent | 编排者 + N 个工作线程 |
| --- | --- | --- |
| 写者 | 1 个 | N 个，且共享同一份 main/账本 |
| 冲突来源 | 自己 rebase | 多个线程从同一 base 出发，读-改-写同一 entry/分片 |
| 身份 | 一个 GitHub 账号 | 人类 + agent 线程 + bot；agent 身份默认不可验证 |
| 复核 | 第二个人 | 第二 actor；agent 复核必须独立上下文，S1 仍需 bound human |
| 合并 | 自己 | 作者 ≠ 复核者 ≠ 合并者 |
| 失败半径 | 一个人的错误 | 一个线程的错误会被其他线程当证据复用，放大成“共识” |
| 成本结构 | 生成成本线性 | 生成成本线性，验证成本超线性 |
| 观测面 | PR + CI | 还要看租约、审计配额、复核拒绝率、actor 身份 |

### 1.2 适用条件

公开证据对“多 agent 写代码”是克制的：SWE-bench Verified 上多 agent 变体比单 agent 低 2%–15%；独立 agent 会把 trace 级错误放大 17.2×，中央编排压到 4.4×；单 agent 基线超过约 45% 后，增加 agent 的收益转负（见[编排对照](drive://captain-magpie/reports/orchestration-patterns.md) §0、§2.2）。因此 crew mode 只适用于同时满足五条的工作流：

1. 任务能拆成**独立产物**（文件/目录/PR/数据切片），接口清楚；
2. 每个产物有**可执行的完成定义**（测试、CI、复现命令、截图）；
3. 写操作**不相交**，或能串行化到同一个合并点；
4. 有**独立验证产能**，不是让写者自评；
5. 并行收益 > 协调成本（token、机器、评审、合并）。

任何一条不成立，单 agent 更可能更好。crew mode 是**工作分解架构**，不是代码智能放大器。

### 1.3 角色与不可让渡的权限

| 角色 | 能做 | 不能做 | 身份要求 |
| --- | --- | --- | --- |
| 编排者（orchestrator） | 拆分、派发、汇总、合并、维护租约视图 | 不能替作者复核自己的产物；不能自批 break-glass | human 或 agent；合并动作必须绑定人类或明确的 merger 角色 |
| 工作线程（worker） | 写代码、跑测试、开 PR、提交 candidate | 不能合并、不能自审、不能批准 break-glass | agent 或 human |
| 复核者（reviewer） | 独立复核 promotion/retire/tick finding | 不能是作者、同线程、同一 run；S1 不能是 agent | S1 必须 `human:` + bound；S2/S3 可为 agent（claimed） |
| 审计者（auditor） | 抽样、canary、季度报告 | 不能审计自己参与过的 target；不能把配额转给作者 | `human:` 或独立 agent；S1 审计必须 human |
| 合并者（merger） | 合并 PR、核对 `Reviewed-head` | 不能合并自己的 PR；账本 PR 不能由 agent 合并 | 账本 PR 必须是 `human:`；代码 PR 可以是编排者，但作者 ≠ 合并者 |
| owner | 规则/分片的人类责任人 | 不能把 owner 角色转给 agent | `human:` |
| tick bot | 扫描、产候选、写报告 | 不能改规则、不能合并、不能批准例外 | `bot:ratchet-tick` |

“人类责任人”不是礼貌称呼：`index.yaml` 的 owner、break-glass 的批准人、S1 的复核人都必须是某个 GitHub 账号绑定的人，而不是 agent 自述的 handle。

v0.2 的账本 PR（`docs/ledger/**`、`ratchet.yaml`、`actors.yaml`）合并必须由 `human:` 执行；代码 PR 可以由编排者合并，但编排者不能合并自己的 PR。这样即使 Captain 是一个 agent 线程，账本的最后一道门仍由人把关。

---

## 2. 数据模型增量

### 2.1 schema v2 与迁移

v0.2 写 `schema_version: 2`。v0.1 二进制遇到更高版本会 exit 3（[data-model §3.2](data-model.md) 已冻结），所以升级顺序固定：**先升级二进制，再迁移账本**。

`ratchet ledger migrate --to 2` 的规则：

| v0.1 | v0.2 | 说明 |
| --- | --- | --- |
| `created_by: alice` | `created_by: human:alice` | 裸 handle 按 `human:` 解释 |
| `promoted.by: alice` | `promoted.by: human:alice` | 同上 |
| `promoted.reviewed_by: bob` | `promoted.reviewed_by: human:bob` + `review` 对象 | `independence: bound`（人类） |
| `owners[].handle: alice` | `owners[].actor: human:alice` | v0.2 接受两种写法，新写入只写 actor |
| `bot:` 禁止 | `bot:<app>` | 仅 tick/release 自动化使用 |

迁移只改身份表示，不改证据、ID、状态、日期、`version`。`--dry-run` 先输出文件级 diff；迁移本身是一个 PR，回滚 = revert 该 PR + 旧二进制读 v1。v0.2 的读路径保留 v1 兼容：遇到裸 handle 按 `human:` 解释，遇到无 `review` 的 promoted entry 视为 `independence: bound`，但**新写入必须写 v2 字段**。

v0.2 新增文件（`init --upgrade` 创建空骨架，`ledger migrate` 补齐已有仓库）：

| 文件 | 用途 | 所有权 |
| --- | --- | --- |
| `docs/ledger/state/actors.yaml` | actor 注册与角色 | `data`：存在则不改 |
| `docs/ledger/state/canary.jsonl` | canary 裁决记录（只追加） | `data`：存在则不改 |
| `docs/ledger/audit/canary/<period>/<id>.yaml` | 种子缺陷包（不是分片，lint 忽略） | `data`：审计者写 |

租约不是文件：它在 `refs/heads/ratchet/lease/ledger`，见 §2.5。

### 2.2 Actor

actor 的语法是封闭的，避免“一个字符串什么都能表示”：

```
human:<handle>          # 人类 GitHub 账号，handle 同 v0.1
agent:<harness>/<thread> # 一个 agent 实例；harness 如 opencode/capy/codex
bot:<app>               # GitHub App 或 Actions bot，如 ratchet-tick
```

| 类型 | principal | 身份强度 | 可作作者 | 可作复核者 | 可作批准人 |
| --- | --- | --- | --- | --- | --- |
| `human:` | GitHub login | 动作经 GitHub review/merge 时为 `bound` | 是 | 是 | 是 |
| `agent:` | 共享或专用 token | 默认 `claimed`；有专用 principal 时才 `bound` | 是 | S2/S3 可以；S1 不可以 | 否 |
| `bot:` | GitHub App | `bound` | 仅 tick/release 路径 | 否 | 否 |

**为什么分两级**：当前所有线程共用一个 bot token，PR 作者在 GitHub 眼里是同一个账号；`Agent: opencode/MAGP-13` 只是 trailer，不能证明是谁写的。把 `claimed` 和 `bound` 分开，才能让“独立复核”在 S1 上不被自述骗过。专用 principal（每线程一个 GitHub App 身份；同一个用户的 PAT 不产生不同 principal）是 v0.3 的事；v0.2 用 claimed + 审计抽样承认这个缺口，不假装它不存在。

`docs/ledger/state/actors.yaml`（新文件，v0.2）：

```yaml
schema_version: 2
updated_at: 2026-12-12T00:00:00Z
actors:
  - id: human:alice
    kind: human
    principal: alice
    status: active
    roles: [reviewer, auditor, merger]
  - id: agent:opencode/MAGP-13
    kind: agent
    harness: opencode
    thread: MAGP-13
    principal: ratchet-bot[bot]
    owner: human:alice
    status: active
    expires_at: 2027-01-10
    roles: [author]
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | 唯一；符合上面的语法；永久不复用 |
| `kind` | enum | `human` \| `agent` \| `bot` |
| `principal` | string | GitHub login 或 `app[bot]`；一个 principal 可对应多个 agent，但审计要报告共享 |
| `harness` / `thread` | string | 仅 agent；thread 唯一；`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` |
| `owner` | actor | 仅 agent；必须是 active 的 `human:`；agent 被撤销时 owner 负责清理 |
| `status` | enum | `active` \| `revoked` |
| `expires_at` | date | 仅 agent；≤ 注册日 + 90 天；到期后不能写、不能复核，需人类续期 |
| `roles` | enum[] | `author`、`reviewer`、`auditor`、`merger`、`tick`、`release`；`merger` 只能是 human；agent 的 `auditor` 不能审 S1；`owner` 关系仍由 `index.yaml` 管，不在这里重复 |

约束：

- `agent:` actor 必须有 owner；owner 不能是 agent；owner 被撤销时 agent 一并失效。所有 active actor 默认有 `author` 能力；`roles` 只列额外角色。
- `bot:` 只能有 `tick` 或 `release` 角色；不能出现在 `reviewed_by` / `approved_by`。
- `actors.yaml` 本身是权限面，改动需要 ledger 租约 + 人类 review（R12）；新增一个 agent 等于给它发写身份，不能由 agent 自己开 PR 合并。

### 2.3 Entry / Rule 的字段变化

只列变化；其余字段与 v0.1 相同（[data-model §4](data-model.md)）。

| 字段 | v0.1 | v0.2 | 约束 |
| --- | --- | --- | --- |
| `created_by` | human handle | actor | 作者；可以是 agent/bot（bot 仅 tick） |
| `promoted.by` | human handle | actor | 执行晋升的 actor |
| `promoted.reviewed_by` | human handle | actor | 必须 ≠ `created_by`、≠ `by`；S1 必须是 `human:` + bound |
| `promoted.review` | 无 | object | 复核证据包；见下 |
| `retired.by` | human handle | actor | 执行退役的 actor |
| `retired.reviewed_by` | 无 | actor | 新增；必须 ≠ `by`；sunset/merged 由 owner 或独立 actor 复核，rejected/duplicate 也必须独立复核 |
| `retired.review` | 无 | object\|null | 可选；与 `promoted.review` 同结构 |
| `rules[].promotion.reviewed_by` | human handle | actor | 同上；S1 规则同 entry |
| `owners[].handle` | human handle | `owners[].actor` | 两种写法都读；新写入 actor |

v0.1 要求 `reviewed_by` 是人类；v0.2 只对 S2/S3 放宽到 `agent:`（claimed），S1、break-glass、budget override 仍是 `human:` + bound。`ledger lint` 检查 YAML 声明；PR 上的 GitHub review 绑定由 `crew check` 检查，两者不能互相替代。`rules[].promotion.reviewed_by` 必须等于来源 entry 的 `promoted.reviewed_by`；rule 不重复 `review` 对象，复核证据以 entry 为准。

`promoted.review`：

```yaml
review:
  by: human:alice
  at: 2026-12-12T01:40:00Z
  independence: bound          # bound | claimed
  context_sha256: 9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8
  commands:
    - ratchet ledger lint --strict
    - bun test
  verdict: approve             # reject 不写进 entry，写在 PR review/comment
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `by` | actor | 必须等于 `promoted.reviewed_by` |
| `at` | datetime | UTC；≥ entry 的 `last_evidence_at`，且 ≤ `promoted.at` |
| `independence` | enum | `bound` \| `claimed`；S1 必须 `bound` |
| `context_sha256` | string | 复核包（target + diff + evidence + 作者 `Ran`）的 sha256；64 位小写 hex |
| `commands` | string[] | ≥1；每项以 `ratchet`/`bun`/`npm`/`pnpm`/`go`/`cargo`/`gh`/`git`/`make`/`pytest` 开头；复核者实际跑过 |
| `verdict` | enum | 只能 `approve`；拒绝走 PR 的 `changes_requested` / `Reject:` comment，不写 entry |

`commands` 不是装饰：没有命令的 approve 在 lint 里是 `review.commands_missing`（exit 4）。这条规则把“我看过了”变成“我跑了什么”。

### 2.4 审计事件 v2

`state/audit.jsonl` 的每行扩展为：

```json
{
  "id": "A-1765504800000-01",
  "at": "2026-12-12T02:00:00Z",
  "actor": "agent:opencode/MAGP-13",
  "principal": "ratchet-bot[bot]",
  "actor_strength": "claimed",
  "action": "promote",
  "target": "L-release-0002",
  "before": { "state": "candidate", "version": 4 },
  "after": { "state": "promoted", "rule_id": "R-release-0002", "version": 5 },
  "reason": "3 个独立日期；同类问题已修 3 次",
  "pr": "2982136527/ratchet#14",
  "tick_id": null,
  "lease": { "scope": "ledger", "generation": 7, "ref_sha": "3d4e5f6..." },
  "via": {
    "machine": "Macmini.lan",
    "worktree": "/Users/.../ratchet",
    "branch": "docs/crew-mode",
    "thread": "MAGP-13",
    "run_id": "local-20261212T014000Z-01"
  },
  "review": {
    "by": "human:alice",
    "independence": "bound",
    "context_sha256": "9f2c..."
  },
  "inputs_sha256": "7a1b..."
}
```

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `actor` | actor | 是 | 执行者；`principal` 是实际凭据主体 |
| `actor_strength` | enum | 是 | `bound` \| `claimed`；由 actor 注册与动作来源决定，不由作者自填 |
| `lease` | object | 条件 | 任何 `docs/ledger/**` 或 `ratchet.yaml` 的写入必填：`{scope, generation, ref_sha}` |
| `via` | object | 是 | `{machine, worktree, branch, thread, run_id}`；人类从 GitHub UI 操作时 `machine: "web"`、`run_id` 为 PR/issue 号 |
| `review` | object | 条件 | `promote`/`review_overturn` 必填；`retire` 可选（但 `retired.reviewed_by` 必填）：`{by, independence, context_sha256, verdict}` |
| `inputs_sha256` | string | 是 | 输入包（entry/rule + evidence + review packet）的 sha256；审计可复算 |
| `action` | enum | 是 | 在 v0.1 基础上新增 `review_overturn`；`review_reject` 不写账本（见下）；租约的 acquire/release/takeover 也**不写这里**，写在 lease ref 的 commit history |

`context_sha256` 与 `inputs_sha256` 都用 canonical JSON 计算：对象键排序、UTF-8、无多余空白；`inputs_sha256` 覆盖 target 文档、evidence、review packet 的文件内容，审计者可用同一命令复算。

新增 `review_overturn` 事件示例（审计推翻已批准的晋升）：

```json
{"id":"A-1765504800002-01","at":"2026-12-13T02:00:00Z","actor":"human:alice",
 "principal":"alice","actor_strength":"bound","action":"review_overturn","target":"R-release-0002",
 "reason":"复核漏看：证据 2 的 PR 未合并，不能算独立事件","pr":"2982136527/ratchet#20","tick_id":null,
 "lease":{"scope":"ledger","generation":9,"ref_sha":"..."},
 "via":{"machine":"web","worktree":null,"branch":null,"thread":null,"run_id":"#20"},
 "review":{"by":"human:alice","independence":"bound","context_sha256":"...",
           "verdict":"reject","reasons":["evidence_insufficient"]},
 "inputs_sha256":"..."}
```

**拒绝不写账本。** 复核者在 promotion/retire PR 上提交 `changes_requested`，或留下一个带 `Reject:` 前缀的结构化 comment（`reasons`、`commands`、`context_sha256`）；PR 被更新或关闭。`audit --crew` 从 GitHub 的 review/comment 读拒绝并计算拒绝率。这样拒绝不需要租约、不需要额外 PR，不会因为“记录拒绝太贵”而放过坏条目。`reasons` 枚举：`evidence_insufficient`、`statement_not_actionable`、`scope_too_broad`、`duplicate_class`、`cost_exaggerated`、`not_reproducible`、`policy_conflict`。连续 3 次拒绝的 candidate 由 audit 列为待裁决，作者必须退役或重新举证。

拒绝 comment 的格式固定，便于 audit 解析：

```text
Reject: evidence_insufficient, duplicate_class
Commands: ratchet ledger lint --strict; gh pr view 14 --json files
Context: sha256:<64hex>
Why: <一句话，说明哪条证据不成立>
```

### 2.5 Claim / lease

**租约不放进 `docs/ledger/`。** 账本是记忆面，记录已经发生的事；租约是执行面，记录“现在谁在写”。把心跳写进账本会让每 5 分钟产生一个 PR，违反“[账本不是工作队列](ledger/README.md)”和“文件是唯一真相”的边界。租约放 git ref，仍然只用 git 和现有 token，不引入数据库/服务。

**Ref 布局**：

```
refs/heads/ratchet/lease/ledger    # v0.2 只有这一个 scope
```

- 线性历史，每次 acquire/renew/release/takeover 是一个新 commit，父提交是上一个租约 commit；正常 fast-forward push，**不使用 force push**。
- 每个 commit 只改一个 `lease.json`；commit message 写 `lease: ledger#<generation> <state> by <holder>`。
- ref 永不删除；历史就是租约审计日志。
- ref 由 ruleset 保护：禁止删除、禁止 force push、不要求 PR（否则无法租约）；admin bypass 会留平台审计记录。

`lease.json`：

```json
{
  "schema_version": 2,
  "scope": "ledger",
  "generation": 7,
  "state": "held",
  "holder": "agent:opencode/MAGP-13",
  "principal": "ratchet-bot[bot]",
  "thread": "MAGP-13",
  "branch": "docs/crew-mode",
  "worktree": "/Users/.../ratchet",
  "run_id": "local-20261212T014000Z-01",
  "intent": "promote L-release-0002",
  "acquired_at": "2026-12-12T01:40:00Z",
  "heartbeat_at": "2026-12-12T01:40:00Z",
  "expires_at": "2026-12-12T01:55:00Z",
  "takeover_from": null,
  "released_at": null
}
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `scope` | enum | v0.2 只有 `ledger`；预留 `release`/`config`，未实现前拒绝 |
| `generation` | int | ≥1；同一 scope 单调递增；永不复用；是 fencing token |
| `state` | enum | `held` \| `released`；`expired` 是派生状态，不写回 |
| `holder` | actor | 必须存在于 `actors.yaml` 且 active |
| `principal` | string | 实际凭据主体；与 `actors.yaml` 一致 |
| `thread` / `branch` / `worktree` | string\|null | 调试用；thread 与 actor 一致 |
| `run_id` | string | 本次操作唯一；审计用它区分“同一个 agent 的两次运行” |
| `intent` | string | 1..200 字符；写清要改什么（entry/rule ID） |
| `acquired_at` / `heartbeat_at` / `expires_at` | datetime | UTC；`expires_at > heartbeat_at ≥ acquired_at` |
| `takeover_from` | object\|null | 接管时填 `{holder, generation, expired_at}`；正常 acquire 为 null |
| `released_at` | datetime\|null | `state=released` 时必填 |

**状态机**：

```mermaid
stateDiagram-v2
  [*] --> held: acquire（generation=1）
  held --> released: release
  released --> held: acquire（generation+1）
  held --> expired: now > expires_at
  expired --> held: takeover（generation+1，takeover_from）
  held --> held: renew（同一 generation，延长 expires_at）
```

`expired` 是时间派生状态：ref 里的 `state` 仍是 `held`，任何 actor 在 `now > expires_at` 后可以接管；接管提交把旧 holder/旧 generation 写进 `takeover_from`，generation+1。这样不需要守护进程，也不需要“过期清理”任务。

**Acquire 算法**（`ratchet crew lease acquire --scope ledger --intent "..." [--ttl 900]`）：

1. `git fetch origin +refs/heads/ratchet/lease/ledger:refs/remotes/origin/ratchet/lease/ledger`；ref 不存在视为 free。
2. 读 FETCH_HEAD 的 `lease.json`：
   - ref 不存在 → 创建 generation=1、`state=held` 的 commit，push 到 lease ref；若被并发创建拒绝，重读（最多重试 2 次）；
   - `state=released` → generation+1，新 holder，push；
   - `state=held` 且 `now < expires_at` → exit 6 `crew.lease_held`，输出 holder、intent、expires_at；**不排队**；
   - `state=held` 且 `now ≥ expires_at` → generation+1，`takeover_from` 填旧记录，push。
3. push 被拒（非 fast-forward）→ 说明有人先写了，重读并重新判断（最多 2 次）；仍失败 exit 6 `crew.lease_lost`。
4. 成功输出 `Lease: ledger#<generation>`、`ref_sha`、`expires_at`。

**Renew**：只允许当前 generation 的 holder；holder 已被 revoke/过期时 exit 6 `crew.actor_expired`；CAS 失败 exit 6 `crew.lease_lost`；`expires_at` 不超过 `acquired_at + 1800s`（硬上限），超过则拒绝续租，要求 release 后重新 acquire。**Release**：同样只允许当前 holder；写 `state=released`、`released_at`；不删除 ref。**Takeover**：只能由 acquire 在过期后触发，必须写 `takeover_from`；没有“强制抢锁”命令，admin 只能通过平台绕过，且由审计单列。

**时钟**：所有时间用 UTC；本地时钟与 GitHub `Date` 头相差 >120s 时 acquire 以 exit 5 失败（fail closed），不允许用本地时钟把别人的租约判过期。

**Fencing**：每次写账本的 PR body 必须带：

```
Actor: agent:opencode/MAGP-13
Lease: ledger#7
Ledger-Base: sha256:<64hex>
```

`ratchet crew check --pr <n>` 在 CI 里验证：

1. `Actor` 存在且 active；agent 的 owner 存在；bot 只能走 tick 路径。
2. lease ref 历史里存在 `generation = 7` 且 `holder = Actor` 的记录；7 不能大于当前 generation；否则 exit 4 `crew.fence_unknown`。
3. `Ledger-Base` 等于 PR base commit 上 `docs/ledger/**` 的规范摘要；否则 exit 4 `crew.base_stale`。
4. PR 的 base ref 是默认分支，且 PR 分支包含当前 main head（`git merge-base --is-ancestor origin/main HEAD`）；ruleset 的“分支必须最新”是最终保证，check 只报告，不替代 ruleset。
5. 改动里的 `reviewed_by`/`review` 满足 §2.3 的独立性约束；不满足 exit 4。
6. 若 `review.independence=bound`，PR 上必须有 `reviewed_by` 本人的 approve review（且不是作者）；没有则 exit 4 `crew.review_unbound`。`ledger lint` 只检查 YAML 声明，绑定由这里检查。

**摘要规范化**：`Ledger-Base = sha256(concat(sort_by_path("<path>\0<blob_sha>\n")))`，只算 git 跟踪的文件，包含 `docs/ledger/**`；`ratchet crew digest --rev <sha>` 与 CI 必须用同一实现。PR rebase 后必须重算并更新 `Ledger-Base`。

**边界**：租约是协作原语，不是安全边界。它防止两个人同时读-改-写导致丢失更新、重复分配 ID；它不能阻止恶意 actor 伪造 holder，也不能替代分支保护。最终正确性由**PR base 新鲜度 + lint + 人工/独立复核**保证；租约只是让失败更早、更便宜。这句话必须写进 CLI 帮助和 `crew lease` 的输出。

### 2.6 Break-glass 的授权人

v0.2 保持 v0.1 的硬规则，并补一个字段：

| 字段 | v0.1 | v0.2 | 约束 |
| --- | --- | --- | --- |
| `requested_by` | human | `human:` | 只能人类创建记录；agent 不能 request |
| `approved_by` | human | `human:` | ≠ `requested_by`；必须 active；不能是 bot/agent |
| `proposed_by` | 无 | actor\|null | agent 可以“提议”例外（记录在 PR/issue），但记录本身必须由人类创建 |
| `expires_at` | ≤30 天 | ≤7 天（crew mode 建议），硬上限 30 天 | 到期由 `audit --strict` exit 4 |

- **单人类仓库没有 break-glass。** 这不是 crew mode 引入的限制，是 v0.1 [PRD §9 R2](prd-v0.1.md) 已经写明的：两个不同的人才能批准。crew mode 不因为它有更多 agent 就放宽——agent 不是人。因此单人类仓库里的 admin 绕过只能被审计标为 `unrecorded`，`--strict` fail；这不是“可接受的例外”，是“禁止绕过”的意思。
- agent 可以在 PR/issue 里提出“这里需要例外”，但 `break-glass open` 必须由 `human:` 执行，`approved_by` 是另一个 `human:`。`proposed_by` 只用于归因，不参与批准。
- `audit --crew` 把 break-glass 单列：open/expired/closed，approver 对，target 是否存在，release body 是否引用。

### 2.7 状态机

Entry 仍是三态（`candidate` / `promoted` / `retired`），**不新增 `in_progress`**；租约是外部状态，不进入 entry。变化只在 promoted 的 `review` 证据和 audit 事件：

```mermaid
stateDiagram-v2
  [*] --> candidate: add（证据 ≥1，持有 ledger lease）
  candidate --> candidate: review reject（PR review/comment，不改 state，不写账本）
  candidate --> promoted: promote（3 日期或 S1 + 独立复核 + 预算）
  candidate --> retired: retire(rejected|duplicate)
  promoted --> promoted: observe/verify（新证据，sunset 顺延）
  promoted --> retired: retire(sunset|merged|superseded)
  promoted --> promoted: review_overturn（记录；随后必须 retire 或 rejustify）
  retired --> [*]
```

规则合并（v0.2 的另一个线程）不在这里展开；crew mode 只保证：**同一 entry 的 promotion 只能有一个赢家**，`rule_id` 不复用，`reviewed_by` 不因并发而被覆盖。

---

## 3. 并发正确性

### 3.1 三层防线

1. **租约（谁可以开始写）**：单写者，防止丢更新、重复 ID、两个线程同时基于同一份 candidate 做 promotion。
2. **fence + base digest（写是否还成立）**：`Lease: ledger#N` 证明作者曾持有租约；`Ledger-Base` 证明作者看到的账本基线就是 PR base；租约被接管或 base 前进后，旧 PR 变红，必须重做。
3. **PR base 新鲜度 + lint（语义是否正确）**：branch protection 要求分支最新；合并前必须 rebase；`class_key` 唯一、状态/日期/预算/lint 在最终树上重新检查。

**租约不是最终锁，merge 才是。** 这是本规格最重要的边界：不要把租约当成分布式锁来保证安全，它只是让并发失败发生在更便宜的地方。

### 3.2 三个必答场景

#### 3.2.1 两个线程同时晋升同一规则

初始：`L-release-0002` 是 candidate，version=3，两个线程都读到它。

1. A 先 `crew lease acquire` 得到 `ledger#7`；B 的 acquire 返回 exit 6 `crew.lease_held`，输出 A 的 holder/intent/expires_at。B 不排队，等 A release 或租约过期。
2. A 在租约内执行 `ledger promote`，写 entry `state=promoted`、`version=4`，release 租约，开 PR。
3. B 若在 A release 后 acquire 到 `#8`，重新读 entry：如果 A 的 PR 已合并，entry 不是 candidate → exit 6 `ledger.state_changed`，B 不再开 promotion PR；如果 A 的 PR 尚未合并，B 只能等待/复核 A 的 PR，不能开第二个 promotion PR（规则 R-crew-05）。
4. 如果 A 的租约过期，B 接管到 `#8` 并开始写：A 恢复后 renew 失败（generation 不是 7），它的 PR 带 `Lease: ledger#7`、`Ledger-Base` 是旧 base；B 合并后 A 的 base 过期，`crew check` 红；A 必须重新 acquire `#9`、rebase、重跑 promote。
5. 如果两个 PR 都基于同一 base 且都没有合并：先合并的赢；后合并的 PR 分支过期，rebase 后 entry 已 promoted，lint `promotion.not_eligible`（exit 4）或命令 exit 6。**不会出现两条 rule 指向同一 entry，也不会出现两个 rule 抢同一个 `rule_id`。**

#### 3.2.2 两个线程同时改同一分片

1. 单写者租约把“读-改-写”串行化；B 在 A 未 release 时 acquire 失败，不会基于旧分片写。
2. 如果 A 已 release、PR 未合并，B 也 acquire 并写：两个 PR 都改 `shards/release.yaml`，`updated_at` 头必然冲突（每次写入都更新它），合并第二个必须 rebase。
3. **冲突解决规则：不手改 YAML。** rebase 后重新运行 `ledger add/observe/verify/promote/retire`，让命令重新生成 `updated_at`、排序、`version`；禁止在冲突标记里手工拼接条目。手拼会丢条目、破坏排序、让 `version` 不连续，lint 只能抓到一部分。
4. `Ledger-Base` 在 rebase 后必须更新；CI 在 `synchronize` 时重跑 `crew check`。如果作者忘了更新，`crew.base_stale`（exit 4）会挡住。
5. 分片级租约**不在 v0.2**：账本写入频率低，单写者已经足够；细粒度锁会引入死锁、泄漏和多锁顺序问题，收益不足以抵消（§6.3）。

#### 3.2.3 两个 tick 同时跑

1. `tick run`（非 `--dry-run`）先 acquire `ledger` 租约；第二个 tick 得到 exit 6 `crew.lease_held`，不读水位线、不写报告。
2. 第一个 tick 崩溃：租约在 TTL 后过期；第二个 tick 接管 generation+1，重新读水位线。第一个 tick 恢复后如果推分支，它的 `Lease` 是旧 generation、base 已变，`crew check` 红；不能把旧结果合并。
3. 同一窗口的 `tick_id` 是确定的；`ticks/<tick_id>.json` 已存在 → exit 6 `tick.exists`，不覆盖。已有 open 的 tick PR（label `ratchet:tick`）→ exit 6 `tick.pr_open`，提示先合并或关闭该 PR。
4. 水位线只在新报告写入并合并后前进；新值小于旧值 → exit 6 `watermark.regression`，不写文件。`seen-events.jsonl` 保证同一 `(source,id)` 不重复产候选。
5. 结论：两个 tick 不会同时推进水位线，不会产生两个同 `tick_id` 的报告，不会把旧窗口的候选写两次。

### 3.3 其他并发场景

| 场景 | 机制 | 结果 |
| --- | --- | --- |
| 两个线程晋升**不同** entry，但 `class_key` 相同 | 各自租约串行；第二个在 rebase 后 lint `class.duplicate`（exit 4） | 第二个必须改为 `observe` 第一条，不能新建 |
| 两个线程同时改 `rules.yaml` | 单写者租约 + PR 冲突；`version` 乐观锁 | 后合并者 rebase，version 必须匹配；不匹配 exit 6 `dirty.version_mismatch` |
| 两个线程同时改 `ratchet.yaml` | 同 ledger 租约；R12 高危人类 review | 冲突后重跑配置校验；未知键 exit 3 |
| 两个线程同时发同一 tag | 无租约；`gate verify` 查 tag 不存在 + GitHub 创建 tag 的 422 | 一个成功，另一个 exit 4/6；tag 永不移动 |
| 租约 holder 被暂停后恢复 | generation 已前进；renew 失败；PR `Lease` 历史存在但 base 过期 | 必须重新 acquire、rebase、重做 |
| 两个线程同时读账本 | 无锁；读是并行的 | 只读命令不 acquire；`ledger list` 不阻塞 |

### 3.4 可执行规则（R-crew）

这些规则在 v0.2 实现 PR 里进入 `docs/code-standards.md`；编号先占位，避免与现有 R1–R15 冲突。R-crew-05 是“省重做”规则，不是正确性必需：即使没有它，PR base 新鲜度 + lint 也会阻止两个 promotion 同时落地；它只是让第二个线程更早停下来。

| ID | 规则 | 检查 | 违反 |
| --- | --- | --- | --- |
| R-crew-01 | 任何 `docs/ledger/**` 或 `ratchet.yaml` 的写入必须先持有 `ledger` 租约；PR body 写 `Lease: ledger#N` | `crew check` | exit 4 |
| R-crew-02 | 租约只能 fast-forward 获取/续租/释放；禁止删除/force push lease ref | ruleset + `crew check` | 平台拒绝 / exit 4 |
| R-crew-03 | generation 单调；`Lease` 必须出现在 lease ref 历史且 holder 等于 PR 的 `Actor` | `crew check` | exit 4 |
| R-crew-04 | TTL 到期即可 takeover；takeover 必须写 `takeover_from` 和旧 generation | lease 历史检查 | exit 4 |
| R-crew-05 | 同一 target 同时最多一个 open 的 promotion/retire PR；第二个必须等待、复核或关闭 | `crew check` 列出 open PR 并按 target 匹配 | exit 4 |
| R-crew-06 | 账本冲突不手改 YAML；rebase 后重跑命令；`updated_at` 冲突视为重跑信号 | review + lint 排序/version | exit 4 |
| R-crew-07 | 同一 `class_key` 只能有一条 active entry；第二作者必须 `observe`，不能 `add` | `ledger lint` | exit 4 |
| R-crew-08 | tick 只在租约下跑；同一 `tick_id` 不覆盖；水位线不回退 | `tick run` | exit 6 |
| R-crew-09 | S1 promotion、break-glass、budget override 必须由 `human:` + bound 批准；agent 不能批准 | `ledger lint` + `crew check` | exit 4 |
| R-crew-10 | 作者 ≠ 复核者 ≠ 合并者；复核者不能是同一 thread/run | `ledger lint` + GitHub review | exit 4 |
| R-crew-11 | 审计抽样按配额；审计者不能审计自己参与过的 target | `audit --crew --strict` | exit 4 |
| R-crew-12 | 任何 admin 绕过（force merge/直推）必须 break-glass 记录，审计单列 | `audit` + release body | exit 4 |

### 3.5 租约 vs PR 冲突：用哪个

| 需求 | 用租约 | 用 PR 冲突/lint | 说明 |
| --- | --- | --- | --- |
| 状态转换（promote/retire/add） | ✅ | ✅ | 租约防丢更新，lint 防语义重复 |
| ID/序号分配 | ✅ | ✅ | 租约减少碰撞；最终唯一性靠 lint |
| 同一分片文本编辑 | ✅（串行化） | ✅（base 新鲜度） | 不手改；rebase 后重跑命令 |
| 同一 entry 的两个 promotion PR | ✅ | ✅ | 只允许一个 open；第二个关闭/等待 |
| tick 运行 | ✅ | ✅（幂等/水位线） | 同一 tick_id 不可覆盖 |
| 代码改动 | ❌ | ✅（CI） | 不碰账本就不需要租约 |
| 发布 tag | ❌ | ✅（tag 存在 + gate） | 平台 tag 不可移动是 CAS |
| 读/查询 | ❌ | ❌ | 并行读，不阻塞 |

**永远不要**：把 issue 标签当锁；把分支当锁；把 merge 冲突当作唯一的并发控制；把租约写进账本；用“谁先评论”决定谁写。

### 3.6 平台前提

- `main` ruleset：必须 PR、必须最新、required checks（含新增 `ratchet-crew`）；禁止直推/force push。
- lease ref ruleset：`refs/heads/ratchet/lease/**` 禁止删除、禁止 force push；不要求 PR。
- tag ruleset：v0.1 的 `tags-immutable` 继续有效；tag 创建失败/已存在必须红。
- token：lease push 需要 `contents: write`；沿用现有 `RATCHET_BOT_TOKEN`，不新增付费服务/secret。fork PR 没有写权限，不能拿租约；外部贡献者走“crew 成员代写”的路径。
- 没有 merge queue：本仓库当前是“分支必须最新 + required checks + `Reviewed-head`”的降级路径（[gates.md §8](gates.md)）；租约/base 检查不依赖 merge queue。未来有 queue 时，queue 是更强的串行化点，租约仍保留用于 authoring。
- `.github/workflows/ratchet-crew.yml`：触发 `opened`/`synchronize`/`edited`/`reopened`/`ready_for_review`；job 必须**始终运行**，内部判断 PR 是否改账本路径后 exit 0；不要用 workflow-level `paths` 过滤或 job-level `if`，否则 required check 会停在 skipped/expected，skipped 不是绿。`fetch-depth: 0`（或单独 fetch 完整 lease ref），否则无法验证 generation 历史；权限 `contents: read`、`pull-requests: read`，只读。**必须 checkout PR head**（`refs/pull/<n>/head` 或 `github.event.pull_request.head.sha`），不要用默认的 merge commit，否则 `merge-base --is-ancestor` 永远为真、check 会误绿。
- **workflow 自身是高危文件。** `ratchet-crew.yml`、`ratchet-gate.yml`、`release-gate.yml` 的改动必须由命名人类在最后一次 push 后 review（R12/CODEOWNERS）；PR 里的 check 版本不能自证，平台层残余缺口见 [gates.md §8](gates.md#8-残余缺口不要假装没有)。

---

## 4. 验证吞吐

### 4.1 问题

多 agent 把生成吞吐放大 N 倍，但验证吞吐没有自动放大。没有配额时，review 会退化成“看一眼就 approve”：LLM 评审器偏好自己的输出（GPT-4 自识别 73.5%，自偏好与自识别线性相关）、模型有迎合倾向、无外部反馈时自我纠错会退化、验证器只做表层检查（ChatDev 的验证阶段只查编译/注释，补高层目标验证后 +15.6%）；MAST 的 1600+ trace 里验证类失败合计 13.48%（见[编排对照](drive://captain-magpie/reports/orchestration-patterns.md) §4.1）。所以 crew mode 的核心不是“再找几个 agent 看看”，而是**把独立验证做成配额和指标**。

### 4.2 审计配额

| 产物类 | 抽样比例 | 最小值 | 谁审 | 期限 |
| --- | --- | --- | --- | --- |
| S1 promotion | 100% | 全部 | `human:` auditor，bound | 合并后 7 天内 |
| S2/S3 promotion | 25% | 2/周 | 独立 actor（非作者/复核者）；若 promotion 由 agent 复核，50% | 合并后 14 天内 |
| `add` / `observe` | 10% | 10/周 | auditor 或独立 agent | 14 天内 |
| `retire` | 25% | 2/周 | auditor | 14 天内 |
| tick `new_candidate` / `add_evidence` | 10% | 5/周 | auditor | 14 天内 |
| break-glass | 100% | 全部 | `human:` auditor | 记录创建后 7 天内 |
| lease takeover | 100% | 全部 | auditor 复核记录 | 7 天内 |
| 被拒绝的 review PR | 10% | 3/周 | auditor | 14 天内 |
| canary | 1/月 | 1 | 轮换的 reviewer | 当月 |

配额按周期计算，不是“尽量”。`ratchet audit --crew --period 2027-Q1 --strict` 在任一类的 `audited < required`、任一 break-glass 过期、任一核心指标 `unknown` 时 exit 4。配额的分母来自 audit.jsonl、tick 报告、lease ref 历史、GitHub review/comment，不从聊天记录里猜。

v0.1 的默认抽样是“10% 晋升 + 5% findings”（[PRD §3.5](prd-v0.1.md)）。crew mode 把晋升抽样提高到 25%（S1 100%）、tick finding 提高到 10%：写者从 1 个变成 N 个，验证产能必须同步放大，否则抽样率会被生成量稀释。这是 v0.2 的增量，不改变 v0.1 的默认值。

### 4.3 确定性抽样

```text
salt      = sha256("<period>|<repo>|crew-v1")
key       = sha256(salt + "|" + class + "|" + target_id)
selected  = sort(key) 的前 k 个；k = max(min, ceil(rate * population))
```

- salt 是公开的、写在 audit 报告里；第二个人用同一命令、同一 commit 必须得到同一组 ID。
- 分层：先按类，再按 severity；population < k 时全选。
- 不允许审计者“挑容易的”；如需替换缺失 target，必须记录原因，并保持 k 不变。
- `audit --crew --json` 输出每类的 `{population, required, selected[], audited, coverage, salt}`；`coverage = audited / required`，不是 `audited / population`。

### 4.4 复核包与裁决

复核者只拿**契约 + 产物 + 证据**，不拿作者的完整对话/思路（这是独立性的关键，不是礼貌）：

- target 的 YAML（entry/rule/guard）；
- PR diff 与 `Ran`/`Broke manually`/`Not tried`；
- 证据链接（commit/PR/issue/release/check_run）与 `observed_at`；
- 验收标准、之前的 rejection 记录；
- 作者声明的 `inputs_sha256`。

裁决必须写：

```yaml
review:
  by: human:alice
  at: 2026-12-12T01:40:00Z
  independence: bound
  context_sha256: <sha256 of the packet>
  commands: ["ratchet ledger lint --strict", "bun test"]
  verdict: approve
```

- 没有 `commands` 的 approve → `review.commands_missing`（exit 4）；
- 没有 `context_sha256` → `review.context_missing`（exit 4）；
- 拒绝 → PR 上的 `changes_requested` 或 `Reject:` comment（`reasons` 枚举 + `commands` + `context_sha256`）；拒绝也必须带命令/证据，不能只写“不同意”；不额外写账本，`audit` 从 GitHub 读取；
- 同一 reviewer 连续批准、拒绝率为 0、或与作者共享 `context_sha256` → audit 告警。

### 4.5 指标

| 指标 | 定义 | 数据源 | v0.2 起始目标 | 反模式 |
| --- | --- | --- | --- | --- |
| `audit_coverage` | 已审计 / 配额要求 | audit.jsonl + tick + lease + GitHub reviews | 100% | 只报“计划审计” |
| `review_rejection_rate` | reject / (approve + reject) | GitHub reviews/comments + audit.jsonl | 10%–40% | 0% 且 review 数 ≥10 |
| `false_approval_rate` | canary 被批准 / canary 总数 | canary.jsonl | 0 | 不做 canary |
| `independence_rate` | 复核者与作者 actor/thread 不同的比例 | audit.jsonl | S1 100% bound；总体 ≥90% | 同一 agent 换名字 |
| `evidence_command_rate` | 带 ≥1 条命令的 approve / approve 总数 | entry.review | 100% | 只写“LGTM” |
| `lease_contention_rate` | acquire 失败 / acquire 尝试 | lease ref 历史 | <10% | 长期持有租约 |
| `lease_takeover_rate` | takeover 次数 / 周 | lease ref 历史 | <2/周 | 租约泄漏不处理 |
| `ledger_conflict_rate` | 有冲突的账本 PR / 账本 PR 总数 | GitHub PR | <10% | 手合并冲突 |
| `review_concentration` | 最高 reviewer 的 review 占比 | audit.jsonl | <40% | 一个人/agent 审所有 |
| `unverified_actor_share` | claimed actor 的写入占比 | audit.jsonl | 报告，不设目标 | 假装都是 bound |
| `time_to_review_p95` | 提交到首次复核的小时数 p95 | audit.jsonl | promotions <24h | 队列无限增长 |
| `duplicate_class_blocked` | 被 lint 挡住的重复 `class_key` 次数 | lint 日志/audit | >0 说明在防 | 0 且重复仍在发生 |

指标只从文件 + GitHub API 重算；分母为 0 显示 `n/a`，不显示 0%。任何 `unknown` 在 `--strict` 下 exit 4，不能写成 0。

### 4.6 Canary（种子缺陷）

- 每月 1 个，放在 `docs/ledger/audit/canary/<period>/<id>.yaml`；**不是分片**，`ledger lint` 忽略该目录。
- 包内是一个看起来正常的 promotion/entry，但埋 1 个缺陷：证据不支持 statement、`seen` 日期不独立、scope 过宽/不可执行、成本夸大。
- 交给轮换的 reviewer，按正常复核流程走；reviewer 不知道是 canary。裁决写 `canary.jsonl`：`{id, period, packet_sha256, reviewer, verdict, defects[], at}`。
- `false_approval_rate > 0` → `audit --crew --strict` exit 4；该 reviewer 在当期的所有 approve 进入 100% 复审，连续两次 canary 失败则暂停 reviewer 角色。
- 成本：每月 30 分钟，不需要付费服务/外部模型。

### 4.7 防点头的硬门（按顺序）

1. 作者 ≠ 复核者 ≠ 合并者（机械）。
2. S1、break-glass、budget override 只认 bound human（机械）。
3. agent 复核必须不同 thread，且 `independence: claimed` 不能计入 S1（机械）。
4. approve 必须带命令 + context hash（lint，机械）。
5. 确定性审计抽样 + 配额（audit，机械）。
6. canary + 假批准率（audit，机械）。
7. 拒绝率/集中度/推翻率的告警（audit，机械）。
8. 人的最终合并（流程，不可机械替代）。

**不能证明的**：两个 actor 是否私下串通、agent 是否“真的理解”。本规格只让串通变得可见、昂贵、可抽样；不假装能消灭它。

---

## 5. 失败模式

### 5.1 互相点头

| | 内容 |
| --- | --- |
| 表现 | reviewer 不跑命令就 approve；同一对作者/复核者反复出现；拒绝率 0；canary 被批准；复核包与作者上下文 hash 相同 |
| 根因 | 共享上下文/模型、自偏好、迎合、无外部反馈；验证器只做表层检查（MAST 13.48% 验证失败） |
| 检测 | `evidence_command_rate`、`review_rejection_rate`、`false_approval_rate`、`context_sha256` 重复、reviewer 对集中度 |
| 机械防线 | 作者≠复核≠合并；S1 human；独立复核包；命令必填；确定性抽样；canary；推翻后复审 |
| 残余风险 | 串通、单人类仓库、claimed 身份；只能靠审计抽样和人工合并增加成本 |
| Owner | auditor + merger |

### 5.2 租约泄漏 / 僵尸写者

| | 内容 |
| --- | --- |
| 表现 | holder 崩溃后租约一直 held；`expires_at` 过了没人接管；旧 holder 恢复后继续写；lease ref 被删除/force push；generation 跳变 |
| 根因 | 没有守护进程、进程被杀、时钟偏移、没有 release、ref 未保护 |
| 检测 | `lease_takeover_rate`、租约年龄 p95、`crew.lease_held` 失败率、lease 历史缺口、stale fence 拒绝数 |
| 机械防线 | TTL + heartbeat；过期 takeover；ref 永不删除；ruleset 禁删/禁 force push；`crew check` 的 fence + base digest；SIGINT 时 best-effort release |
| 残余风险 | 恶意 holder 持续 renew 到 1800s 硬上限；admin 绕过平台保护。硬上限之后必须 release，takeover 会记录 |
| Owner | 编排者 + auditor |

### 5.3 审计者被同化成橡皮章

| | 内容 |
| --- | --- |
| 表现 | 审计全 approve、无发现；拒绝率趋近 0；canary 漏掉；审计用时越来越短；同一审计者占比 >60%；审计包直接复制作者的 `Ran` |
| 根因 | 同一 harness/模型、配额压力、审计预算被生成挤占、没有后果 |
| 检测 | `review_rejection_rate`、canary、`review_concentration`、每项审计用时、模型/harness 分布、`review_overturn` 率 |
| 机械防线 | 审计者用不同 harness/模型；只给复核包；轮换；独立时间预算；canary；推翻后复审；配额未完成 exit 4 |
| 残余风险 | 足够强的迎合模型可以过 canary；人类 spot check 仍需保留 |
| Owner | 规则 owner + auditor |

### 5.4 账本分片冲突 / 手合并丢条目

| | 内容 |
| --- | --- |
| 表现 | 两个账本 PR 改同一分片；冲突时手工拼接，丢一条 entry；`updated_at` 取错；排序/`version` 断裂；同类 `class_key` 变两条 |
| 根因 | 多个 base、YAML 文本合并、没有语义合并工具、评审只看 diff |
| 检测 | `ledger_conflict_rate`；entry 数周期对比（审计）；lint 的排序/version/class 检查；`Ledger-Base` 不匹配；diff 审计抽样 |
| 机械防线 | 单写者租约；同一 target 一个 open PR；rebase 后重跑命令；禁止手改 YAML；确定性排序；base digest；分片预算 |
| 残余风险 | 手合并如果最终 lint 全绿且 entry 数没降，仍可能语义丢失；靠审计抽样和 entry 计数回归 |
| Owner | 分片 owner + auditor |

### 5.5 身份冒用 / 共享 token

| | 内容 |
| --- | --- |
| 表现 | 所有 agent 共用 bot，PR 作者相同；`Agent:` 可随便写；一个线程冒充另一个；reviewer 身份无法验证 |
| 根因 | 共享 principal；trailer 自述；没有 per-agent 凭据 |
| 检测 | `unverified_actor_share`、`run_id` 重复、branch/worktree 与 actor 不符、审计抽样 |
| 机械防线 | `actors.yaml` 注册 + owner；agent 90 天过期；claimed/bound；S1 必须 human；专用 principal 留到 v0.3 |
| 残余风险 | claimed 身份不是证明；agent 复核只算 advisory，不能单独满足 S1 |
| Owner | 编排者 + 规则 owner |

### 5.6 tick 双跑 / 水位线倒退

| | 内容 |
| --- | --- |
| 表现 | schedule 与 manual 同时跑；两个 tick PR；同一 `tick_id` 覆盖；水位线回退；同一事件重复产候选 |
| 根因 | 没有锁、窗口重叠、时钟偏移、失败重跑 |
| 检测 | `tick.exists`、`tick.pr_open`、`watermark.regression`、`seen-events` 重复、tick 报告 `status=partial` |
| 机械防线 | ledger 租约；tick 报告不可覆盖；open PR 检查；水位线单调；`--since` 取最大值；幂等测试 |
| 残余风险 | tick PR 关闭不合并 → 下次重跑，属于预期行为，不是丢数据 |
| Owner | tick bot 的 owner + auditor |

### 5.7 配额游戏（Goodhart）

| | 内容 |
| --- | --- |
| 表现 | `audit_coverage` 100% 但零发现；抽样只挑容易的；canary 不做；拒绝率被“只审通过的”操纵 |
| 根因 | 指标变成目标；审计者和作者同源 |
| 检测 | 发现密度、canary、样本分布、`review_overturn`、审计用时、拒绝率与发现率的相关性 |
| 机械防线 | 确定性抽样；公开 salt；canary；审计报告列 negative space（没审什么、为什么）；指标轮换 |
| 残余风险 | Goodhart 不可消灭；需要季度换指标/换审计者 |
| Owner | 规则 owner |

---

## 6. v0.2 切法

### 6.1 进 v0.2（P0）

| # | 交付 | 为什么是现在 | 验收（可观察） |
| --- | --- | --- | --- |
| 1 | Actor registry + schema v2 + `ledger migrate` + lint 独立性 | 没有 actor，租约和复核都无法归因 | `migrate --dry-run` 列出每处变化且不改证据/ID/状态；`ledger lint` 拒绝自审、S1 agent 复核、未知/过期 actor、bot 复核；4 个负例测试 |
| 2 | `crew lease acquire/renew/release/status` + lease ref + `crew check` | 并发写账本的最小正确性 | 两个并发 acquire 恰好一个 0、一个 6；过期 takeover generation+1 且旧 renew 6；stale `Lease`/`Ledger-Base` 的 PR check 4；lease ref 删除/force push 被 ruleset 拒绝 |
| 3 | `promoted.review` + reject 契约 + `review_overturn` 事件 | 把“复核过”变成可审计的证据 | approve 无 `commands` → 4；reject 无 reason/命令 → 4；拒绝率能从 GitHub review/comment 算出；连续 3 次拒绝告警 |
| 4 | `audit --crew`：配额、确定性抽样、指标、canary | 没有这些数字，多 agent 只会更快地互相点头 | 同 period 跑两次 sample ID 完全一致；配额不足 `--strict` 4；canary 假批准 → 4；指标含 coverage/rejection/independence/contention/takeover/conflict |
| 5 | tick 并发：租约、`tick.exists`、`tick.pr_open`、水位线回归 | 两个 tick 是 crew mode 最现实的并发 | 并发 tick 一个 6；同 tick_id 不覆盖；open tick PR 6；watermark 回退 6；同一窗口重跑结果一致 |
| 6 | break-glass actor 规则 | agent 不能成为例外通道 | agent request/approve → 4；两个不同 human 才能开；过期 `--strict` 4；audit 单列 |
| 7 | PR 模板字段 + `ratchet-crew` required check | 让规则在合并点生效，而不是靠文档 | 模板含 `Actor:`/`Lease:`/`Ledger-Base:`；改账本的 PR 缺字段 → check 红；不改账本的 PR no-op 绿 |
| 8 | R-crew 规则进入 `docs/code-standards.md`，AGENTS 路由指向本文 | 规则要有检查方式和事故 | code-standards 规则数仍 ≤15？→ 需要合并/替换；lint 检查每条有“防的事故” |
| 9 | 两周 dogfood + 指标基线 | 没有基线，阈值都是猜的 | 本仓库 2 周：0 丢更新、0 未记录绕过、≥3 次 promotion/retire、audit 由第二人复现差异 0 |

注：第 8 条与现有 15 条 founding rules 的预算冲突，实现时应把 crew 规则合并进现有条目或走 ADR 提高上限；本文只定义“需要这些检查”，不替规则 owner 决定编号/合并方式。

### 6.2 推后（P1/P2）

| 项 | 触发条件 | 为什么不是 v0.2 |
| --- | --- | --- |
| 分片/条目级租约 | 账本写入 PR >3/天持续 2 周，或 `lease_contention_rate` >25% | 单写者已够；多锁带来死锁/泄漏/顺序问题，收益未证实 |
| 每 agent 专用 GitHub App 身份 | 需要外部贡献者或合规审计 | 需要平台 admin、secret 管理；v0.2 用 claimed + 抽样承认缺口 |
| 自动合并账本 PR | 永不 | 合并是最后一道人工门；自动合并会让“作者=合并者” |
| agent 复核 S1 | 只有 canary 连续 6 个月 0 漏报 + 两个独立 human 同意 | 自偏好/迎合证据不足；S1 是事故级 |
| 模型/评审路由、辩论协议 | 有对照数据证明优于独立复核 | 公开证据不支持等成本辩论优于 self-consistency；先做配额 |
| 实时面板/UI | 有人每天看 | v0.2 的 audit 报告是文件；UI 是 P3 |
| 跨仓库账本 | 第二个仓库接入 | 单仓单账本是 v0.1 不变量；跨仓是 v0.3 |
| 自动 rebase/自动修冲突 | 永不自动改账本内容 | 手合并丢条目是已知风险；自动修更危险 |
| 规则合并/多 entry 规则 | 独立的 v0.2 线程 | 不属于 crew mode 的并发/身份问题 |

### 6.3 明确不做（v0.2 的反目标）

1. **不做分片/条目级细粒度租约。** 一个 `ledger` 租约已经串行化所有账本写入；账本写入频率低，细粒度锁只会增加死锁、泄漏、顺序和调试成本，换不来可测吞吐。
2. **不做 agent 共识即晋升。** 两个 agent 同意不是验证；S1 必须 bound human，S2/S3 的 agent 复核必须带命令、独立 thread，并进入审计抽样。
3. **不把租约写进 `docs/ledger/`。** 账本不是工作队列；租约是执行面，放 lease ref。
4. **不自动合并账本 PR。** 作者/复核/合并三角必须保持分离。
5. **不建服务/数据库/队列。** 只用 git + GitHub API + 现有 token；没有守护进程。
6. **不做 UI。** v0.2 的输出是 CLI + `audit` 报告文件。

### 6.4 迁移与发布

1. 在 v0.1 最后一个 release 打 tag（例如 `v0.1.x`），保留可回滚的二进制。
2. `ledger migrate --to 2 --dry-run` 的输出进 PR；确认后迁移，单独 PR，不改业务条目。
3. v0.2 二进制先在**本仓库** dogfood 两周：租约、复核、audit、tick 全部跑一遍；再选一个试点仓库。
4. 发布仍走 `release-gate` 的精确 SHA 流程；v0.2 不改变发布谓词。
5. 回滚：revert 迁移 PR + 用 v0.1.x 二进制；lease ref 不影响回滚（它不在账本里）；已合并的 v0.2 entry 需要手工迁回 v1 表示（保留 `reviewed_by` 可读），迁移 PR 里写清回滚脚本。

### 6.5 v0.2 验收总表

- [ ] 并发 acquire：1 个成功、1 个 exit 6；无两个 holder。
- [ ] 过期 takeover：generation+1、`takeover_from` 正确；旧 holder renew exit 6。
- [ ] stale fence / stale base 的 PR：`crew check` exit 4，消息给出重新 acquire + rebase 的指令。
- [ ] 两个并发 tick：一个 exit 6；同 tick_id 不覆盖；水位线不回退。
- [ ] 两个同 `class_key` 的 add：第二个 lint exit 4；改成 observe 后通过。
- [ ] S1 agent 复核 / 自审 / 无命令 approve：全部 exit 4。
- [ ] break-glass：agent request/approve exit 4；两个不同 human 通过；过期 strict exit 4。
- [ ] audit：同 period 两次抽样 ID 一致；配额不足 strict exit 4；canary 假批准 exit 4。
- [ ] lease ref：删除/force push 被 ruleset 拒绝；正常 fast-forward 通过。
- [ ] 两周 dogfood：0 丢更新、0 未记录绕过、audit 由第二人复现差异 0。
- [ ] 无 secrets、无付费服务、无云端组件、无数据库。

---

## 7. 未决问题（需要 Captain/owner 裁决）

1. **第二个人。** 当前仓库只有一个人类账号。break-glass 需要两个不同的人；S1 需要至少一个 bound human 复核（如果作者是人，就需要另一个人）。没有第二个人时，v0.2 只能选择“S1 不晋升/不 break-glass”，不能靠 agent 补位。这是产品约束，不是实现问题。
2. **agent 身份强度。** v0.2 是否接受 claimed agent + 审计抽样，还是必须先做每 agent 专用 GitHub App 身份？后者需要平台 admin 和 secret 管理；本文建议 v0.2 接受 claimed，S1 不依赖它。
3. **`ratchet-crew` 是否设为 required check。** 设为 required 才能挡住缺 `Lease`/`Ledger-Base` 的 PR；代价是所有 PR 多一个 check，且需要 token 读 lease ref。建议设为 required。
4. **账本写入基线。** 先量两周：每周多少 promotion/retire/add/tick PR、冲突率、租约等待时间；再决定是否值得做分片级租约。
5. **规则预算。** R-crew 12 条与现有 15 条 founding rules 的预算冲突；是合并进现有条目，还是走 ADR 把上限提到 20？由规则 owner 决定。

---

## 8. 参考

- 仓库契约：[PRD v0.1](prd-v0.1.md) · [数据模型](data-model.md) · [CLI](cli.md) · [门禁](gates.md) · [架构](architecture.md) · [Code standards](code-standards.md) · [Ledger policy](ledger/README.md) · [ADR-0001](decisions/0001-bootstrap.md)
- 调研（Captain drive，不随仓库发布）：[多 agent 编排对照](drive://captain-magpie/reports/orchestration-patterns.md)（§0 结论、§2.2 量化边界、§3.3 lease/fencing、§4 防点头、§5 必要性分级）；[建论](drive://captain-magpie/reports/BUILD-THESIS.md)（§5 编排、§9 三个数字）
- 平台语义：[Git refs API](https://docs.github.com/en/rest/git/refs) · [Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [Required status checks](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- 本文引用的外部研究数字均转引自[编排对照](drive://captain-magpie/reports/orchestration-patterns.md)；一手论文/报告见该文的参考文献。二手转引不当作本仓库的一手证据。
