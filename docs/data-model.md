# Ratchet 数据模型（v0.1）

> 状态：v0.1 冻结（2026-12-11）；v0.2 crew mode 的 `agents.yaml`、`author_agent`、`attested_at_commit` 见 §4.8 与 §10.2
> 本文定义**落盘结构**：字段、类型、约束、示例、状态机、校验错误码。行为契约见 [cli.md](cli.md)，用户故事见 [prd-v0.1.md](prd-v0.1.md)。
> 设计依据：`reports/process-as-product.md` §3（实体）、§4（门禁）、§5（tick）、§6（守卫）、§7（审计）、§8（预算/退役）。

---

## 1. 不变量（先看这 10 条）

1. **文件是唯一真相。** 没有数据库、没有服务端状态；索引与面板只能从文件 + 平台 API 重建。
2. **一个仓库一个账本。** 账本根默认 `docs/ledger/`；v0.1 不支持跨仓聚合。
3. **一条 entry 只属于一个分片。** 跨子系统用 `cross_refs` 引用，不复制。
4. **一个 `class_key` 同时最多一条 active entry。** 同类新事件追加 evidence，不新建条目。
5. **`seen` 与 `open_since` 互斥。** `seen` 有 `dates[]`、没有 `since/last_verified`；`open_since` 相反。
6. **无证据不入账。** `evidence[]` 为空或不可解析，lint 直接失败。
7. **ID 永不复用。** 退役条目的 ID 留在墓碑里；新条目不能占用。
8. **状态只有三态。** `candidate` / `promoted` / `retired`；没有 `in_progress`、`blocked`、`todo`。
9. **退役是移动，不是删除。** entry 从分片移入 `archive/`，保留证据链接与 `replaced_by`。
10. **预算硬失败。** 超限是 exit 4，不是 warning；调预算需要 ADR + 审计事件（v0.2 提供 `budget_override` 记录）。

---

## 2. 文件地图

```text
ratchet.yaml                              # 工具配置（gate/ledger/tick/audit）
docs/ledger/
  README.md                               # 政策：不是工作队列、预算、晋升/退役
  index.yaml                              # 分片目录 + owner 角色
  agents.yaml                             # 自动化身份登记（crew mode）
  shards/<name>.yaml                      # entry 快照（active；按分片切）
  rules.yaml                              # 晋升后的规则（active + retired）
  guards.yaml                             # 规则↔守卫测试登记
  state/
    watermarks.yaml                       # 每源水位线（提交以便审计）
    seen-events.jsonl                     # 已处理事件 ID，保留 90 天，用于幂等
    audit.jsonl                           # 仅追加的审计事件
    rule-hits.jsonl                       # 规则命中（v0.2 写入；v0.1 只读/为空）
    break-glass.yaml                      # 人工例外与到期
  ticks/<tick_id>.json                    # 机器可读报告
  ticks/<tick_id>.md                      # 人读报告
  archive/<entry_id>.yaml                 # 退役墓碑（含证据归档）
  audit/<period>.md                       # 季度审计报告（`ratchet audit --out`）
```

**为什么不是数据库**：YAML 的 diff 可 review，PR 是事务；SQLite/Postgres 只能做派生索引（v0.1 不建）。任何只存在于数据库的字段都不允许。

---

## 3. 配置：`ratchet.yaml`

### 3.1 结构

```yaml
schema_version: 1
repo: acme/app
default_branch: main

gate:
  required_workflows: [ci]              # 每个都必须有 push+success
  release_tag_pattern: '^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$'
  require_ancestor: true

review:
  mode: approval                        # approval | self-signed；见 §3.2 与 ADR-0004

ledger:
  dir: docs/ledger
  budget:
    shard_max_lines: 150
    shard_max_entries: 40
    shard_max_bytes: 8192
    session_max_bytes: 24576
    session_max_lines: 450
    rules_max_lines: 200
    evidence_max: 5
  sunset_days: 180
  promotion:
    min_distinct_dates: 3
    allow_s1_single_event: true

tick:
  signals: [S1, S2, S3, S4]             # v0.1 不接受 S5
  overlap_hours: {commits: 48, prs: 48, issues: 72, releases: 72, checks: 24}
  lag_minutes:   {commits: 5, prs: 5, issues: 10, releases: 10, checks: 15}
  hotfix_window_hours: 24
  repeat_window_days: 30
  max_window_days: 30
  max_api_calls: 500
  coverage_target: 1.0
  exclude:
    paths: ["docs/**", "**/*.md"]
    labels: ["dependencies", "skip-tick"]
    authors: ["dependabot[bot]", "github-actions[bot]"]

audit:
  targets:
    release_satisfaction: 1.0
    tick_coverage: 1.0
    guard_conversion: 0.30
```

### 3.2 约束

| 字段 | 类型 | 约束 | 默认 |
| --- | --- | --- | --- |
| `schema_version` | int | 必须为 `1`；更高版本 exit 3 | 必填 |
| `repo` | string | `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` | 必填 |
| `default_branch` | string | 非空；必须存在于远端（`doctor --online` 校验） | `main` |
| `gate.required_workflows` | string[] | ≥1；每项是 workflow `name`（不是文件名） | `[ci]` |
| `gate.release_tag_pattern` | regex | 必须锚定 `^...$`；必须能匹配 `v0.0.1` | 见上 |
| `review.mode` | enum | `approval` 要求非作者 APPROVED review + 当前 head 签名；`self-signed` 只有 body 签名并打 warning | `init --github` 按写权限人数选（>1 approval，1 self-signed，读不到 approval）；旧配置缺省 `self-signed` |
| `ledger.dir` | path | 仓库内相对路径；不能是 `..` | `docs/ledger` |
| `ledger.budget.*` | int | 正整数；`evidence_max` 1..5；`session_max_bytes` ≥ `shard_max_bytes` | 见上 |
| `ledger.sunset_days` | int | 30..365 | 180 |
| `tick.signals` | enum[] | 只能含 `S1,S2,S3,S4`；`S5` → exit 3 | 全部四个 |
| `tick.overlap_hours` | map | 每源 0..168；应至少覆盖一次调度间隔 | 见上 |
| `tick.repeat_window_days` | int | 1..90；S2 回看 closing PR 的窗口 | 30 |
| `tick.max_window_days` | int | 1..30 | 30 |
| `tick.coverage_target` | float | 0.5..1.0；v0.1 默认要求每个 merged PR 都分类 | 1.0 |
| `tick.exclude.paths` | glob[] | 相对路径；不能是 `**` | — |

**不做**：配置里没有 `assignee`、`priority`、`due_date`、`labels`（除 tick 排除标签）、没有 `database`、没有 `server`、没有模型/API key。出现未知键 → exit 3（防止拼写错误静默生效）。

---

## 4. Ledger 实体

### 4.1 `index.yaml`

```yaml
schema_version: 1
repo: acme/app
updated_at: 2026-12-11T02:00:00Z
shards:
  - name: runtime/queue
    path: shards/runtime-queue.yaml
    owner: role:runtime-owner
  - name: ci/release
    path: shards/ci-release.yaml
    owner: role:ci-owner
  - name: review
    path: shards/review.yaml
    owner: role:review-owner
owners:
  - role: role:runtime-owner
    handle: alice
    backup: bob
  - role: role:ci-owner
    handle: bob
    backup: alice
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `shards[].name` | string | `^[a-z][a-z0-9-]*(/[a-z][a-z0-9-]*)?$`；唯一；第一段用作 ID 前缀 |
| `shards[].path` | path | 相对账本根（`ledger.dir`）；必须在仓库内；文件名唯一 |
| `shards[].owner` | role | 必须出现在 `owners[]` |
| `owners[].role` | string | `^role:[a-z][a-z0-9-]*$`；唯一 |
| `owners[].handle` | string | 人类 GitHub handle：`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`；不带 `@` |
| `owners[].backup` | string | 可选；不能等于 `handle` |

**容量是全局的**（`ratchet.yaml` 的 `ledger.budget`），v0.1 不做每分片覆盖；需要不同容量时拆仓库或等 v0.2。

### 4.2 分片文件

```yaml
schema_version: 1
shard: runtime/queue
updated_at: 2026-12-11T02:00:00Z
entries:
  - id: L-runtime-0042
    # ... 见 4.3
```

约束：

- 一个文件只放一个分片的 active entry；不允许 `retired`。
- `entries[]` 顺序即渲染顺序：severity 升序（S1→S3），再 `sunset_at` 升序，再 `id` 字典序。
- 文件 ≤150 行（按渲染器输出计，YAML 缩进按 2 空格）、≤40 条、≤8KB。
- `updated_at` 每次写入更新；不参与业务判断。

#### 4.2.1 墓碑文件 `archive/<id>.yaml`

退役是移动，不是删除。墓碑复用 entry 文档但用 `entry:` 包一层，便于归档多个字段而不与分片格式混淆：

```yaml
schema_version: 1
archived_at: "2026-12-11T02:00:00Z"
shard: release
entry:
  id: L-release-0001
  # ... 完整 entry；state=retired；retired{reason,at,by,replaced_by,pr,note}
