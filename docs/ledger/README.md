# Ledger policy

**账本不是工作队列。** 它记录已经发生的事、证据和规则，不记录谁在做什么、什么时候到期、优先级；
没有 assignee、due date、priority、评论线程。出现这些字段，lint 直接拒绝。

> 规格以 [docs/data-model.md](../data-model.md) 为准；本文只讲用法与预算。
> 预算是硬失败：超限 exit 4，不是 warning。

## 文件地图

```text
docs/ledger/
  README.md                 # 本文件：政策与预算
  index.yaml                # 分片索引 + owner 角色
  shards/<name>.yaml        # 每个分片一个文件；只放 active 条目
  rules.yaml                # 晋升后的规则
  guards.yaml               # 规则 ↔ 守卫测试登记
  state/watermarks.yaml     # 每源 reviewed-through
  state/seen-events.jsonl   # 已处理事件（幂等）
  state/audit.jsonl         # 只追加的审计事件
  state/rule-hits.jsonl     # 规则命中（v0.2 写入）
  state/break-glass.yaml    # 例外与到期
  ticks/                    # tick 报告（md + json）
  archive/                  # 退役条目的墓碑
  audit/                    # 季度审计报告
```

## 分片

| 分片 | 作用域 | Owner | 条目 |
| --- | --- | --- | --- |
| `release` | 发布、tag、CI 绿、回滚（新候选的入口） | `role:release-owner` | 0 |
| `release/history` | 已固定证据的发布类条目 | `role:release-owner` | 3 |
| `verification/ci` | CI 红跑、复现纪律（新候选的入口） | `role:verification-owner` | 0 |
| `verification/ci-2` | 已固定证据的 CI 红跑条目 | `role:verification-owner` | 2 |
| `verification/release` | 发布/verify 路径的红跑 | `role:verification-owner` | 1 |
| `verification/discipline` | 修类、flake 这类非流水线的验证纪律 | `role:verification-owner` | 2 |
| `process` | 评审、合并、head、报告负空间、计数 | `role:rules-owner` | 4 |
| `merge` | 本仓库自己的合并时机、head 机制、PR 规模 | `role:rules-owner` | 2 |
| `artifact` | 发布产物本身可不可用：npm 可安装、默认下载能跑 | `role:release-owner` | 2 |

一个分片一个 YAML 文件，只放 active 条目；退役条目移到 `archive/`，不要留在分片里。
分片预算：`<=150` 行、`<=40` 条、`<=8KB`；超限先合并同类项或退役，不提高预算。

分片名可以带命名空间（`verification/ci`），ID 前缀只取第一段（`L-verification-*`），文件名由
`index.yaml` 的 `path` 决定（`shards/verification-ci.yaml`）。拆片因此不需要改任何已有 ID。
同一作用域有多个分片时，tick 把新候选写进序列化后字节数最小的那个；拆出来的历史分片不会把新批次
挤回一个分片。

`merge` 和 `artifact` 是 2026-12-11 按作用域拆出来的：`process`、`release` 再加两条就撞 150 行
上限，而撞上限的后果不是报错，是 **tick 静默跳过候选**（`SKIPPED CANDIDATES` + `shard.over_budget`）。
`process` 的 `0001`（只合并被审过的 head）语义上属于 `merge`，但 ID 永不复用、不搬条目，所以它留在原地。
新条目先看作用域，再看文件名；拆 shard 比抬高预算便宜。

## 命令（v0.1）

```bash
ratchet ledger lint                      # schema、证据、分片与会话预算；超限 exit 4
ratchet ledger add --from entry.yaml     # 只产 candidate；evidence[] 为空直接拒绝
ratchet ledger promote L-release-0001 --reviewed-by <second> --online --pr <owner/repo#n> \
  --scope 'src/**' --mechanizable false --reason-code JUDGMENT \
  --manual-question '<question>' --manual-where '<file:line>'
ratchet ledger retire R-release-0001 --reason sunset --by <handle>
ratchet ledger retire L-release-0002 --reason rejected --by <handle> \
  --reviewed-by <backup-handle> --note 'counter-evidence in owner/repo#n'
ratchet ledger list --shard release --state candidate --json
```

`observe` / `verify` 尚未接线；在它们落地前，追加证据直接编辑分片 YAML，然后重新跑 `lint`。

## 条目

字段与约束以 [data-model §4](../data-model.md) 为准。最小形态：

```yaml
- id: L-release-0001
  statement: tag 只落在精确 SHA 有 completed green push run 的 commit 上。
  why: 在 cancelled run 上发版，把没测过的树交给用户；回滚要 40 分钟。
  kind: seen
  class_key: release-exact-sha
  severity: S1
  evidence:
    - {type: release, repo: owner/repo, tag: v0.1.0, observed_at: "2026-10-05T16:10:15Z"}
  dates: ["2026-10-05"]
  since: null
  last_verified: null
  last_evidence_at: "2026-10-05T16:10:15Z"
  state: candidate
  owner: role:release-owner
  shard: release
  version: 1
  created_at: "2026-12-11T00:00:00Z"
  updated_at: "2026-12-11T00:00:00Z"
```

