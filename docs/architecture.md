# Architecture

> 状态：v0.1。`init`（含 `--github` 生成 workflow）、`doctor`、`gate verify`（含 GitHub 证据适配器）、`ledger lint/add/promote/retire/list`、`tick run`、`audit` 已实现；
> `ledger observe/verify` 按 [docs/prd-v0.1.md](prd-v0.1.md) 与 [docs/cli.md](cli.md) 在后续线程实现。
> 本文讲**三个平面、模块边界、依赖方向、失败语义**；字段与命令契约以 PRD 为准。

## 1. 三个平面

```mermaid
flowchart TB
  subgraph M["记忆平面 · git"]
    L["docs/ledger/<br/>entry / evidence / rule / guard"]
    W["state/watermarks.yaml<br/>按源水位线"]
    S["docs/code-standards.md<br/>已晋升规则的人读版本"]
  end
  subgraph C["时钟平面 · GitHub Actions"]
    R["required checks<br/>ci / reviewed-head / readme-pair"]
    G["release-gate<br/>精确 SHA 才建 tag"]
    T["tick schedule<br/>确定性扫描 S1-S4"]
  end
  subgraph J["判断平面 · 人/agent"]
    H["读 diff、补证据、写候选<br/>不改规则、不合并"]
  end
  L <-->|"证据可查"| G
  W --> T
  T --> H
  H -->|"只开 PR"| L
  S -->|"机械检查"| R
```

| 平面 | 真相源 | 停摆时发生什么 |
| --- | --- | --- |
| 记忆 | `ratchet.yaml` + `docs/ledger/` 的 YAML | 规则不再增长，但已有证据仍可 review、可迁移 |
| 时钟 | GitHub Actions 的 checks / schedule | 发布被挡（fail closed）；合并仍按最后一次检查的证据 |
| 判断 | 人/agent（可替换） | 候选停止产生，门禁与账本不失效；不会静默改规则 |

三个平面分开，是为了任一方停摆都不会**静默**失效。v0.1 的 tick 不调用模型：
S1 revert、S2 同一 issue 多次修复、S3 red-on-main、S4 发布后窗口内 fix release，全部是确定性扫描；
S5「review 漏掉的验证」在 v0.1 **不做**，也不预留扫描器。

## 2. 模块边界

```mermaid
flowchart LR
  CLI["src/cli<br/>参数、help、命令编排"] --> CFG["src/config<br/>ratchet.yaml / YAML 解析 / git 适配"]
  CLI --> GATE["src/gate<br/>纯判定"]
  CLI --> LEDGER["src/ledger<br/>schema / lint / list / 序列化"]
  CLI --> TICK["src/tick<br/>窗口与信号"]
  CLI --> CODE["src/code<br/>会话 / 工具 / 权限 / 门禁拦截"]
  CODE --> CFG
  TICK -->|"只依赖类型与解析"| LEDGER
```

规则：

- **`src/cli` 是唯一边缘层。** 它做 I/O、读配置、调 git、渲染错误、决定退出码。
- **域模块保持纯输入输出。** `gate.verifyExactSha(input, deps)`、`tick.planWindow(...)`、
  `ledger.isWatermarkRegression(...)` 都能在测试里直接调用。
- **只允许的边**：`cli → {config, gate, ledger, tick, code, crew}`、`tick → ledger`、`code → config`、`crew → {config, ledger}`。
  没有环；除 `cli` 外任何模块不得导入 `cli`。`scripts/lint-repo.ts` 机械检查无环与 cli 边界；
  `code` 需要 gate/ledger 时由 `cli` 注入函数（`gate` 运行器、`note` 写入器），所以不新增
  `code → gate/ledger` 的边。
- **新增边先改本文。** 依赖方向是架构决定，不是 import 的副作用（R15）。

## 3. 配置：`ratchet.yaml`