```

约束：文件名（去掉 `.yaml`）必须等于 `entry.id`；`entry.state` 必须是 `retired`；`retired.reason/at/by` 必填；
`reason=merged|superseded` 需要 `replaced_by`，`reason=rejected|duplicate` 需要 ≥20 字的 `note`。
`ledger lint` 校验墓碑完整性；`ledger list --state retired` 从 `archive/` 读取。

### 4.3 Entry

```yaml
id: L-runtime-0042
statement: 改 rowSource 的 go:embed 集必须轮换 rowSourceKey。
why: 否则每个用户升级时重读每个调用分片；同类问题已发生 3 次（acme/app#1045、#1120、#1188）。
kind: seen
class_key: row-source-key-rotation
severity: S2
evidence:
  - {type: commit, repo: acme/app, sha: 9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c, observed_at: 2026-10-05T12:00:00Z, note: 首次引入 embed 集}
  - {type: issue, repo: acme/app, number: 1794, observed_at: 2026-10-12T08:30:00Z, note: 用户升级后重读分片}
  - {type: pr, repo: acme/app, number: 1188, observed_at: 2026-10-20T03:10:00Z, note: 第二次同类修复}
dates: [2026-10-05, 2026-10-12, 2026-10-20]
since: null
last_verified: null
last_evidence_at: 2026-10-20T03:10:00Z
state: promoted
owner: role:runtime-owner
shard: runtime/queue
cross_refs: []
created_by: alice
promoted:
  rule_id: R-runtime-0042
  at: 2026-10-21T02:00:00Z
  by: alice
  review_basis: second-party
  reviewed_by: bob
  verified_by: null
  pr: acme/app#1201
retired: null
supersedes: []
legacy: null
version: 3
created_at: 2026-10-05T12:05:00Z
updated_at: 2026-10-21T02:00:00Z
```

#### 4.3.1 条目 ID

条目 ID 是**内容寻址**的，不是计数器：

```
L-<shard 第一段>-<sha256(class_key + ":" + first_evidence_id)[0:12]>
```

`first_evidence_id` 是产出这条 entry 的那个事件的稳定身份（commit sha、run id、`pr` + number、release tag），
所以同一个事件在两台机器、两个 agent 上算出同一个 ID：重复写入是 no-op，不是冲突。人写的条目可以加可读
后缀（`L-process-a1b2c3d4e5f6-hotfix-shadowing`）。

v0.1 的 `L-<shard>-<4 位>` 旧 ID **永久合法**，`ledger lint` 两种都接受；`data.legacy_ids` 报出旧 ID
的条数，让仓库自己看到迁移债务。不要为了迁移改既有 ID：账本里所有引用（`rule.entry_ids`、审计事件）
都按 ID 指向条目。

#### 字段表

| 字段 | 类型 | 必填 | 约束 | 示例 |
| --- | --- | --- | --- | --- |
| `id` | string | 是 | `L-<shard 首段>-<12 hex>`（内容寻址，可带 slug 后缀）或旧的 `L-<shard>-<4 位>`；全局唯一（含 archive）；永不复用 | `L-runtime-a1b2c3d4e5f6` |
| `statement` | string | 是 | 1..200 字符；祈使句；只讲一个动作；避免「注意」「小心」这类不可执行的空话（复核人判断，不进 lint） | `改 rowSource …` |
| `why` | string | 是 | 1..500 字符；必须含成本标记（见 4.6） | `否则每个用户…` |
| `kind` | enum | 是 | `seen` \| `open_since` | `seen` |
| `class_key` | slug | 是 | `^[a-z][a-z0-9-]{2,63}$`；active 内唯一 | `row-source-key-rotation` |
| `severity` | enum | 是 | `S1` \| `S2` \| `S3`；只用于晋升阈值与排序 | `S2` |
| `evidence` | array | 是 | 1..`budget.evidence_max`；每条符合 4.4 | 见上 |
| `dates` | date[] | 条件 | 仅 `seen`：1..∞；唯一；升序；每个日期 = 某条 evidence 的 `observed_at` 日期；`open_since` 时必须缺省或为 `[]` | `[2026-10-05,…]` |
| `since` | date | 条件 | 仅 `open_since`：必填；≤ `last_verified` ≤ 今天；`seen` 时必须缺省或为 `null` | `2026-09-11` |
| `last_verified` | date | 条件 | 仅 `open_since`：必填；≥ `since`；≤ 今天；`seen` 时必须缺省或为 `null` | `2026-12-11` |
| `last_evidence_at` | datetime | 是 | UTC；= `max(evidence[].observed_at)`；用于日落 | `2026-10-20T03:10:00Z` |
| `state` | enum | 是 | `candidate` \| `promoted` \| `retired` | `promoted` |
| `owner` | role | 是 | 必须存在于 `index.yaml` 的 `owners[]` | `role:runtime-owner` |
| `shard` | string | 是 | 必须存在；等于所在分片 | `runtime/queue` |
| `cross_refs` | id[] | 否 | 指向其他分片的 active entry；不得自引用 | `[]` |
| `created_by` | string | 是 | 人类 GitHub handle：`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`；不能是 `bot:`；用于复核独立性 | `alice` |
| `author_agent` | string\|null | 否 | 已登记在 `agents.yaml` 的 key；agent 写入时必填；与 `created_by` 并存 | `capy-ai` |
| `source` | string\|null | 否 | 只允许 `session:<id>`（`^session:[a-z0-9-]{1,64}$`）；只有 `ratchet code` 的 `note` 写入；不改变 `created_by`，也不代表已复核 | `session:20261211t085225z-fa95` |
| `attested_at_commit` | string\|null | 否 | 完整 40 位小写 commit SHA；指向包含这次账本写入的提交；缺失不报错 | `9f2c1e0b…` |
| `promoted` | object\|null | 条件 | `state=promoted` 时必填；`rule_id/at/by/review_basis` 必填，`reviewed_by`（仅 second-party）、`verified_by`（仅 agent）；`pr` 可读旧数据，CLI 晋升必填 | 见 4.7 |
| `retired` | object\|null | 条件 | `state=retired` 时必填；见 4.7 | `null` |
| `supersedes` | id[] | 否 | 被本条合并/取代的旧 ID（v0.1 只允许指向 retired） | `[]` |
| `legacy` | object\|null | 否 | v0.2 回填保留：`{source, sha, line}`；v0.1 不产生 | `null` |
| `version` | int | 是 | ≥1；每次变更 +1；乐观锁 | `3` |
| `created_at` | datetime | 是 | UTC；首次写入 | `2026-10-05T12:05:00Z` |
| `updated_at` | datetime | 是 | UTC；每次变更 | `2026-10-21T02:00:00Z` |

**`budget` 不落盘**：每条的 `lines`、`evidence_max`、`ttl_days`、`sunset_at` 都由配置与字段派生（见 §9）。`ledger list --json` 会输出派生值，但文件里不存，避免手写漂移。（这是对 research spec §3.2 的有意修正；spec §3.11 本身也要求「派生而非存储」。）

**`promoted.commit` 不落盘**：`promoted.at` 是命令执行时间，`pr` 是复查入口；具体 commit 由 git 历史与 `audit.jsonl` 定位。避免 CLI 在提交前写一个不存在的 SHA。

#### 4.4 Evidence

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `type` | enum | 是 | `commit` \| `pr` \| `issue` \| `release` \| `check_run` \| `file` \| `command` |
| `repo` | string | 是 | `owner/name`；跨仓证据必须写 |
| `sha` | string | 条件 | `type=commit`：40 位小写 hex |
| `number` | int | 条件 | `type=pr/issue`：≥1 |
| `tag` | string | 条件 | `type=release`：非空；不要求 semver（可能是预发布） |
| `run_id` | string | 条件 | `type=check_run`：数字字符串 |
| `path` | string | 条件 | `type=file`：仓库相对路径；不得以 `/` 开头或含 `..`；lint 检查文件存在 |
| `line` | int | 条件 | `type=file`：≥0 的整数行号 |
| `command` | string | 条件 | `type=command`：非空命令原文；由 agent 自报运行 |
| `exit_code` | int | 条件 | `type=command`：整数退出码 |
| `url` | string | 否 | 可解析的 `https://github.com/...` 链接；host 必须是 github.com，且路径指向同一个对象（commit sha / PR 或 issue 编号 / tag / run id）。`ledger lint` 离线校验结构与一致性，不请求网络 |
| `observed_at` | datetime | 是 | UTC；事件发生时间，不是录入时间 |
| `note` | string | 否 | ≤200 字符；说明这条证据证明了什么 |

约束：

- `commit`/`pr`/`issue`/`release`/`check_run` 恰好一个类型专属字段非空；其他类型字段必须为 `null` 或缺省。
- `file` 必须同时有 `path` 与 `line`，且文件在仓库里存在；`command` 必须同时有 `command` 与整数 `exit_code`。
- `command` 是**自报**证据：它只说明「agent 说它运行过」，不说明有人看着它运行。含 `command` 的 entry 必须另有 `commit`/`file`/`check_run`/`pr` 证据，否则 lint 报 `evidence.unpinned`；`ledger verify` 把 command 计入 `self_reported`，永不计入已核实。
- `observed_at` 不得晚于今天（UTC）；证据可以晚于 entry 的 `created_at`，因为 tick 会追加新观察。
- 同一 `(type, repo, 引用)` 不得重复出现；需去重。
- `repo` 不在账本仓库时，`--online` lint 只检查可访问性，不要求同仓。