硬约束：

- **ID**：`L-<分片>-<4 位序号>`，全局唯一，永不复用。
- **一条 active entry 一个 `class_key`**。同类新事件用 `observe` 追加证据，不新建条目。
- **`seen` 与 `open_since` 互斥**。`seen` 只记独立事件；持续未修用 `open_since` + `last_verified`。
  挂得久不构成晋升条件。
- **无证据不入账**。`evidence[]` 至少一条；`why` 必须写具体代价（数字、链接、ID 或代价词 + 对象）。
- **状态只有三态**：`candidate` / `promoted` / `retired`。没有 `in_progress`、`blocked`。
- **退役是移动，不是删除**。保留墓碑、证据链接和 `replaced_by`。

## 计数法

- **事件**：一次新的、独立的变更或失败，有自己的 PR/commit/issue/run。只有事件加 `dates[]`。
- **持续**：同一个未修复缺陷又被看到，没有新变更。更新 `last_verified`，不加日期。
- **复发**：同一类问题的新事件。加日期 + 新证据，并链接早先事件。
- 不算事件：同一个 PR 在两次 tick 里出现、同一个 tag、workflow 重跑、风格偏好。

## 晋升与退役

晋升全部满足才可写 `rules.yaml`：

1. 3 个独立日期；或 1 个 S1 + 1 条证据；
2. 有 `Check`：守卫测试、CI 检查，或写清“谁、何时、查什么”的人肉检查；
3. 记录真实的复核来源 `review_basis`：`second-party`（`--online` 证明人类 `reviewed_by` ≠ PR 作者/作者/执行人）、`agent`（受信 agent handle + 写清核对内容的 `verified_by`）、或 `self`（active 时 lint warning）；旧记录没有这个字段时按 self 读取并报 `promotion.review_basis_legacy` warning，不拒绝旧账本；
4. 预算允许，且同类条目已合并。

退役：180 天没有新证据、没有命中、没人引用 → 季度裁决；被反证/造成伤害 → 立即退役并复盘；
已机械化且连续 60 天绿 → 归档阅读副本，测试保留。永远不要静默删除。

## 水位线

`state/watermarks.yaml` 按源记录 `(at, id)`；`(at, id)` 之前的事件要么被分类，要么被显式排除。
新值小于旧值是 `watermark.regression`（exit 6），不写文件。水位线不是质量证明，是覆盖边界。

## 回填说明（2026-12-11）

10 条初始条目来自 `yetone/magpie` 的审计，快照为 main `1cc1b40a`（2026-12-11）：

- 回填的 10 条状态是 `candidate`，不是 `promoted`；`rules.yaml` 里现在的 3 条规则用的是
  本仓库自己的事件（`L-merge-0101`、`L-release-0101`、`L-release-0102`），见下一节。
- 聚合数字（tag 数、绿跑比例、取消数）按 tag commit 上的 check-runs 统计，不按 release notes。
- 上游账本在 2026-11-30 被整理过（`60a02bbae`）；引用时保留版本 SHA。
- 本仓库自己的事件从 `-0101` 开始编号，回填条目占用 `0001-0099`。

## 与 `docs/code-standards.md` 的关系

`docs/code-standards.md` 是 15 条 founding rules 的人读版本，通过
[ADR-0001](../decisions/0001-bootstrap.md) 在 bootstrap 时直接采纳，不等 3 个本地事件。
之后新增/修改规则必须走账本晋升，不再走 bootstrap 例外。

## 本仓库自己的规则（2026-12-11）

`rules.yaml` 不再为空：3 条规则都来自 2026-12-10 这一天本仓库自己的事故，各自 1 个事件，
所以只能是 S1（`allow_s1_single_event`）——不到 3 个日期、又不够 S1 的类只能停在 candidate。

| 规则 | 事件 | 为什么能晋升 |
| --- | --- | --- |
| `R-merge-0101` | PR #16 的 update-branch 把 Reviewed-head 作废 | S1 + 1 条证据 |
| `R-artifact-0101` | v0.1.3 发布成功但匿名 packument 404 | S1 + 1 条证据 |
| `R-artifact-0102` | v0.1.0 默认下载带 S4 dot-tag abort | S1 + 1 条证据 |

**复核来源要写真实的那一种。** `review.mode: self-signed` 或 `agent-pair` 的仓库不能写
`second-party`，但 agent 的 `review_basis: agent` + `verified_by` 仍然是证据，只是它不是第二个人的
签字（ADR-0004、ADR-0007）。agent-pair 的 `verified_by` 要写复核线程号 + 它具体检查了什么。 现在 3 条规则的 `review_basis` 是 `agent`：`capy-ai` 不是人，
它逐条回读了 PR、SHA、run，核对内容写在 `verified_by` 里，所以不再放进 `reviewed_by`。
`owners[].backup` 只保留退役复核的含义。`L-merge-0102`（6,603 行的 PR #6）因此仍是 candidate：
它只有 1 个日期，而 S3 不能走单事件晋升。这是当前流程的真实缺口，不要用抬高 severity 来绕过。