- 仓库根一个文件；schema 见 [data-model §3](data-model.md#3-配置ratchetyaml)。
- 未知键直接拒绝（exit 3），防止拼写错误静默生效。
- `tick.signals` 只接受 `S1..S4`；出现 `S5` 是配置错误。
- `ledger.dir` 默认 `docs/ledger`；账本根不再使用 `docs/lessons`。
- `gate.required_workflows` 是 workflow 的 `name`，不是文件名。
- `review.mode` 决定 reviewed-head 的可证明性：`approval`（init 默认）要求非作者 APPROVED
  review + 当前 head 签名；`self-signed` 只校验 body 签名并打 warning；`agent-pair` 要求
  head 匹配、`Reviewed-by` 是与作者不同的线程号，并打“不是第二个人”的 warning；旧配置缺省
  `self-signed`（ADR-0004、ADR-0007）。

## 4. Gate 的判定与接缝

`src/gate/verify.ts` 只回答：**这个完整 SHA 能不能被证明是 release-green？** 判定顺序固定：

1. `sha` 必须是 40 位十六进制；否则 `gate.bad_sha`，exit 2。
2. 解析 required workflow 名：`GET /repos/{repo}/actions/workflows`；找不到或同名多个是
   `gate.workflow_unknown`（exit 3），不猜。
3. 若要求祖先：`GET /repos/{repo}/compare/{sha}...{default_branch}`；`ahead` / `identical` 是
   祖先，`behind` / `diverged` 是 `gate.not_ancestor`（exit 4），API 失败或未知 status 是
   unknown（exit 5）。
4. 每个 required workflow 必须在该精确 SHA 上有 `status=completed`、`conclusion=success` 的
   **push** run（PR/merge_group 必须显式指定 event）；PR run、后续 commit 的绿、cancelled、
   skipped、neutral 都不算。
5. 拿不到证据 → exit 5；证明了没有绿（包括该 SHA 完全没有 run）→ exit 4；证明有绿 → exit 0。

**接缝：** `GateDeps.findGreenCi(sha, workflow)` 与 `GateDeps.isAncestorOf` 仍是纯依赖。
网络实现放在 `src/gate/github.ts`（`GateEvidence`），编排放在 `src/gate/run.ts`，
`verifyExactSha` 不导入任何网络模块。网络适配器用 Bun 内置 `fetch` + `AbortSignal`
（10s connect / 30s total）；`HttpTransport` 可注入 fake，单元测试不触网。

退出码是契约：`0 OK`、`1 INTERNAL`、`2 USAGE`、`3 DATA`、`4 POLICY`、`5 EXTERNAL`、`6 CONFLICT`。
脚本和 CI 只依赖退出码；不要为了“让命令成功”把 5 改成 0。

### 为什么要求 main 上的 push run

PR 的 head SHA 和合并后的 commit SHA 通常不同（merge commit 或 squash）。tag 必须指向一个
**已经在 main 上、并且被 main 的 push CI 跑过**的 commit。PR 上的绿只证明审过的树；main 的
push 绿才证明将要发布的 commit。两者不能互相折算。

## 5. Ledger v0

- 真相源是 `docs/ledger/` 下的 YAML：`index.yaml` + `shards/*.yaml` + `rules.yaml` +
  `guards.yaml` + `state/watermarks.yaml`。字段与约束见 [data-model](data-model.md)。
- 条目状态只有 `candidate` / `promoted` / `retired`；`seen` 与 `open_since` 互斥。
- 水位线按源记录 `(at, id)`；回退是 `watermark.regression`（exit 6），不写文件。
- 预算：分片 <=150 行、<=40 条、<=8KB；一次会话 <=24KB。超限 exit 4，不提高预算。
- `docs/code-standards.md` 是 15 条 founding rules 的人读版本，经
  [ADR-0001](decisions/0001-bootstrap.md) 在 bootstrap 直接采纳；`rules.yaml` 暂为空，
  等条目达到晋升条件且有第二人复核后再写入。

**为什么是文件：** 现在最需要的是可 review 的 diff 和可迁移的真相源。数据库/面板只能做派生
索引（v0.1 不做）；任何只存在于数据库的字段都不允许。

## 6. Tick v0

`src/tick` 目前是纯函数骨架：

- `planWindow(watermark, now, maxAgeDays)`：没有水位线、时间不可解析、超过预算天数 → `gap`；
  否则返回窗口。
- `TICK_SIGNALS = [S1, S2, S3, S4]`，含义在 `SIGNAL_MEANINGS`。
- 没有调度器、没有 API 扫描器、没有模型、没有 S5。tick 只写候选 PR，不改规则、
  不改 workflow、不合并自己的 PR。

候选产出契约、覆盖率和幂等要求见 PRD §5.3；实现时先做 commits + prs 两个源，再做 S3/S4。

## 7. 失败语义（全仓库共用）

| 情况 | 结果 |
| --- | --- |
| 配置文件不存在 | `gate.config` / `init.*`，exit 3 |
| YAML 解析失败/未知键 | 明确 error，exit 3，不返回空对象 |
| commit/SHA 在远端不存在 | `gate.not_found`，exit 5（compare 404，不能证明） |
| main 祖先无法判断 | unknown，exit 5 |
| CI 证据拿不到 | unknown，exit 5 |
| 该 SHA 完全没有 run | `gate.not_green`，exit 4（可判定的假） |
| CI run 被取消/跳过/超时 | 不是绿；证明没有绿时 exit 4 |
| 账本没有水位线 | tick 报告 gap，不覆盖 |
| tag 已存在 | exit 6，不移动、不覆盖 |
| 规则冲突/无法判断 | 停下来开 issue；不静默选一个 |

核心一句话：**失败关闭，unknown 不是空，cancelled 不是绿。** 这三条比任何功能都重要。

## 8. 非目标

不建调度器、CI、issue tracker、数据库、通知系统；不做产品 UI；不自动晋升/退役；不自动合并；
不引入付费服务。v0.1 的运行时依赖为 0（YAML 用 Bun 内置的 `Bun.YAML`），构建只依赖 Bun 与
TypeScript 类型。

## 9. 决策记录

- [ADR-0001 — bootstrap 取舍](decisions/0001-bootstrap.md)：Bun + 零运行时依赖、`ratchet.yaml`、
  YAML 账本、fail-closed gate、README 双语对、ruleset 与 tag 创建限制的残余缺口。