#### 4.5 `seen` / `open_since` 的表示法（本模型的核心）

**同一条教训只能选一种计数方式。** 这不是风格问题，是防止「持续」被记成「复发」。

| | `seen`（事件计数） | `open_since`（持续未修） |
| --- | --- | --- |
| 语义 | 发生了 N 次**独立**事件 | 从某天起一直存在，尚未修复 |
| 必填 | `dates[]`（≥1，去重、升序） | `since`、`last_verified` |
| 禁止 | `since`、`last_verified` | `dates[]`（必须为空/缺省） |
| 证据 | 每条证据对应一个日期 | 证据用于确认「仍然存在」，不增加计数 |
| 晋升 | ≥3 个不同日期，或 S1 + 1 条证据 | 只有 S1 + 1 条证据；**挂得久不算** |
| tick 行为 | 新事件 → `observe` | 再次确认 → `verify` |
| 人类渲染 | `Seen 3× (2026-10-05, 2026-10-12, 2026-10-20)` | `Open since 2026-09-11 (91d) · last verified 2026-12-11 · Seen 0×` |
| JSON | `seen: {count, dates}`；`open: null` | `seen: null`；`open: {since, last_verified, days}` |

**非法组合（lint 直接失败）**：

| 组合 | 错误码 | 说明 |
| --- | --- | --- |
| `kind=seen` 且 `dates` 为空 | `kind.seen_without_dates` | 没有事件就没有 Seen |
| `kind=seen` 且 `since`/`last_verified` 非 null | `kind.seen_with_open_fields` | 两种计数不能混（显式 `null` 允许） |
| `kind=open_since` 且 `dates` 非空 | `kind.dates_on_open_since` | 持续不是复发（`[]` 允许） |
| `kind=open_since` 缺 `since` | `kind.open_since_without_since` | 必须知道从哪天起 |
| `kind=open_since` 缺 `last_verified` | `kind.open_since_without_verification` | 不知道是否仍然存在 |
| `last_verified < since` | `kind.verified_before_since` | 时间倒流 |
| `dates[]` 含重复/未排序 | `kind.dates_unsorted` | 规范化失败 |
| `dates[]` 中某日期无对应 evidence | `evidence.date_without_evidence` | 日期必须可追溯 |
| 两条 active entry 同 `class_key` | `class.duplicate` | 一类一条 |
| `seen` 日期相同但证据不同 | 允许（同一日期只计一次） | `observe` 返回 `counted=false` |
| 含 `command` 且无 `commit`/`file`/`check_run`/`pr` | `evidence.unpinned` | 自报命令不能单独支撑一条规则 |
| `source` 不是 `session:<id>` | `source.invalid` | 会话来源必须可追溯 |

**为什么必须分开**：调研对象里一个挂了 90 天的 Windows race 问题按天记 `Seen`，时间越久越像「反复发生」，最后晋升出的规则是「这个 bug 很重要」而不是可执行动作。分开表示后，90 天只说明「还没修」，不构成晋升条件；晋升要靠 3 个独立事件或 1 个 S1。

#### 4.6 `why` 的成本标记（lint 启发式）

`why` 必须能让读者回答「不修会付什么代价」。机器检查（`why.no_cost_marker`）只要求命中至少一个：

- 数字 + 单位：`24h`、`3 次`、`2×`、`500ms`、`135KB`；
- 引用：`#1234`、`L-...`、`R-...`、40 位 hex、`https://...`；
- 代价词 + 对象：`用户`、`发布`、`数据`、`回滚`、`崩溃`、`资损` 之一，且全文 ≥30 字。

这是启发式，不证明语义正确；复核人仍需判断「有没有夸大」。禁止的套话：`很重要`、`影响不好`、`注意一下`、`最佳实践`。

#### 4.7 `promoted` / `retired` 子结构

```yaml
promoted:
  rule_id: R-runtime-0042      # 必须存在且 entry_ids 含本条
  at: 2026-10-21T02:00:00Z     # UTC；晋升命令执行时间
  by: alice                    # 执行人 handle
  review_basis: second-party   # second-party | agent | self；见下
  reviewed_by: bob             # 仅 second-party：人类 handle；≠ created_by、≠ by、≠ owner handle
  verified_by: null            # 仅 agent：写清核对了哪些 sha/run/PR；其它 basis 为 null
  pr: acme/app#1201            # schema 可空（读旧数据）；2026-12-11 起 CLI promote 必填；空且 >7 天 → warning promoted.no_pr

retired:
  reason: sunset               # sunset|merged|superseded|rejected|duplicate
  at: 2027-04-20T02:00:00Z
  by: alice
  reviewed_by: bob             # rejected/duplicate 必填；其他可空；≠ by/created_by/owner handle
  replaced_by: R-runtime-0050  # merged/superseded 必填；其他可空
  pr: acme/app#1400            # 可空
  note: 180 天无命中；已被 R-runtime-0050 合并。   # rejected/duplicate 必填，≥20 字
```

三种 `review_basis`：

- `second-party`：第二个**人**复核。只能由 `promote --online` 产生：GitHub 证明 `reviewed_by` ≠ PR 作者，
  且 reviewer 有 write/admin/maintain 权限或已 approve。离线不能声明 second-party。
- `agent`：复核者是 agent（handle 形如 `name[bot]`，或在 `docs/ledger/agents.yaml` 某行的
  `github_handles` 里登记）。
  必须写 `verified_by`（读了哪些 sha/run/PR）；不得写 `reviewed_by`。
- `self`：作者/执行人自己的记录，不声称独立复核。不得写 `reviewed_by`；active 规则会被 lint 报
  `promotion.self_recorded` warning。

`reviewed_by` 只属于 second-party，是独立性的唯一凭据；`owners[].backup` 不再充当晋升证明，
只用于退役时 `rejected`/`duplicate` 的复核登记。

`review.mode: self-signed` 的仓库不能用 `second-party`（人类独立性无法证明），但 `agent` 与
`self` 仍可用；agent 的核对记录是证据，只是它不是第二个人的签字。

**旧账本**：缺少 `review_basis` 的记录按 `self` 读取，报 `promotion.review_basis_legacy` warning（不是
error），升级路径是写明 `review_basis: self` 或用已证明的复核重新 promote；写了不认识的取值仍是
`promotion.review_basis_invalid` error。旧记录里的 `reviewed_by` 不再被当作 second-party 证据。

---

#### 4.8 `agents.yaml`（crew mode）

登记所有可以写账本的自动化身份。顶层只接受 `agents`，没有 `schema_version`；未知键会被 lint 拒绝。

```yaml
agents:
  - key: capy-ai
    kind: agent
    owner: "2982136527"
    github_handles: ["capy-ai"]
    scopes: ["docs/ledger/**"]
    added_at: "2026-12-11T00:00:00Z"
```

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `key` | string | 是 | `^[a-z0-9][a-z0-9-]{1,63}$`；条目用 `author_agent` 引用 |
| `kind` | enum | 是 | 只能是 `agent`；人类不登记在这里 |
| `owner` | string | 是 | 负责任的 GitHub handle，形态同 `created_by` |
| `github_handles` | string[] | 是 | 算作这个 agent 的 GitHub 登录名，至少 1 条；一个登录只属于一行；允许 `name[bot]` |
| `scopes` | string[] | 是 | 仓库相对 glob，至少 1 条 |
| `added_at` | datetime | 是 | UTC 时间戳 |

规则：

- 条目有 `author_agent` 时必须在登记表里；否则 `agent.unregistered`。
- `ledger promote` 只按登记表的 `github_handles` 判定 reviewer 是不是 agent；`ratchet.yaml` 的
  `ledger.promotion.agent_handles` 已弃用（lint/doctor 非空报警告，v0.3 移除）。
- `review_basis: agent` 的 `verified_by` 不能点名写这条的 agent；否则 `agent.self_review`。
- `reviewed_by` 不能与 `author_agent` 是同一个人；否则 `agent.dual_role`。
- 登记行不合法、key 重复、登录名重复分别是 `agent.invalid` / `agent.duplicate` /
  `agent.handle_duplicate`。
- `review_basis: second-party` 仍然要求两个不同的 GitHub 登录并在线证明；两个 agent 共用一个
  登录不能产生 second-party。

`attested_at_commit` 是写入证明的指针，不是签名：`ratchet ledger verify` 用 GitHub API 重查
evidence 是否仍存在、该 commit 是否存在且为默认分支祖先、commit 作者是否等于
`author_agent ?? created_by`。`command` 证据不发起网络请求，只计入报告的 `self_reported`，
不算「已核实」。退出码与错误码见 [cli.md §5.3](cli.md) 与 §10.2。

---

## 5. Rule 与 Guard

### 5.1 `rules.yaml`

规则 ID 与条目 ID 同一套语法：`R-<shard 首段>-<4 位>`（v0.1 旧形式）或 `R-<shard 首段>-<12 位小写 hex>`，
可再加可读 slug。`ledger promote` 不给 `--rule-id` 时按 entry id 派生（把前缀 `L-` 换成 `R-`），所以
内容寻址条目天然得到唯一且合法的规则 ID；guard 槽位同理（`G-` 前缀）。

```yaml
schema_version: 1
updated_at: 2026-12-11T02:00:00Z
rules:
  - id: R-runtime-0042
    statement: 改 rowSource 的 go:embed 集时必须轮换 rowSourceKey。
    scope: ["internal/usage/**"]
    owner: role:runtime-owner
    entry_ids: [L-runtime-0042]
    status: active
    mechanizable: true
    guard_ids: [G-runtime-0007]
    guard_waiver: null
    manual_check: null
    promotion:
      at: 2026-10-21T02:00:00Z
      by: alice
      review_basis: second-party
      reviewed_by: bob
      verified_by: null
      pr: acme/app#1201
    sunset_at: 2027-04-18
    version: 2
    created_at: 2026-10-21T02:00:00Z
    updated_at: 2026-10-21T02:00:00Z
```

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `id` | string | 是 | `^R-[a-z][a-z0-9-]*-[0-9]{4}$`；唯一；永不复用 |
| `statement` | string | 是 | 1..200 字符；祈使句；与来源 entry 语义一致 |
| `scope` | glob[] | 是 | ≥1；相对路径；不允许绝对路径、不允许 `..` |
| `owner` | role | 是 | 存在于 `index.yaml` |
| `entry_ids` | id[] | 是 | ≥1；v0.1 恰好 1 条；每条存在且 `state=promoted` |
| `status` | enum | 是 | `active` \| `retired` |
| `mechanizable` | bool | 是 | 必须显式判定 |
| `guard_ids` | id[] | 条件 | `mechanizable=true` 且无 waiver 时 ≥1 个 active guard |
| `guard_waiver` | object\|null | 条件 | `{reason, expires_at, approved_by}`；`expires_at` ≤ 今天+90 天；到期后 lint 失败 |
| `manual_check` | object\|null | 条件 | `mechanizable=false` 时必填：`{reason_code, question, where}` |
| `promotion` | object | 是 | `{at, by, review_basis, reviewed_by?, verified_by?, pr}`；second-party 需人类 `reviewed_by` 且 ≠ `by`；agent 需 `verified_by`；self 在 active 时 warning |
| `sunset_at` | date | 是 | 派生：来源 entry 的 `sunset_at`（seen 用 `last_evidence_at + sunset_days`；open_since 用 `max(since,last_verified) + sunset_days`）；证据更新时重算 |
| `version` | int | 是 | 乐观锁 |

`manual_check.reason_code` 枚举：`JUDGMENT`、`PROD_DATA`、`REAL_ACCOUNT`、`VISUAL`、`FLAKY`、`SECURITY`、`TOOLING`。

**v0.1 限制**：1 entry ↔ 1 rule；`entry_ids` 多于 1 条 → `rule.multi_entry_unsupported`（exit 3）。规则合并是 v0.2。

### 5.2 `guards.yaml`

```yaml
schema_version: 1
updated_at: 2026-12-11T02:00:00Z
guards:
  - id: G-runtime-0007
    rule_ids: [R-runtime-0042]
    type: unit
    path: internal/usage/row_source_test.go
    command: go test ./internal/usage -run TestRowSourceKeyMovesOnPurpose
    status: active
    failure_contract: {rule: true, why: true, where: true, what: true, how: true}
    red_proof:
      base_sha: 7a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d
      at: 2026-10-22T03:00:00Z
      log_url: https://github.com/acme/app/actions/runs/125000001
    owner: role:runtime-owner
    timeout_seconds: 60
    slow: false
    quarantine: null
    version: 2
    created_at: 2026-10-22T03:00:00Z
    updated_at: 2026-10-22T03:00:00Z
```

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `id` | string | 是 | `^G-[a-z][a-z0-9-]*-[0-9]{4}$`；唯一 |
| `rule_ids` | id[] | 是 | ≥1 个 active rule；多对多 |
| `type` | enum | 是 | `unit` \| `static` \| `lint` \| `schema` \| `ci_job` |
| `path` | path | 是 | 仓库内存在（lint 校验）；不得是目录 |
| `command` | string | 是 | 本地可复现；不得只存在于 CI；不得含 `&&`/`;` 串联（单命令）；工作目录固定为仓库根 |
| `status` | enum | 是 | `active` \| `quarantined` \| `retired` |
| `failure_contract` | object | 是 | 五项必须为 `true`；缺一项不能 active |
| `red_proof` | object | 是 | `base_sha`（40 hex）、`at`、`log_url`；active 必须有 |
| `owner` | role | 是 | 维护者 |
| `timeout_seconds` | int | 是 | 1..300；>300 需 `slow: true` |
| `slow` | bool | 是 | 慢速 lane 标记；默认 false |
| `quarantine` | object\|null | 条件 | `{reason, at, review_at}`；`status=quarantined` 时必填 |
| `version` | int | 是 | 乐观锁 |

**派生字段（不落盘）**：`last_run_at`、`last_pass_at`、`flaky_rate_90d` 从 CI/`rule-hits.jsonl` 计算；v0.1 的 `audit` 只用 `status` 与 `red_proof` 判断覆盖。quarantine 在 v0.1 通过手工改 YAML + `ledger lint` 生效，没有单独命令。

**失败消息契约**：`command` 失败时的输出必须包含 §1.4 的四段与 `[rule:R-...]` 前缀；`failure_contract` 的五项就是它的机器代理。lint 会实际运行 `command` 吗？**不会**（v0.1 的 lint 不执行测试）；由 CI 跑 guard 时校验输出。`--run-guards` 是 v0.2。

---

## 6. Watermark

### 6.1 `state/watermarks.yaml`

```yaml
schema_version: 1
repo: acme/app
updated_at: 2026-12-11T02:00:00Z
last_tick_id: T-acme_app-20261211T0200Z
reviewed_through:
  commits:
    at: 2026-12-11T01:40:00Z
    id: 9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c
    overlap_hours: 48
    lag_minutes: 5
    untrusted: false
  prs:
    at: 2026-12-11T01:30:00Z
    id: "1234"
    overlap_hours: 48
    lag_minutes: 5
    untrusted: false
  issues:
    at: 2026-12-11T01:20:00Z
    id: "5678"
    overlap_hours: 72
    lag_minutes: 10
    untrusted: false
  releases:
    at: 2026-12-10T23:00:00Z
    id: "987654321"
    tag: v1.4.2
    overlap_hours: 72
    lag_minutes: 10
    untrusted: false
  checks:
    at: 2026-12-11T01:45:00Z
    id: "1849201"
    overlap_hours: 24
    lag_minutes: 15
    untrusted: false
history_rewritten:
  - {at: 2026-11-20T02:00:00Z, old_sha: 1a2b…, new_sha: 3c4d…, tick_id: T-acme_app-20261120T0200Z}
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `reviewed_through.<source>.at` | datetime | UTC；源的事件时间上界 |
| `...id` | string | 可比较 ID：PR/issue number、check run id、release id、commit sha；**统一存字符串** |
| `...overlap_hours` | int | 0..168；默认见配置 |
| `...lag_minutes` | int | 0..120；默认见配置 |
| `...untrusted` | bool | reconciliation 发现水位线前有未处理事件时为 true；下一次全量重扫该源 |
| `...tag` | string | 仅 releases：显示用，不参与排序 |
| `history_rewritten[]` | object[] | force-push/rebase 导致基线失效时追加；只增不删 |

**语义**：`(at, id)` 之前的全部事件，要么被分类，要么被显式排除。比较先比 `at`，相同再比 `id`（数字按数值，sha 按拓扑序）。窗口 `[at - overlap, now - lag]`；水位线只在源成功且报告合并后推进。

**回退规则**：新 `(at,id)` 小于旧值 → `watermark.regression`（exit 6），不写文件。`--since` 手动回填允许从更早开始，但结束后水位线仍取「已处理到的最大值」，不会倒退。

### 6.2 `state/seen-events.jsonl`

```jsonl
{"source":"prs","id":"1245","at":"2026-12-10T18:22:41Z","tick_id":"T-acme_app-20261211T0200Z"}
{"source":"checks","id":"1849201","at":"2026-12-11T01:45:00Z","tick_id":"T-acme_app-20261211T0200Z"}
```

- 每行一个事件；`id` 统一字符串；`source` ∈ `commits|prs|issues|releases|checks`。
- 保留 90 天；`tick run` 开始时删除更早的行（重写文件，PR 可 review）。
- 幂等：同一 `(source,id)` 已存在则跳过，不产出候选。

---

## 7. Tick 报告

### 7.1 `ticks/<tick_id>.json`

```json
{
  "schema_version": 1,
  "tick_id": "T-acme_app-20261211T0200Z",
  "repo": "acme/app",
  "status": "complete",
  "window": {"from": "2026-12-09T02:00:00Z", "to": "2026-12-11T01:55:00Z", "manual": false},
  "watermarks": {
    "commits": {"before": "9f2c1ab…", "after": "3d4e5f6…"},
    "prs": {"before": "1234", "after": "1246"}
  },
  "scanners": [{"id": "S1", "version": "0.1.0"}, {"id": "S3", "version": "0.1.0"}],
  "stats": {
    "merged_prs": 12, "classified_prs": 12, "excluded_prs": 0,
    "findings": 3, "new_candidates": 1, "updated_entries": 1,
    "promotions_proposed": 1, "skipped_candidates": 1, "api_calls": 143
  },
  "coverage": 1.0,
  "classifications": [
    {"pr": 1244, "verdict": "reviewed", "reason": null},
    {"pr": 1246, "verdict": "excluded", "reason": "docs_only"}
  ],
  "findings": [
    {
      "signal": "S1",
      "class_key": "row-source-key-rotation",
      "entry_id": "L-runtime-0042",
      "severity": "S2",
      "proposal": "add_evidence",
      "evidence": [{"type": "pr", "repo": "acme/app", "number": 1245,
                    "observed_at": "2026-12-10T18:22:41Z", "note": "revert 了 9f2c1ab"}],
      "proposed_promotion": null
    }
  ],
  "skipped": [
    {
      "signal": "S4",
      "class_key": "hotfix-v0-1-0-v0-1-1",
      "entry_id": "L-release-0003",
      "proposal": "new_candidate",
      "violations": [{"code": "session.over_budget", "message": "worst-case session is 51/48 lines"}]
    }
  ],
  "errors": [],
  "cost": {"model": null, "tokens_in": 0, "tokens_out": 0, "usd": 0.0, "api_calls": 143}
}
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `tick_id` | string | `^T-[a-z0-9_.-]+-[0-9]{8}T[0-9]{4}Z$`；由 repo（`/`→`_`）与窗口结束时间决定 |
| `status` | enum | `complete` \| `partial` \| `failed`；只描述**扫描**完整性（源是否读全、覆盖率），候选被跳过不改变它，看 `warnings` 与退出码 |
| `window.from/to` | datetime | UTC；实际扫描窗口；`to ≤ now - lag` |
| `window.manual` | bool | `--since` 触发时为 true |
| `watermarks` | object | 每源 `{before, after}`；未处理的源不出现 |
| `scanners[].version` | string | 扫描器版本；与二进制版本解耦 |
| `stats.merged_prs` | int | 窗口内 merged PR 总数；**分母** |
| `stats.classified_prs` | int | 有 `reviewed` 分类的数量 |
| `stats.excluded_prs` | int | 有 `excluded` 分类的数量 |
| `coverage` | float | `(classified + excluded) / merged`；分母 0 记 `1.0` 但 `stats.merged_prs=0` |
| `classifications[]` | array | 每个 merged PR 恰好一条；`verdict` ∈ `reviewed|excluded`；`excluded` 必须有 `reason`，枚举：`bot`、`docs_only`、`dependency`、`no_code`、`label:skip-tick`、`author:<handle>` |
| `findings[]` | array | `signal` ∈ `S1..S4`；`proposal` ∈ `new_candidate|add_evidence|verify_open|propose_promotion|none`；`proposed_promotion` 仅 `propose_promotion` 时非空：`{scope: [glob]}`；S2 的 evidence 可以早于 `window.from`（回看 `repeat_window_days`）；被跳过的候选 `entry_id` 为 `null`，见 `skipped[]` |
| `stats.skipped_candidates` | int | 因单条候选 lint/渲染失败而被跳过的数量；不等于 `findings` 的失败数 |
| `skipped[]` | array | `{signal, class_key, entry_id, proposal, violations[{code,message}]}`；必须点名每一条被跳过的候选；空数组表示没有跳过 |
| `warnings[]` | array | `{code, codes[], class_key, entry_id, message, what, how}`；每条被跳过的候选一条，`code` 是第一条违规码、`codes` 是全部去重码；非空时 CLI 的 `exit_code` 必为 4 |
| `errors[]` | array | `{source, code, message, retryable}`；不允许吞错 |
| `cost` | object | v0.1 `model=null`、token 0；`api_calls` 必填 |

**硬校验**：`classified_prs + excluded_prs == merged_prs`；`coverage == (classified+excluded)/merged`；`findings` 中 `new_candidate` 必须带完整 entry 草稿（`statement/why/kind/class_key/severity/evidence/shard/owner`），被跳过的候选除外；`skipped[]` 必须为每条被跳过的候选给出至少一个 `violations[]`；`warnings[]` 非空时 CLI `exit_code` 为 4（文件仍会写，因为成功的那部分已经进账本）。

### 7.2 `<report-dir>/<tick_id>.md`（人读；默认 `docs/ticks/`）

固定六节，顺序不变：

1. **窗口与水位线**：from/to、before/after、状态、manual。
2. **覆盖清单**：每个 merged PR 一行，`reviewed`/`excluded` + 原因（不能只写「无发现」）。
3. **发现**：按信号分组，每条带证据链接、建议动作、严重度。
4. **候选**：新建/追加/建议晋升/建议退役，分开列；被跳过的候选放在 `Skipped candidates`，写明 `class_key`、signal、本来会分配的 entry id、错误码和消息。
5. **成本与失败**：API 调用、耗时、错误、补跑。
6. **自检**：`classified + excluded = merged`；覆盖率 < `tick.coverage_target`（v0.1 默认 1.0）标红。

---

## 8. 审计事件与例外

### 8.1 `state/audit.jsonl`

```jsonl
{"id":"A-1765418400000-01","at":"2026-12-11T02:00:00Z","actor":"alice","action":"promote","target":"L-runtime-0042","before":{"state":"candidate"},"after":{"state":"promoted","rule_id":"R-runtime-0042"},"reason":"3 个独立日期；同类问题已修 3 次","pr":"acme/app#1201","tick_id":null}
```

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `id` | string | 是 | `^A-[0-9]{13}-[0-9]{2}$`；epoch ms + 序号；只追加 |
| `at` | datetime | 是 | UTC |
| `actor` | string | 是 | GitHub handle 或 `bot:<name>` |
| `action` | enum | 是 | `add`、`observe`、`verify`、`promote`、`retire`、`rejustify`、`break_glass`、`break_glass_close`、`budget_override`、`history_rewritten`、`watermark_reset` |
| `target` | string | 是 | entry/rule/break-glass/tick ID |
| `before`/`after` | object | 否 | 状态或预算变化；promote/retire 必填 |
| `reason` | string | 是 | 1..500 字符；具体理由 |
| `pr` | string\|null | 否 | `owner/repo#n` |
| `tick_id` | string\|null | 否 | 由 tick 触发时必填 |

**完整性**：每个 `promote`/`retire`/`rejustify`/`break_glass*` 都必须有对应事件；`ledger lint` 检查「状态为 promoted/retired 的 entry 是否有至少一条对应 action」——缺 → `audit.missing_event`（warning，v0.1 因为历史回填可能没有；新写入必须通过 CLI）。

### 8.2 `state/break-glass.yaml`

```yaml
schema_version: 1
updated_at: 2026-12-11T02:00:00Z
records:
  - id: BG-2026-12-11-01
    scope: tag
    target: v1.4.3
    reason: 发布窗口只剩 30 分钟；v1.4.3 的 ci 在精确 SHA 上 cancelled，重跑需 25 分钟；影响 2 个企业客户。
    requested_by: alice
    approved_by: bob
    created_at: 2026-12-11T02:00:00Z
    expires_at: 2026-12-18
    status: open
    pr: acme/app#1250
    evidence:
      - {type: check_run, repo: acme/app, run_id: "1849201", observed_at: 2026-12-11T01:50:00Z}
    close: null
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | `^BG-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}$`；唯一 |
| `scope` | enum | `merge` \| `tag` \| `budget` \| `rule` \| `tick` |
| `target` | string | sha/tag/entry/rule/tick ID；必须可解析 |
| `reason` | string | ≥20 字符；含成本标记；不能是「紧急」两个字 |
| `requested_by` / `approved_by` | string | 两个不同的人类 GitHub handle；禁止 `bot:`；自批 exit 4 |
| `created_at` | datetime | UTC |
| `expires_at` | date | > 创建日；≤ 创建日 +30 天（v0.1 硬上限） |
| `status` | enum | `open` \| `closed`；`expired` 是派生状态，不写回 |
| `pr` | string\|null | 关联 PR |
| `evidence` | array | 0..5；同 4.4 |
| `close` | object\|null | `{at, by, note}`；`status=closed` 时必填 |

**它不是权限**：ruleset 的 bypass 仍由平台配置；break-glass 只保证「谁批的、为什么、何时到期、有没有第二人」可查。`audit --strict` 对任何 `expired` 记录 exit 4。

---

## 9. 预算、派生值与渲染

### 9.1 派生值与计算规则

| 值 | 公式 |
| --- | --- |
| `entry.lines` | 渲染该 entry 的行数（statement 1 + why 1..2 + 计数行 1 + 规则/守卫行 1 + 证据行 ≤3） |
| `entry.sunset_at` | `kind=seen`: `last_evidence_at + sunset_days`；`kind=open_since`: `max(since, last_verified) + sunset_days` |
| `entry.age_days` | `today - since`（open_since）或 `today - min(dates)`（seen） |
| `shard.current_lines/bytes/entries` | 渲染后统计 |
| `session.worst_case` | `AGENTS.md + index.yaml + 最大分片 + 该分片引用的 rule 渲染（每 rule ≤6 行）+ guard 状态行（每 rule 1 行）` |
| `rule.hits_90d` | `rule-hits.jsonl` 中 90 天内 `count` 之和（v0.2 才有数据） |
| `rule.last_hit_at` | 同上，最大 `at` |
| `rule.sunset_at` | 来源 entry 的 `sunset_at`；**存储**在 `rules.yaml` 供查询，但每次证据更新时重算，lint 校验存储值 = 派生值 |

### 9.2 预算与失败

| 层级 | 上限 | 检查 | 超限 |
| --- | --- | --- | --- |
| 路由 `AGENTS.md` | <200 行；禁止 `@import` 账本 | `lint`（读标记块） | exit 4 |
| 单分片 | 150 行 / 40 条 / 8KB | `ledger lint` | exit 4 |
| 单条证据 | 5 条 | `add/observe/verify` + lint | exit 4（需 `--replace` 归档） |
| 会话最坏加载 | 24KB / 450 行 | `ledger lint` + `audit` | exit 4 |
| `rules.yaml` | 200 行 | `promote` + lint | exit 4 |
| tick 窗口 | 30 天/次 | `tick run` | exit 4（分片补跑） |
| tick API 调用 | 500/次 | `tick run` | exit 4，不静默截断 |

**预算调整**：v0.1 没有 `budget_override` 命令；改 `ratchet.yaml` 的数字会让 PR 变红（lint 读配置，改配置本身也需要 review）。任何调整必须在 PR body 写 ADR 摘要与理由；v0.2 把 `budget_override` 变成审计事件类型。

### 9.3 渲染规则（给人读和 agent 读）

- 一个分片渲染 ≤150 行；一条 entry ≤8 行。
- 行序：`S1` → `S3`，同 severity 按 `sunset_at` 升序，再按 `id`。
- 写回 YAML 时**省略空的可选字段**：`since`、`last_verified`、`cross_refs`、`promoted`、`retired`、
  `supersedes`、`legacy` 为 `null` 或空数组时不写，读取时按 `null`/`[]` 处理。每条 entry 因此少 7 行——
  中文条目每条约 0.8KB，8KB 的分片预算要靠这点才装得下 3–4 条并留出候选的位置。
- 每条必须显示：ID、severity、state、shard、owner、计数行、statement、why、rule/guard 状态。
- `seen` 与 `open_since` 的计数行**格式不同**，不允许省略 `Seen 0×`（open_since）或 `Open since` 为空（seen）。
- 不渲染证据全文，只渲染 `type:repo#ref`；完整证据在 YAML。
- 不渲染 `created_by`、`version`（审计视图需要时用 `--json`）。

---

## 10. 校验目录（lint 错误码）

`severity=error` → exit 4；`warning` → 默认 exit 0，`--strict` 时 exit 4。

| 错误码 | 严重度 | 触发 | 修复指令（Where/What 的要点） |
| --- | --- | --- | --- |
| `schema.invalid` | error | YAML 不可解析/未知字段/类型错 | 指向文件:行；列出允许字段 |
| `schema.version_unsupported` | error | `schema_version` > 1 | 升级二进制；不要手改版本号 |
| `id.invalid` | error | ID 不符合模式 | 用 `L-<shard>-<12 位小写 hex>`（内容寻址，见 §4.3.1），或沿用旧的 `L-<shard>-<4 位>` |
| `id.duplicate` | error | active/archive 内重复 | 改 ID 或合并条目 |
| `id.reused` | error | 新 ID 在 archive 出现过 | 选下一个序号 |
| `class.duplicate` | error | 两个 active 同 `class_key` | 合并到一条；`observe`/`verify` 追加 |
| `evidence.empty` | error | `evidence[]` 为空 | 加 commit/PR/issue/release/check 引用 |
| `evidence.sha_short` | error | sha ≠ 40 hex | 补全 40 位 |
| `evidence.ref_missing` | error | 类型专属字段缺失 | 按类型补 `sha/number/tag/run_id` |
| `evidence.date_without_evidence` | error | `dates[]` 某日无对应证据 | 补证据或删日期 |
| `evidence.too_many` | error | >`evidence_max` | `--replace` 归档旧证据或合并条目 |
| `evidence.future` | error | `observed_at` > 今天（UTC） | 用事件发生时间 |
| `evidence.stale` | warning | `--online` 下引用不可解析（force-push/删除） | 替换证据或退役；不删除条目 |
| `kind.seen_without_dates` | error | seen 无 dates | 加独立日期；持续未修改用 open_since |
| `kind.seen_with_open_fields` | error | seen 带 since/last_verified | 删除这两个字段 |
| `kind.dates_on_open_since` | error | open_since 带 dates | 删除 dates；持续不是复发 |
| `kind.open_since_without_since` | error | 缺 since | 写首次观察日 |
| `kind.open_since_without_verification` | error | 缺 last_verified | 写最近一次确认缺陷仍存在的 UTC 日期 |
| `kind.verified_before_since` | error | last_verified < since | 修正日期 |
| `kind.dates_unsorted` | error | dates 重复/未升序 | 去重排序 |
| `why.no_cost_marker` | error | why 无数字/链接/代价词 | 写具体代价（用户/发布/数据） |
| `statement.too_long` | error | >200 字符 | 拆成两条或删修饰 |
| `shard.unknown` | error | entry.shard 不在 index | 加到 index 或改分片 |
| `shard.mismatch` | error | entry.shard ≠ 文件分片 | 移到正确文件 |
| `shard.over_budget` | error | 行/条/字节超限 | 合并/退役；不要加文件绕过 |
| `shard.retired_entry` | error | 分片里有 retired | 移到 archive |
| `owner.unknown` | error | owner 不在 index | 加到 owners |
| `owner.not_role` | error | owner 不是 `role:` | 用角色 ID，不用人名 |
| `promotion.incomplete` | error | promoted 缺字段，或 basis 与字段不匹配 | 补 rule_id/at/by/review_basis；second-party 补 reviewed_by，agent 补 verified_by |
| `promotion.review_basis_legacy` | warning | 旧记录缺 review_basis | 按 self 读取；写 review_basis: self 或重新 promote |
| `promotion.review_basis_invalid` | error | review_basis 不是三值之一 | 写 second-party、agent 或 self |
| `promotion.self_review` | error | 声称 second-party 的 reviewed_by 缺失/== by/created_by/owner；agent/self 带 reviewed_by | 换独立人类复核，或改成真实 basis |
| `promotion.self_recorded` | warning | active 规则的 review_basis=self | 补真实复核，或接受 warning 并在 PR 说明 |
| `promotion.not_eligible` | error | 日数 <3 且非 S1 | 加独立事件，或改 open_since |
| `promotion.no_scope` | error | rule.scope 为空 | 加路径 glob |
| `promotion.rules_over_budget` | error | rules.yaml >200 行 | 合并/退役规则 |
| `promoted.no_pr` | warning | promoted >7 天无 pr | 补 PR 链接 |
| `rule.no_guard` | error | mechanizable=true 且无 guard/waiver | 加 guard 或带到期 waiver |
| `rule.waiver_expired` | error | guard_waiver.expires_at < 今天 | 机械化或退役规则 |
| `rule.orphan_guard` | error | guard 指向 retired/不存在 rule | 恢复规则或退役 guard |
| `rule.duplicate_scope` | warning | 两条 active rule 的 scope 完全相同 | 合并规则 |
| `rule.multi_entry_unsupported` | error | entry_ids >1（v0.1） | 拆规则或等 v0.2 |
| `guard.path_missing` | error | guard.path 不存在 | 修路径或退役 guard |
| `guard.command_missing` | error | command 为空/含串联符 | 给单条可复现命令 |
| `guard.contract_incomplete` | error | failure_contract 五项非全 true | 补失败消息契约 |
| `guard.red_proof_missing` | error | active 无 red_proof | 在父提交跑一次并留日志 |
| `guard.duplicate` | error | 同 path+command 重复 | 合并 guard |
| `guard.quarantine_stale` | warning | quarantine >30 天 | 修或退役 |
| `sunset.due` | warning | `sunset_at` ≤ 今天+30 天 | 季度裁决：退役/合并/补证据 |
| `sunset.overdue` | error | `sunset_at` +30 天 < 今天 | 立即裁决；不允许静默续期 |
| `retire.not_due` | error | `reason=sunset` 但 `sunset_at > 今天` | 用 merged/superseded/rejected，或等到期 |
| `audit.missing_event` | warning | promote/retire 无对应 audit 事件 | 用 CLI 重做，不手改状态 |
| `breakglass.expired` | error | status=open 且 expires_at < 今天 | 关闭或重新批准（新记录） |
| `breakglass.self_approval` | error | requested_by == approved_by | 找第二人 |
| `breakglass.expiry_too_long` | error | expires_at > created+30d | 缩短到一个发布周期内 |
| `watermark.invalid` | error | 缺字段/类型错 | 用 tick 重建，不手写 |
| `watermark.regression` | error | 新水位线 < 旧值 | 检查时钟/force-push；走 `--since` 重扫 |
| `watermark.untrusted` | warning | `untrusted=true` 未重扫 | 下次 tick 全量重扫该源 |
| `tick.coverage_mismatch` | error | classified+excluded ≠ merged | 修报告；每个 PR 必须分类 |
| `tick.report_missing` | error | tick PR 缺 json/md/水位线之一 | 重跑 `tick run`，不要手补 |
| `tick.rules_changed` | error | tick PR 改了 rules.yaml | tick 只产候选；拆成晋升 PR |
| `forbidden.field` | error | 出现 assignee/due_date/priority/comments/tags | 删除；账本不是工作队列 |
| `dirty.tree` | error | 目标账本文件有未提交改动 | commit/stash 后重跑 |
| `dirty.version_mismatch` | error | 写入时 version 不是期望值 | rebase 后重跑 |

---

### 10.1 v0.1 CLI 新增的错误码

`ledger lint` 与写命令在 2026-12-11 的 v0.1 实现中新增以下 code（其余沿用 §10 表）：

| 错误码 | 严重度 | 触发 | 修复指令（Where/What 的要点） |
| --- | --- | --- | --- |
| `session.over_budget` | error | 最坏会话 > `session_max_bytes` 或 `session_max_lines` | 退役/合并最大分片；不要提高预算 |
| `evidence.duplicate` | error | 同一 `(type, repo, 引用)` 出现两次 | 删除重复证据；不同事件才加证据 |
| `evidence.url_invalid` | error | `url` 不是可解析的 GitHub 链接 | 换成 canonical `https://github.com/...` |
| `evidence.url_mismatch` | error | `url` 指向的对象与 typed ref 不一致 | 让 `url`、`repo`、`sha/number/tag/run_id` 指同一对象 |
| `evidence.last_mismatch` | error | `last_evidence_at` ≠ `max(evidence[].observed_at)` | 写最新一条 evidence 的 UTC 时间 |
| `kind.verified_future` | error | `last_verified` > 今天 | 写实际复查日；未来日期不算证据 |
| `promotion.already_promoted` | error | `promote` 作用在已 promoted 的 entry | 先退役旧 rule，再用新 entry 晋升 |
| `rule.no_manual_check` | error | `mechanizable=false` 但缺 `manual_check` | 补 reason_code/question/where |
| `rule.sunset_stale` | error | `rule.sunset_at` ≠ entry 派生值 | 按 entry 的 `last_evidence_at + sunset_days` 重算 |
| `rule.unknown_entry` | error | rule 的 entry 不存在/未 promoted | 通过 `ledger promote` 建 rule，或修正 `entry_ids` |
| `retire.incomplete` | error | 墓碑缺 reason/at/by，或 `reason=sunset` 未到期 | 用 `ledger retire` 重写墓碑；不要手改状态 |
| `retire.replaced_by` | error | merged/superseded 缺 `replaced_by` | 指向仍存在的 rule |
| `retire.note` | error | rejected/duplicate 缺 ≥20 字 note | 写反证或重复对象 |
| `retire.already_retired` | error | 第二次退役同一 ID | 读已有墓碑；不要覆盖 |
| `retire.review_required` | error | rejected/duplicate 缺 `reviewed_by` | 补已登记的第二人 handle |
| `retire.review_self` | error | `reviewed_by` = by/created_by/owner handle | 找独立复核人 |
| `retire.reviewer_unverified` | error | `reviewed_by` 不在 `owners[].backup` | 先在 index.yaml 登记 backup |
| `promotion.pr_required` | error | `promote` 缺 `--pr` | 指向真实评审 PR |
| `promotion.pr_repo` | error | `--pr` 不是账本仓库 | 用本仓库的 `owner/repo#n` |
| `promotion.second_party_unproven` | error | 离线或 `review.mode: self-signed` 下声明 second-party（人类 reviewer 且 ≠ by/created_by） | 加 `--online`/改用 `approval`，或省略 `--reviewed-by` 记 self |
| `promotion.self_review` | error | 在线 PR 作者 = reviewer，或 reviewer = 执行人/作者 | 换独立 reviewer；作者自审只能记 self |
| `promotion.reviewer_invalid` | error | `--reviewed-by` 不是 GitHub handle | 用登录名；bot 写成 `name[bot]` |
| `promotion.online_reviewer_required` | error | `--online` 缺 `--reviewed-by` | 补 reviewer，或去掉 `--online` 记 self |
| `promotion.reviewer_unprivileged` | error | reviewer 只有 read/triage 且未 approve | 让有 write 权限的人 approve |
| `promotion.online_auth` | error | `--online` 缺 token 或 401/403 | 配 `RATCHET_GITHUB_TOKEN`，或离线走 backup |
| `promotion.online_error` | error | 网络/限流/响应不合法 | 重试；不要用假 handle 绕过 |
| `promotion.pr_missing` | error | `--pr` 指向的 PR 不存在 | 用存在的评审 PR |
| `index.repo_mismatch` | error | `index.yaml repo` ≠ `ratchet.yaml repo` | 修 repo 或重新 init |
| `cross_ref.invalid` | error | cross_ref 指向不存在/已退役的 entry | 指向 active entry，或删除 |
| `supersede.invalid` | error | supersedes 指向未退役 entry | 只引用 archive 中的 ID |
| `ledger.missing` | error | 账本目录/必需文件缺失 | 跑 `ratchet init`，或修 `--path` |
| `ledger.config` | error | 缺 `ratchet.yaml` | 跑 `ratchet init` 或传 `--config` |
| `ledger.online_unavailable` | error | `lint --online` 在 v0.1 未接 GitHub | 去掉 `--online`；精确 SHA 证据用 `gate verify` |

**`retired.at` 的日期来源**：`ledger retire --date YYYY-MM-DD`（默认今天，UTC）；写入
`YYYY-MM-DDT00:00:00Z`。`reason=sunset` 要求该日期 ≥ 派生 `sunset_at`。

### 10.2 v0.2 crew 错误码

`ledger lint` 与 `ledger verify` 在 crew mode 下新增以下 code：

| 错误码 | 来源 | 触发 | 修复指令（What 的要点） |
| --- | --- | --- | --- |
| `agent.invalid` | lint | `agents.yaml` 的 key/owner/scopes/added_at 不合法 | 按 §4.8 修正该行；key 用小写字母数字与连字符 |
| `agent.unregistered` | lint / add | 条目的 `author_agent` 不在登记表 | 在同一 PR 登记该 agent，或改正 `author_agent` |
| `agent.duplicate` | lint | 登记表里同一 key 出现两次 | 合并成一行，scope 取并集 |
| `agent.handle_duplicate` | lint | 同一个 GitHub 登录出现在两行，或同一行写了两次 | 每个登录只留在一行；重复的删掉 |
| `config.agent_handles_deprecated` | lint | `ledger.promotion.agent_handles` 非空（warning） | 迁到 `agents.yaml` 的 `github_handles`，删掉该键；v0.3 移除 |
| `agent.self_review` | lint | `review_basis: agent` 且 `verified_by` 点名作者 agent | 改成 `review_basis: self`，或换一个真正复核的 agent/人类 |
| `agent.dual_role` | lint | `reviewed_by` 与 `author_agent` 相同 | 换一个 GitHub handle；second-party 仍是人类且需在线证明 |
| `attestation.invalid` | lint | `attested_at_commit` 不是 40 位小写 hex | 写包含这次写入的完整 commit SHA |
| `verify.evidence_missing` | verify | 引用的 run/PR/issue/release/commit 已不存在 | 恢复对象，或补新证据并用新条目取代 |
| `verify.evidence_incomplete` | verify | evidence 缺少该类型的 ref | 补 `sha`/`number`/`tag`/`run_id` |
| `verify.attestation_missing` | verify | 未写 `attested_at_commit`（warning），或该 commit 不存在（error） | 指向包含这次写入的 commit |
| `verify.attestation_invalid` | verify | 指针不是 40 位小写 hex | 写完整 SHA |
| `verify.attestation_not_ancestor` | verify | commit 不在默认分支历史上 | 指向默认分支上的 commit |
| `verify.author_mismatch` | verify | commit 作者 ≠ `author_agent ?? created_by` | 换正确的 commit，或修正作者字段 |
| `verify.author_unknown` | verify | commit 没有 author login/name | 保证 attestation commit 有作者 |
| `verify.api_error` | verify | GitHub 401/403/5xx 或网络错误 | 检查 token 与限流；verify 不把读不到当通过 |

`ledger verify` 的 `--strict` 让 `verify.attestation_missing` 也以 exit 4 失败；默认运行只报警告，
便于逐条补指针。

---

## 11. 状态机

### 11.1 Entry

```mermaid
stateDiagram-v2
  [*] --> candidate: add（证据 ≥1）
  candidate --> promoted: promote（3 日期 或 S1 + review_basis + 预算）
  candidate --> retired: retire(reason=rejected|duplicate)
  promoted --> promoted: rejustify（新证据，sunset 顺延）
  promoted --> retired: retire(reason=sunset|merged|superseded)
  retired --> [*]
```

| 转换 | 触发 | 前置 | 副作用 | 审计动作 |
| --- | --- | --- | --- | --- |
| `→ candidate` | `ledger add` | 证据 ≥1；class_key 唯一；shard 存在 | 写分片；`version=1` | `add` |
| `candidate → promoted` | `ledger promote` | 3 日期或 S1；review_basis 记录真实复核来源；scope；mechanizable 判定；预算 | 写 `promoted`；建 rule | `promote` |
| `promoted → promoted` | `ledger observe/verify` 或 tick | 新证据；`last_evidence_at` 更新 | 重算 `sunset_at` | `observe`/`verify`/`rejustify` |
| `candidate/promoted → retired` | `ledger retire` | 理由合法；merged/superseded 有 replaced_by | 移入 archive；rule/guard 退役 | `retire` |

**不允许**：`retired → candidate`（要重新开一条新 ID）；`candidate → promoted` 跳过复核记录；`promoted → candidate`（降级只能退役后新建）。

### 11.2 Rule 与 Guard

```mermaid
stateDiagram-v2
  [*] --> active: promote
  active --> retired: rule retire
  active --> quarantined: flaky >20% / 误报
  quarantined --> active: 修复 + 红证明重跑
  quarantined --> retired: 30 天未修
  retired --> [*]
```

- Rule 只有 `active|retired`；退役时 `guard_ids` 全部同步 `retired`。
- Guard `active` 必须有 `red_proof` 与完整 `failure_contract`；`quarantined` 不计入覆盖；`retired` 保留记录。
- 规则合并（v0.2）：旧 rule `retired` + `replaced_by`，guard 改挂新 rule。

### 11.3 Break-glass

```mermaid
stateDiagram-v2
  [*] --> open: open（第二人 + 到期）
  open --> closed: close
  open --> expired: 到期未关（派生）
  expired --> closed: close（记录 late）
```

`expired` 不写回文件；`audit`/`lint` 按 `expires_at < today && status=open` 派生。`--strict` 下 exit 4。

---

## 12. 并发、版本与迁移

- **单写者**：同一仓库同一时间只允许一个 tick 写账本。CI concurrency group `ratchet-tick-<repo>`，`cancel-in-progress: false`；本地写入前重读目标文件并比对 `version`/mtime，变了就 exit 6（`dirty.version_mismatch`），不覆盖别人的改动。
- **PR 即事务**：人、tick、晋升/退役都走 PR；分片 `version` 是乐观锁，写入时版本不符 exit 6，rebase 后重跑。
- **合并冲突**：分片按 entry 块组织，冲突时保留双方条目并跑 lint；`audit.jsonl`/`seen-events.jsonl` 追加行冲突时两行都保留（只追加语义）。
- **禁止改历史**：entry 不删除；错误用 `supersedes` + 新条目修正；退役保留墓碑。
- **schema 版本**：每个文件有 `schema_version`；v0.1 只支持 `1`，遇到更高版本 exit 3 并要求升级二进制。
- **回填（v0.2）**：从 `LESSONS.md` 的 `Seen N× (dates)`、`Open since`、`Moved` 映射；`legacy` 记录文件/sha/行号；日期数 < 声称的 N 时标 `needs_review`，不伪造。v0.1 不提供导入命令。

---

## 13. 完整示例：一个分片

```yaml
schema_version: 1
shard: runtime/queue
updated_at: 2026-12-11T02:00:00Z
entries:
  - id: L-runtime-0042
    statement: 改 rowSource 的 go:embed 集必须轮换 rowSourceKey。
    why: 否则每个用户升级时重读每个调用分片；同类问题已发生 3 次（acme/app#1045、#1120、#1188）。
    kind: seen
    class_key: row-source-key-rotation
    severity: S2
    evidence:
      - {type: commit, repo: acme/app, sha: 9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c, observed_at: 2026-10-05T12:00:00Z}
      - {type: issue, repo: acme/app, number: 1794, observed_at: 2026-10-12T08:30:00Z}
      - {type: pr, repo: acme/app, number: 1188, observed_at: 2026-10-20T03:10:00Z}
    dates: [2026-10-05, 2026-10-12, 2026-10-20]
    since: null
    last_verified: null
    last_evidence_at: 2026-10-20T03:10:00Z
    state: promoted
    owner: role:runtime-owner
    shard: runtime/queue
    cross_refs: []
    created_by: alice
    promoted:
      rule_id: R-runtime-0042
      at: 2026-10-21T02:00:00Z
      by: alice
      review_basis: second-party
      reviewed_by: bob
      verified_by: null
      pr: acme/app#1201
    retired: null
    supersedes: []
    legacy: null
    version: 3
    created_at: 2026-10-05T12:05:00Z
    updated_at: 2026-10-21T02:00:00Z

  - id: L-runtime-0043
    statement: 升级路径不能在启动时重读所有调用分片，必须按需加载。
    why: 冷启动从 400ms 涨到 3.2s（acme/app#1801），两个企业客户回滚。
    kind: open_since
    class_key: startup-full-shard-read
    severity: S2
    evidence:
      - {type: issue, repo: acme/app, number: 1801, observed_at: 2026-11-02T09:00:00Z}
      - {type: check_run, repo: acme/app, run_id: "1855120", observed_at: 2026-12-01T04:00:00Z}
    dates: []
    since: 2026-11-02
    last_verified: 2026-12-01
    last_evidence_at: 2026-12-01T04:00:00Z
    state: candidate
    owner: role:runtime-owner
    shard: runtime/queue
    cross_refs: []
    created_by: bob
    promoted: null
    retired: null
    supersedes: []
    legacy: null
    version: 2
    created_at: 2026-11-02T09:10:00Z
    updated_at: 2026-12-01T04:05:00Z
```

渲染（≤16 行）：

```
L-runtime-0042  [S2] promoted  runtime/queue  owner=role:runtime-owner
  Seen 3× (2026-10-05, 2026-10-12, 2026-10-20) · last evidence 2026-10-20 · sunset 2027-04-18
  ｜改 rowSource 的 go:embed 集必须轮换 rowSourceKey。
  ｜Why: 否则每个用户升级时重读每个调用分片；同类问题已发生 3 次（acme/app#1045、#1120、#1188）。
  ｜Rule R-runtime-0042 · guard G-runtime-0007 (active) · version 3

L-runtime-0043  [S2] candidate  runtime/queue  owner=role:runtime-owner
  Open since 2026-11-02 (39d) · last verified 2026-12-01 · Seen 0× · sunset 2027-05-30
  ｜升级路径不能在启动时重读所有调用分片，必须按需加载。
  ｜Why: 冷启动从 400ms 涨到 3.2s（acme/app#1801），两个企业客户回滚。
  ｜Rule — · guards — · version 2
```

注意第二条：39 天、2 条证据，但 `dates=[]`、`Seen 0×`——它**不满足** 3 个独立日期的晋升条件，这是设计而不是遗漏。

---

## 14. 与 research spec（process-as-product §3）的差异

| # | 差异 | 原因 |
| --- | --- | --- |
| D1 | 账本根用 `docs/ledger/`，不是 `docs/lessons/` | 产品概念是 ledger；bootstrap 的 `docs/lessons/` 需 Captain 裁决（见 PRD §10） |
| D2 | entry 不存 `budget`，改由配置派生 | spec §3.11 本身要求「派生而非存储」；避免 `lines` 手写漂移 |
| D3 | `promoted` 不存 `commit`，只存 `pr`（可空） | CLI 在提交前无法知道 commit sha；git 历史 + audit 事件可定位 |
| D4 | v0.1 严格 1 entry ↔ 1 rule | 合并规则需要更多复核语义；v0.2 再做 |
| D5 | 新增 `created_by` | 复核独立性（reviewed_by ≠ 作者）需要机器可查 |
| D6 | 新增 `state/audit.jsonl`、`state/rule-hits.jsonl`、`state/break-glass.yaml` | spec 只定义了实体，没有落盘位置；v0.1 需要可 review 的追加日志 |
| D7 | v0.1 不做 `ledger import`/Markdown 回填 | 解析歧义大；先让 10 条手工条目跑通闭环 |
| D8 | v0.1 无 S5、无模型分类 | 噪声与成本最高；先证明 S1–S4 的误报 <20% |
| D9 | `index.yaml` 容量全局，不做每分片覆盖 | 减少配置面；分片大小差异用拆分解决 |
| D10 | `rule_hits` 指标在 v0.1 audit 中为 `n/a` | guard 失败日志没有回写仓库；v0.2 接 CI 日志 |

这些差异不改设计原则（精确 SHA、只产候选、预算硬失败、Seen/Open 分离、例外到期），只缩小 v0.1 的实现面。
