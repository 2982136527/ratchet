# Ratchet CLI 契约（v0.1）

> 状态：v0.1 冻结（2026-12-11）
> 本文是命令面的唯一依据：参数、输出、退出码、失败消息格式。落盘字段见 [data-model.md](data-model.md)，用户故事与能力边界见 [prd-v0.1.md](prd-v0.1.md)。

---

## 1. 全局约定

### 1.1 调用形状

```
ratchet [全局参数] <命令> [<子命令>] [参数]
```

| 全局参数 | 默认 | 说明 |
| --- | --- | --- |
| `--config <path>` | `./ratchet.yaml` | 配置文件；也读 `RATCHET_CONFIG` |
| `--repo <owner/name>` | 配置里的 `repo` | 覆盖目标仓库 |
| `--json` | 关 | stdout 只输出**一个** JSON 文档；人类可读信息全部禁止 |
| `--quiet` | 关 | 只输出错误；与 `--json` 互斥（同时给 exit 2） |
| `--no-color` | 自动 | 非 TTY 或 `NO_COLOR` 时自动关闭 |
| `--verbose` | 关 | 把 API 请求、文件读写打到 stderr；**不打印 token** |
| `-h, --help` | | 子命令帮助：`ratchet <命令> --help` 打印该命令自己的参数，不带命令时打印总览；`ratchet help <command>` 等价 |
| `-V, --version` | | 等价 `ratchet version` |

配置优先级：**命令行参数 > 环境变量 > `ratchet.yaml` > 内置默认值**。
环境变量：`RATCHET_CONFIG`、`RATCHET_REPO`、`RATCHET_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`、`RATCHET_NO_KEYRING`、`NO_COLOR`、`RATCHET_LOG`（`debug|info|warn|error`）。

本地前置：`git` 必须在 `PATH` 上。`gate verify` 用 git 定位仓库根（`ratchet.yaml`）；缺失时按 §4.2 的 `gate.git_missing` 处理。

### 1.2 输出契约

- **人类模式**：正常结果到 stdout；错误、警告、进度到 stderr。退出码表达结果。
- **`--json` 模式**：stdout 恰好一个 JSON 文档（末尾一个换行），失败时也是；警告只到 stderr；退出码不变。CI 只解析 stdout。
- 所有时间：UTC ISO 8601（`2026-12-11T02:00:00Z`）；所有日期：`YYYY-MM-DD`（UTC）。带偏移的输入（`+08:00`）会先转换为 UTC；日期按 UTC 计算。
- 所有 ID：ASCII，大小写敏感；不接受空白与路径分隔符。
- 输出不包含 token、完整环境变量、`.git/config` 内容。

**JSON 信封**（所有命令一致）：

```json
{
  "schema_version": 1,
  "command": "gate verify",
  "ok": false,
  "exit_code": 4,
  "summary": "not release-green: ci has no completed/success push run on 9f2c1ab",
  "data": {},
  "errors": [
    {
      "code": "gate.not_green",
      "message": "owner/repo@9f2c1ab… 的 ci 没有 push 绿跑",
      "why": "这个 SHA 没被完整测过；tag 指向它就是把未验证的树发给用户。",
      "where": "Actions → ci → 该 SHA；或重跑对应 run",
      "what": "在 main 上产生一个 completed/success 的 ci run，再重试；不要用后续提交的绿代替。",
      "how": "ratchet gate verify --sha 9f2c1ab7… --tag v0.1.1"
    }
  ],
  "next": ["ratchet gate verify --sha 9f2c1ab7… --tag v0.1.1"]
}
```

- `errors[].why/where/what/how` 与人类模式的四段失败消息**逐字一致**。
- `next` 是可复制的下一步命令；没有则为 `[]`。
- `data` 的结构按命令定义；未知字段读者必须忽略（向前兼容）。

### 1.3 退出码

| 码 | 名称 | 含义 | CI 是否重试 |
| --- | --- | --- | --- |
| `0` | OK | 命令成功；被验证的谓词为真 | — |
| `1` | INTERNAL | 未捕获异常、断言失败、bug | 否，报 issue |
| `2` | USAGE | 参数缺失/互斥/格式错误（含短 SHA） | 否 |
| `3` | DATA | 配置/账本/ID 不存在或 schema 不合法 | 否 |
| `4` | POLICY | 谓词为假：非绿、lint 违规、预算超限、覆盖率不足、策略不满足 | 否，改代码/账本 |
| `5` | EXTERNAL | GitHub API、网络、认证、限流、依赖不可用 | 是（退避后） |
| `6` | CONFLICT | 状态冲突：目标已存在、工作树不干净、漂移、水位线回退 | 否，人工处理 |
| `7` | GATED | 被 `code.gated_commands` 拦截且 `ratchet gate verify` 未通过 | 否，补齐证据后重跑 |
| `130` | SIGINT | 被 Ctrl-C 中断 | — |
| `143` | SIGTERM | 被终止 | — |

**规则**：能确定「被检查的东西不满足」时用 4；能确定「现在不能做这个操作」时用 6；无法完成检查（网络/权限）时用 5，且 **fail closed**（不得返回 0）。

### 1.4 失败消息契约（失败即修复指令）

所有 `code >= 2` 的输出必须包含四段，顺序固定，标签逐字为：

```
[ratchet:<error-code>] <一句话事实，≤120 字符>

Why it is expensive: <具体代价；带数字、链接或受影响的对象，≤500 字符>
Where to fix: <文件:行，或一个具体入口；不接受「检查配置」这类空话>
What to write: <要写入的字段/命令/提交信息；给可复制的模板>
How to verify: <一条可复制命令，成功时 exit 0>
```

守卫测试用 `[rule:R-<...>]` 前缀，四段标签相同：

```
[rule:R-runtime-0042] 改 rowSource 的 go:embed 集没有轮换 key。

Why it is expensive: 每个用户升级时重读每个调用分片；同类问题已发生 3 次（acme/app#1045、#1120、#1188）。
Where to fix: internal/usage/row_source.go:88 的 rowSourceKey。
What to write: 在升级路径把 key 设为 rowSourceKey 的新值，并在 commit body 写“升级会重读分片”。
How to verify: go test ./internal/usage -run TestRowSourceKeyMovesOnPurpose
```

**lint 校验**（`ratchet ledger lint` 与 CLI 自身的测试都跑）：

1. 第一行以 `[ratchet:` 或 `[rule:` 开头，且包含错误码/规则 ID。
2. 四个标签各出现一次，顺序固定，大小写敏感。
3. 每段非空；全文 ≤2,000 字符；`Why` 段必须含数字、链接、ID 或代价词之一（同 data-model §4.6；「很贵」不算）。
4. `Where to fix` 必须含路径（`/` 或 `.` 加扩展名）或可执行命令。
5. `How to verify` 必须以 `ratchet`、`bun`、`npm`、`pnpm`、`go`、`cargo`、`gh`、`git`、`make`、`pytest` 之一开头。
6. 禁止 `TODO`、`FIXME`、`fix this`、`something went wrong`、`请检查配置`。

CLI 生成的失败消息由结构化字段渲染，必须 100% 通过上述 lint。

### 1.5 证据参数语法（`ledger add/observe`）

`--from <file|->` 是规范形式，按命令有两种文档：

- `ledger add --from`：完整 YAML entry（见 data-model §4.3），`state` 必须是 `candidate` 或缺省。
- `ledger observe --from`：证据文档 `{evidence: [<evidence>, ...]}`，每条自带 `observed_at`；不接受修改 entry 其他字段。
- `ledger verify` 不再接收 evidence：它按 `docs/ledger/agents.yaml` 与 `attested_at_commit` 重查已晋升条目（§5.3）。

其余参数是「单人单证据」的糖；超过一条证据时必须用 `--from`。`--replace <ref>` 的 `ref` 用同一套规范字符串（如 `pr:acme/app#1188`）。

```
--evidence commit:<owner/repo>@<40位hex>
--evidence pr:<owner/repo>#<number>
--evidence issue:<owner/repo>#<number>
--evidence release:<owner/repo>@<tag>
--evidence check:<owner/repo>@<run_id>
--observed-at <ISO8601>          # 与 --evidence 成对；糖形式只允许一条证据
```

---

## 2. `ratchet init`

初始化仓库。幂等：第二次运行不改任何文件，exit 0。

### 2.1 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--dir <path>` | `.` | 目标仓库根 |
| `--ledger-dir <path>` | `docs/ledger` | 账本根；`ratchet.yaml` 已存在时以 config 为准，两者不一致 exit 3 |
| `--shards <a,b,c>` | `core`；`--github` 时为 `release,verification,process` | 初始分片名；`index.yaml` 已存在时按其中的登记保留 |
| `--owner-handle <handle>` | `gh` → origin owner → `--repo` owner | 写入 `index.yaml` 的 owner handle；`index.yaml` 已存在时不需要 |
| `--github` | 关 | 额外生成三个 workflow 与 PR 模板（见 2.2） |
| `--crew` | 关 | 隐含 `--github`，并写 `agents.yaml`、`.github/CODEOWNERS`、合并后预算 workflow（见 2.2） |
| `--force` | 关 | 覆盖与模板不一致的 workflow；PR 模板始终只追加缺失段；不覆盖 `ratchet.yaml`、`index.yaml`、账本数据 |
| `--preset minimal\|standard` | `minimal` | 兼容保留；只有 `--github` 生成 workflow |
| `--dry-run` | 关 | 只打印计划，不写文件 |
| `--json` | 关 | JSON 输出 |

v0.1.2 **不实现** `--with-workflows`、`--with-rulesets`、`--apply`、`--upgrade`：使用任一参数
exit 2，并提示改用 `--github`；ruleset 的 `gh api` 命令见 `docs/adopt.md`。

新 `ratchet.yaml` 的 `review.mode` 由 `init --github` 按写权限人数选择：>1 → `approval`，1 → `self-signed` 并打印原因，读不到 → `approval`（安全默认）；已有配置没有 `review` 键时按 `self-signed` 读取（升级不变红）。`agent-pair` 需要在 `ratchet.yaml` 里显式设置，`init` 不会自动选它。

`--github` 生成的四个受管文件与 `docs/adopt/` 下的模板逐字节相同（CLI 构建时内嵌这些文件）：

| 路径 | 作用 |
| --- | --- |
| `.github/workflows/ratchet-gate.yml` | tag / dispatch 时验证精确 SHA，通过后才建 tag |
| `.github/workflows/ratchet-reviewed-head.yml` | `approval` 要求非作者 APPROVED review + 当前 head 签名；`self-signed` 校验 PR body 并打 warning；`agent-pair` 校验 head + 不同线程的 `Reviewed-by`；负空间三段始终必填 |
| `.github/workflows/ratchet-tick.yml` | 每日 `ratchet tick run`（cron `17 3 * * *`） |
| `.github/pull_request_template.md` | `Reviewed-head:` 槽位与 `Ran` / `Broke manually` / `Not tried` |

`--crew` 另写三个 crew 文件（已存在时不覆盖；CODEOWNERS 只追加缺少的分片行）：

| 路径 | 作用 |
| --- | --- |
| `docs/ledger/agents.yaml` | 自动化身份登记；条目的 `author_agent` 必须在这里 |
| `.github/CODEOWNERS` | 每个分片一行 `docs/ledger/shards/<name>.yaml @<owner>`；已有其他规则保留 |
| `.github/workflows/ratchet-budget.yml` | push 到默认分支时跑 `ratchet ledger lint --budget --strict`，`RATCHET_REF` 与 adopt 模板同一个 40 位 SHA |

详见 [crew-mode.md](crew-mode.md)。

v0.5 的 `ratchet crew`（`plan`、`claim`、`verify`、`release`、`status`）见 [crew.md](crew.md)。

### 2.2 所有权模式

| 模式 | 文件 | init 行为 |
| --- | --- | --- |
| `once` | `ratchet.yaml`、`index.yaml`、账本 `README.md` | 不存在才创建；存在则 `skip`，永不改写 |
| `data` | 分片、`rules.yaml`、`guards.yaml`、`state/**` | 不存在才创建空骨架；存在则 `skip`；绝不覆盖 |
| `managed` | 三个 workflow、PR 模板；`--crew` 另加预算 workflow 与 CODEOWNERS | workflow：不存在 `create`，相同 `skip`，不同 `conflict`（exit 6），`--force` 时 `overwrite`；PR 模板：不存在 `create`，缺段 `append`，齐全 `skip`，永不覆盖；CODEOWNERS：不存在 `create`，缺分片行 `append`，齐全 `skip` |

受管文件的冲突是**整次运行不写任何文件**：要么全部按计划落盘，要么先解决冲突。

### 2.3 人类输出

写文件之前先打印计划；`--dry-run` 只打印。

```text
Ratchet init · owner/repo · github
Review mode: self-signed — only 1 account has write access; no second pair of eyes

PLAN
  create    ratchet.yaml
  create    docs/ledger/index.yaml
  create    docs/ledger/shards/release.yaml
  create    docs/ledger/shards/verification.yaml
  create    docs/ledger/shards/process.yaml
  create    docs/ledger/rules.yaml
  create    docs/ledger/guards.yaml
  create    docs/ledger/state/watermarks.yaml
  create    docs/ledger/state/seen-events.jsonl
  create    docs/ledger/state/audit.jsonl
  create    docs/ledger/state/rule-hits.jsonl
  create    docs/ledger/state/break-glass.yaml
  create    docs/ledger/README.md
  create    .github/workflows/ratchet-gate.yml
  create    .github/workflows/ratchet-reviewed-head.yml
  create    .github/workflows/ratchet-tick.yml
  create    .github/pull_request_template.md

Next 3 steps:
  1. git add .github ratchet.yaml docs/ledger && git commit -m "chore: adopt Ratchet"
  2. git push
  3. ratchet doctor
Created 17 file(s), skipped 0.
```

第二次运行：

```text
PLAN
  skip      ratchet.yaml  (exists; reused)
  ...
Everything is up to date (17 file(s) unchanged).
```

冲突与 `--force`：

```text
  conflict  .github/workflows/ratchet-gate.yml  (differs; rerun with --force)
1 generated file(s) differ from the templates; nothing was written.
```

```text
  overwrite .github/workflows/ratchet-gate.yml  (--force)
Created 0 file(s), skipped 16, overwritten 1 (.github/workflows/ratchet-gate.yml).
```

`action` 枚举：`create|skip|append|overwrite|conflict`。

### 2.4 失败与退出码

| 情况 | 码 | 错误码 |
| --- | --- | --- |
| 目录不是 git 仓库 | 3 | `init.not_git` |
| 无 origin 且无 `--repo` | 3 | `init.no_repo` |
| 无法确定 owner handle（gh、origin、`--repo` 都给不出合法 handle），且 `index.yaml` 尚不存在 | 3 | `init.owner_handle` |
| `--ledger-dir` 与 `ratchet.yaml` 的 `ledger.dir` 不一致 | 3 | `init.ledger_dir` |
| 受管文件与模板不一致且未 `--force` | 6 | `init.conflict` |

冲突消息示例：

```text
[ratchet:init.conflict] .github/workflows/ratchet-gate.yml exists and differs from the v0.1.2 template

Why it is expensive: 静默覆盖会丢掉你改过的门禁；保留旧版本又会让 required check 用旧谓词判定精确 SHA。
Where to fix: .github/workflows/ratchet-gate.yml
What to write: 先与 docs/adopt/workflows/ratchet-gate.yml diff，再决定是否 `ratchet init --github --force`；覆盖时输出会列出每个被覆盖的文件。
How to verify: ratchet init --github --dry-run
```

### 2.5 JSON

```json
{
  "schema_version": 1, "command": "init", "ok": true, "exit_code": 0,
  "summary": "Created 17 file(s), skipped 0.",
  "data": {
    "repo": "owner/repo",
    "preset": "minimal",
    "github": true,
    "ledger_dir": "docs/ledger",
    "applied": true,
    "plan": [
      {"path": "ratchet.yaml", "action": "create", "managed": "once", "note": null},
      {"path": ".github/workflows/ratchet-gate.yml", "action": "create", "managed": "managed", "note": null}
    ],
    "created": ["ratchet.yaml"],
    "skipped": [],
    "appended": [],
    "overwritten": [],
    "conflicts": [],
    "counts": {"create": 17, "skip": 0, "append": 0, "overwrite": 0, "conflict": 0},
    "review_mode": "self-signed",
    "review_reason": "only 1 account has write access; approval would block every PR, so init chose self-signed. ...",
    "config_error": null
  },
  "errors": [],
  "next": ["git add .github ratchet.yaml docs/ledger && git commit -m \"chore: adopt Ratchet\"", "git push", "ratchet doctor"]
}
```

`config_error` 非空表示 `ratchet.yaml` 存在但不可解析：init 不覆盖它，doctor 会报 `config.parse`。

---

## 3. `ratchet doctor`

只读诊断。回答「这台机器和这个仓库能不能跑 v0.1」，每个非 ok 项都给可执行的修复指令。

### 3.1 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--offline` | 关 | 只查本地文件与 git；不探测 `gh` token，不调 GitHub API |
| `--online` | 自动 | 有 token 时默认联网；显式给出可覆盖环境里的 `--offline` 习惯 |
| `--strict` | 关 | 任何 `warn` 也 exit 4 |
| `--json` | 关 | JSON 输出 |

### 3.2 检查项

| ID | 检查 | 状态与退出 |
| --- | --- | --- |
| `git.present` | `git --version` 可执行 | 缺失 `error` → 4 |
| `config.parse` | `ratchet.yaml` 可解析、键已知 | `error` → 3 |
| `code.config` | 配置的 provider key 可见且格式正确 | 缺 key → `warn`；格式错误 → `error` → 3 |
| `ledger.lint` | 复用 `ledger lint` 的离线判定 | 违规 `error` → 4；缺 `index.yaml` → 3；有 warning → `warn` |
| `workflow.gate` | `ratchet-gate.yml` 存在，且 `RATCHET_REF` 是 40 位 SHA | 缺失 → 4；未 pin → `warn` |
| `workflow.reviewed_head` | `ratchet-reviewed-head.yml` 存在 | 缺失 → 4 |
| `workflow.tick` | `ratchet-tick.yml` 存在，且 `RATCHET_REF` 是 40 位 SHA | 缺失 → 4；未 pin → `warn` |
| `template.reviewed_head` | PR 模板含 `Reviewed-head:` 与负空间三段 | 缺失 → 4 |
| `crew.agents` | `agents.yaml` 存在且可解析 | 存在即 ok；schema 由 `ledger.lint` 判 |
| `crew.promotion_handles` | `ledger.promotion.agent_handles` 为空 | 非空 → `warn`（已弃用，v0.3 移除；迁到 `github_handles`） |
| `crew.codeowners` | CODEOWNERS 的每个分片行与 `index.yaml` owner 一致 | 缺失/不一致 → 4 |
| `crew.budget_workflow` | 预算 workflow 存在、`RATCHET_REF` 固定、跑 `ledger lint --strict`（或 `--budget --strict`） | 缺失 → 4；未固定/未跑 strict → `warn` |
| `token.present` | `RATCHET_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN`；线上还会回退 `gh auth token`（`RATCHET_NO_KEYRING=1` 关闭） | 缺失 → `warn`（`--offline` 时只看环境变量） |
| `token.scopes` | `GET /repos/{repo}` 与 `/actions/runs?per_page=1` | 401/网络 → 5；403/404 → `warn`；`--offline` → `skip` |
| `token.issues` | classic token 的 `X-OAuth-Scopes` 是否含 `repo`/`public_repo`；fine-grained token 无法从响应头证明写权限 | classic 缺 scope → `warn`；fine-grained 未暴露 → `warn`；401/网络 → 5；`--offline` → `skip` |
| `review.writers` | `GET /repos/{repo}/collaborators?affiliation=all` 里 admin/maintain/push 的人数 | 只有 1 个 → `warn`（`doctor.single_writer`，说明只能 self-signed）；无 token/`--offline` → `skip` |
| `branch.required_checks` | 当前分支（无规则时回退默认分支）的 rules/protection 是否含 reviewed-head workflow 的 `name:`（默认 `ratchet-reviewed-head`），以及每个 required context 是否真的出现在分支 head 或最近 3 个 PR 的 check-runs/statuses 里 | 缺 reviewed-head → `warn`；required context 从未上报 → **4**；无 token/`--offline`/游离 HEAD → `skip` |

`branch.required_checks` 缺 reviewed-head 时是 warning 而不是 error：设 required checks 需要 admin
权限，而且不回填 gate 在 tag 时的拒绝；`--strict` 下它变成失败，适合放进采用者自己的 CI。
required context 名字不存在是 **error**：workflow 再绿，PR 也会永远停在 `Expected — Waiting for
status to be reported`。context 对 GitHub Actions 是 job 的 `name:`（或 job id），不是 workflow 的
`name:`。比对范围是分支 head 与最近 3 个 PR（含已合并）的 check-runs/statuses；都读不到时 `skip`。

### 3.3 人类输出

```text
Ratchet doctor · owner/repo · ratchet 0.1.2

  ok    git.present              git version 2.39.5
  ok    config.parse             ratchet.yaml
  warn  code.config              openai-compatible · gpt-4.1-mini · OPENAI_API_KEY not set
  ok    ledger.lint              0 entries · 3 shards · 0 errors
  ok    workflow.gate            .github/workflows/ratchet-gate.yml · pinned
  ok    workflow.reviewed_head   .github/workflows/ratchet-reviewed-head.yml
  ok    workflow.tick            .github/workflows/ratchet-tick.yml · pinned
  ok    template.reviewed_head   .github/pull_request_template.md · Reviewed-head + Ran / Broke manually / Not tried
  ok    token.present            gh auth token
  ok    token.scopes             repository + actions visible · owner/repo
  ok    token.issues             issues:write implied by classic token scope
  warn  branch.required_checks   no required status checks on main
        Why it is expensive: ...
        Where to fix: branch protection or a ruleset for main
        What to write: Settings -> Branches -> Add ruleset, or copy the `gh api .../rulesets` command from docs/adopt.md (needs admin).
        How to verify: gh api repos/owner/repo/rules/branches/main

0 errors · 2 warnings · 0 skipped
```

`warn` 的四段修复内嵌在该行之后；`error` 的完整四段写到 stderr（与其它命令一致），所以 `--json`
的 `errors[]` 只含 error。

### 3.4 退出码

`0` 全部通过（允许 warning，除非 `--strict`）；`4` 有 error，或 `--strict` 下有 warning；
`3` 配置/账本不可读；`5` 认证或网络失败；`2` 用法错误。
JSON 的 `data.checks[]` 含 `id/status(ok|warn|error|skip)/detail/error`，
`data.summary` 含 `errors/warnings/skipped`。

---

## 4. `ratchet gate verify`

判定一个精确 SHA 是否满足发布门禁。**只读**：不创建 tag、不改仓库。

### 4.1 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--sha <40hex>` | 必填 | 完整 40 位；短 SHA/分支名/`HEAD` 一律 exit 2 |
| `--workflow <name>` | 配置 `gate.required_workflows` | 可重复；每个都必须是绿 |
| `--event <push\|pull_request\|merge_group>` | `push` | 发布默认 push；PR/队列必须显式指定 |
| `--pr <number>` | 无 | **`event=pull_request` 时必填**；缺了 exit 2 |
| `--branch <name>` | 配置 `default_branch` | 仅 `event=push` 时用于匹配 `head_branch` |
| `--tag <tag>` | 无 | 给了才检查 tag 格式、tag/release 不存在 |
| `--require-ancestor` / `--no-require-ancestor` | 开 | SHA 必须是默认分支祖先（或相等） |
| `--json` | 关 | JSON 输出 |

`--event=pull_request` 时 `--branch` 忽略；`--event=merge_group` 时 `--branch` 忽略。

### 4.2 判定顺序（固定，fail closed）

1. `--sha` 格式：`^[0-9a-f]{40}$`，小写化后比较。失败 exit 2。
2. 读取配置与 token；缺配置/仓库 → 3，缺 token → 5（`gate.token_missing`）。
2a. git 前置条件：`gate verify` 用 git 定位仓库根（`ratchet.yaml`）。git 不在 `PATH` 且祖先检查开启 → exit 5（`gate.git_missing`）；消息给出 `git --version` 与 `--no-require-ancestor`，后者显式跳过祖先前置并允许命令在无 git 的环境继续。祖先检查本身仍走第 4 步的 GitHub compare API。
3. 解析 workflow 名：`GET /repos/{repo}/actions/workflows?per_page=100`，按 `name` 精确匹配；找不到或同名多个 → exit 3（`gate.workflow_unknown`）。对每个 workflow 取候选 run，找 `status=completed && conclusion=success`：
   - `event=push`：`GET .../workflows/{id}/runs?head_sha={sha}&per_page=100`，过滤 `event=push` 且 `head_branch == --branch`。
   - `event=pull_request`：先 `GET /repos/{repo}/pulls/{pr}`，要求 `head.sha == --sha`（否则 exit 6 `gate.pr_head_mismatch`）；再 `GET .../workflows/{id}/runs?event=pull_request&created=>={pr.updated_at-7d}&per_page=100`，过滤 `run.pull_requests[].number == --pr`；若 run 没有 `pull_requests[]`（旧 API 行为），才接受 `run.head_sha == --sha`。Actions 在 PR 事件下可能把 check suite 关联到 merge commit；**不允许**用 merge commit 的 SHA 代替 PR head。
   - `event=merge_group`：`GET .../workflows/{id}/runs?head_sha={sha}&per_page=100`，过滤 `event=merge_group`。
4. 祖先：`GET /repos/{repo}/compare/{sha}...{default_branch}`，`status ∈ {ahead, identical}` 才算祖先。API 失败 → 5。
5. `--tag`：格式 `^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`；`GET /git/ref/tags/{tag}` 与 `GET /releases/tags/{tag}` 必须 404；任一存在 → 6。
6. 输出 verdict；任何一步失败都不再继续后续步骤（但报告已获得的证据）。

### 4.3 人类输出（成功）

```
release-green ✓  owner/repo@9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c

  ci            success   run 123456789  push/main  2026-12-10T18:22:41Z
                https://github.com/owner/repo/actions/runs/123456789
  ancestor      ✓         sha 是 main 的祖先（behind 3）
  tag v0.1.0    ✓         不存在；格式合法
  release       ✓         v0.1.0 不存在

verdict: GREEN — 可以给 v0.1.0 打 tag
```

### 4.4 人类输出（失败）

```
release-green ✗  owner/repo@9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c

  ci            MISSING   没有该 SHA 的 push run
  ancestor      ✓         sha 是 main 的祖先（behind 3）
  tag v0.1.0    ✓         不存在；格式合法

[ratchet:gate.not_green] ci 在 9f2c1ab… 上没有 completed/success 的 push run。

Why it is expensive: 这个 SHA 没被完整测过；tag 一旦指向它，发布出去的就是未验证的树。后续提交的绿不能证明这棵树。
Where to fix: main 上该 SHA 的 ci run（Actions → ci → 9f2c1ab）；没有就重新触发，不要手工标绿。
What to write: 发布记录写 `Release-SHA: 9f2c1ab7…` 与 `Gate-Run: <绿跑 URL>`；确需例外走 `ratchet break-glass open --scope tag --target v0.1.1`。
How to verify: ratchet gate verify --sha 9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c --tag v0.1.1
```

其他错误消息必须按同一模板生成，至少覆盖：

| 错误码 | 触发 | exit |
| --- | --- | --- |
| `gate.bad_sha` | 非 40 位/非 hex | 2 |
| `gate.pr_missing` | `event=pull_request` 未给 `--pr` | 2 |
| `gate.pr_head_mismatch` | `--sha` ≠ PR 当前 head | 6 |
| `gate.not_green` | 缺 run、失败、取消、跳过、neutral、超时 | 4 |
| `gate.not_ancestor` | SHA 不在默认分支历史里 | 4 |
| `gate.bad_tag` | tag 不符合 semver 形态 | 4 |
| `gate.tag_exists` | tag 已存在 | 6 |
| `gate.release_exists` | release 已存在 | 6 |
| `gate.git_missing` | git 不在 `PATH`，且祖先检查开启 | 5 |
| `gate.api_error` | 认证/限流/网络 | 5 |
| `gate.config` | 缺 repo/token/workflow 名 | 3 |

### 4.5 JSON

```json
{
  "schema_version": 1, "command": "gate verify", "ok": true, "exit_code": 0,
  "summary": "release-green: owner/repo@9f2c1ab",
  "data": {
    "repo": "owner/repo",
    "sha": "9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c",
    "event": "push",
    "branch": "main",
    "verdict": "green",
    "reason_code": "ok",
    "workflows": [
      {"name": "ci", "green": true, "run_id": 123456789, "run_attempt": 2,
       "status": "completed", "conclusion": "success", "event": "push",
       "head_branch": "main", "head_sha": "9f2c1ab7d3e4f5061728394a5b6c7d8e9f0a1b2c",
       "completed_at": "2026-12-10T18:22:41Z",
       "url": "https://github.com/owner/repo/actions/runs/123456789"}
    ],
    "ancestor": {"checked": true, "ok": true, "status": "ahead", "ahead_by": 3, "behind_by": 0},
    "tag": {"checked": true, "name": "v0.1.0", "valid_format": true,
            "exists": false, "release_exists": false},
    "evidence_complete": true
  },
  "errors": [],
  "next": []
}
```

失败时 `ok=false`、`errors[]` 至少一条，`data` 保留已收集证据（含 `verdict: "not_green" | "not_ancestor" | "tag_exists"`）。`evidence_complete=false` 表示某一步因外部错误没跑完。

---

### 4.6 证据适配器实现细节（v0.1）

判定逻辑在 `src/gate/verify.ts`（纯函数）与 `src/gate/run.ts`（编排）；GitHub 读取在
`src/gate/github.ts`。`verifyExactSha` 不做网络调用，证据通过 `GateEvidence` 注入，单元测试
全部用 fake transport，不触网。

- **token 解析**：`RATCHET_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`；三个都没有时回退到
  `gh auth token`。`RATCHET_NO_KEYRING=1`（或 `true`/`yes`）关闭回退，CI 应当开启。回退也拿不到时
  exit 5（`gate.token_missing`），不发匿名请求。`gate verify`、`tick run`、`audit`、
  `ledger promote --online` 与 `doctor` 共用 `src/github/token.ts` 这一个解析器。token 只进 HTTPS
  请求头，不写日志、不写 `--json`、不出现在 `argv`。
- **传输**：Bun 内置 `fetch` + `AbortSignal`，10s 连接超时 / 30s 总超时，`redirect: "error"`；
  token 只进请求头。**单次尝试，不自动重试**；403/429 只报告 reset 时间，避免重试风暴。
- **分页**：workflow 与 run 列表 `per_page=100`、最多 5 页；仍无法唯一分类时 exit 5
  （`gate.evidence_ambiguous`），不把部分列表当全量。
- **缺失 vs 读不到**：该 SHA 没有 run 是可判定的假 → exit 4 `gate.not_green`；5 只表示
  “读不到/读不全/证据歧义”。`docs/gates.md` 旧表里的“无证据 exit 5”是适配器未接时的行为，
  已被本节取代。
- **tag/release**：release-green 通过后才查 `GET /git/ref/tags/{tag}` 与
  `GET /releases/tags/{tag}`；404 = 不存在，其他错误 exit 5。本地 tag 不再是权威。
- **PR 事件**：先查 PR head，`head.sha` 必须等于 `--sha`（否则 exit 6
  `gate.pr_head_mismatch`）；再按 `pull_requests[].number` 过滤 7 天窗口内的 run；只有
  `pull_requests[]` 缺失的旧 API 记录才接受 `head_sha` 兜底。

| reason code | exit | 触发 |
| --- | --- | --- |
| `gate.bad_sha` | 2 | 不是 40 位 hex |
| `gate.pr_missing` | 2 | `--event=pull_request` 缺 `--pr` |
| `gate.workflow_unknown` | 3 | workflow 名找不到，或同名多个；拒绝猜 |
| `gate.not_green` | 4 | 无 run / cancelled / failure / 错误分支 / 非 push 事件 / pending |
| `gate.not_ancestor` | 4 | compare 为 `behind` 或 `diverged` |
| `gate.bad_tag` | 4 | tag 不匹配 `gate.release_tag_pattern` |
| `gate.pr_head_mismatch` | 6 | PR head ≠ `--sha` |
| `gate.tag_exists` / `gate.release_exists` | 6 | 远端 tag/release 已存在 |
| `gate.token_missing` / `gate.token_invalid` | 5 | 无 token / token 含控制字符 |
| `gate.unauthorized` / `gate.forbidden` | 5 | 401 / 403（非限流） |
| `gate.rate_limited` | 5 | 403（限流）或 429；带 reset/retry-after，不重试 |
| `gate.not_found` | 5 | 仓库/PR/compare 404 |
| `gate.network` / `gate.api_error` | 5 | fetch 失败 / 5xx / 非法 JSON |
| `gate.evidence_ambiguous` | 5 | 分页上限、未知 compare status、无法分类的 run 记录 |

`--json` 的 `data` 在上述字段外增补 `reason_code`；失败时 `workflows[].candidates[]` 列出最多
10 条候选 run（`run_id/run_attempt/status/conclusion/event/head_branch/url`）。未知字段读者必须
忽略（向前兼容）。

## 5. `ratchet ledger`

账本子命令。所有写操作默认检查工作树：目标账本文件有未提交改动时 exit 6（`ledger.dirty_tree`），`--allow-dirty` 可覆盖（只建议本地实验）。

> **v0.1 实现状态（2026-12-11）**：`lint`、`add`、`promote`、`retire`、`list` 已实现并由 CLI 测试覆盖；
> `verify` 已在 v0.2 crew mode 接线（重查证据与 attestation，见 §5.3）；`observe` 仍是本节契约但尚未接线。在它们落地前，给已存在条目补证据的做法是：
> 直接编辑分片的 `evidence[]`、`dates[]`、`last_verified`，然后跑 `ratchet ledger lint`。
> `ledger lint --online` 未接 GitHub，按 fail-closed 返回 exit 5（`ledger.online_unavailable`）。
>
> 实现细节：`add` 自动填写 `id`/`shard`/`owner`/`created_by`/`created_at`/`updated_at`/`last_evidence_at`；
> `seen` 缺省从 `evidence[].observed_at` 派生 `dates[]`，`open_since` 的 `last_verified` 缺省等于 `since`。
> 重复提交同一事故（同 statement/why/kind/severity/class_key/evidence）返回 0 且 `deduplicated=true`，不写文件。

### 5.1 `ratchet ledger add`

新增一个候选 entry。

```
ratchet ledger add (--from <file|-> | --statement S --why W --kind seen|open_since
                    --class-key SLUG --severity S1|S2|S3
                    --evidence <spec> --observed-at <ISO8601>)
                  [--shard NAME] [--owner role:NAME] [--id ID]
                  [--date YYYY-MM-DD]... [--since YYYY-MM-DD]
                  [--by <handle>] [--author-agent <key>]
                  [--allow-dirty] [--dry-run] [--json]
```

| 参数 | 说明 |
| --- | --- |
| `--from <file\|->` | 完整 YAML entry；给了它就不能再给内容参数（exit 2） |
| `--statement` | ≤200 字祈使句；一条只讲一个动作 |
| `--why` | ≤500 字；必须含具体代价（数字/链接/ID） |
| `--kind` | `seen`（独立事件计数）或 `open_since`（持续未修） |
| `--class-key` | 同类唯一键；active 条目内唯一 |
| `--severity` | S1/S2/S3；只影响晋升阈值与排序，不是优先级 |
| `--shard` | 必须存在于 `index.yaml`；缺省 `core` |
| `--owner` | 角色 ID（`role:...`）；缺省取分片 owner |
| `--id` | 缺省按 `class_key` + 第一条证据生成内容寻址 ID（`L-<shard首段>-<12 位 hex>`，同一事件在任何机器上一致）；也接受旧的 `L-<shard首段>-<4 位>` 与带 slug 的新形式；不接受已存在/已归档 ID |
| `--rule-id` | 缺省由 entry id 派生（`L-release-861e989ce6ca` → `R-release-861e989ce6ca`）；接受旧 `R-<shard>-<4 位>`、新 `R-<shard>-<12 位 hex>` 与带 slug 的形式 |
| `--date` | 仅 `seen`；可重复；每个日期必须等于某条 evidence 的 `observed_at` 日期 |
| `--since` | 仅 `open_since`；缺省取最早 evidence 日期 |
| `--by` | 记录 `created_by`（GitHub handle）；缺省顺序：`RATCHET_USER` > `gh api user --jq .login` > `git config user.name`（必须匹配 handle 形态，否则 exit 3） |
| `--author-agent` | 记录 `author_agent`；key 必须先在 `docs/ledger/agents.yaml` 登记，否则 add 直接 exit 4（`agent.unregistered`） |

自动填写：`state=candidate`、`version=1`、`created_at`/`updated_at`、`last_evidence_at`。`budget`/`sunset_at` 是派生值，不落盘（见 data-model §9.1）。

`attested_at_commit` 没有 add 参数：它指向**包含这次写入**的提交，所以先提交，再编辑分片补 40 位 SHA 并跑 `ledger lint`；`--from` 的 YAML 也可以直接带这个字段。

**前置校验**：

- 证据 ≥1；sha 必须 40 位；日期必须能对上证据。
- `kind=seen`：`dates[]` 非空；`since` 禁止。
- `kind=open_since`：`dates[]` 禁止；`since` 必填；`last_verified` = `since`。
- 同类（`class_key`）已有 active 条目：exit 6，消息要求把新证据与日期追加到已有条目，不新建。完全相同的重复提交返回 0（`deduplicated=true`）。
- 分片行数/条数超预算：exit 4（预算硬失败）。

成功输出：

```
created L-runtime-0042  [S2] candidate  runtime/queue  owner=role:runtime-owner
  Seen 2× (2026-10-05, 2026-10-12) · last evidence 2026-10-12 · sunset 2027-04-10
  ｜改 rowSource 的 go:embed 集必须轮换 rowSourceKey。
  ｜Why: 否则每个用户升级时重读每个调用分片（acme/app#1794）。

Next: 再有一次独立事件时 `ratchet ledger observe L-runtime-0042 --evidence pr:acme/app#1188 --observed-at 2026-10-20T03:10:00Z`
      晋升：`ratchet ledger promote L-runtime-0042 --reviewed-by <第二人> --online --pr <owner/repo#n> --scope 'internal/usage/**'`
```

退出码：`0` 创建；`2` 参数；`3` 分片/owner/ID/日期不合法；`4` 预算或证据约束；`6` 同类已存在/ID 冲突/工作树脏。

### 5.2 `ratchet ledger observe`

给 `seen` 条目追加一次独立观察。**这是 Seen 计数的唯一入口**。

```
ratchet ledger observe <entry-id> (--from <file|-> | --evidence <spec> --observed-at <ISO8601>)
                      [--replace <ref>] [--by <handle>] [--dry-run] [--json]
```

- entry 必须存在且 `kind=seen`；否则 exit 3，消息要求用 `verify`。
- 日期 = `observed_at` 的 UTC 日期。日期已存在 → 不增加 Seen（`counted=false`）；若证据 ref 是新的且证据数 < `evidence_max`，仍追加证据。
- 证据数已达 `evidence_max`：必须给 `--replace <ref>`，把该 ref 归档到 `archive/<id>.yaml` 的 `evidence_archive` 后再追加；否则 exit 4。
- `version++`，更新 `last_evidence_at`、`dates[]`（排序去重）、`updated_at`；写 `AuditEvent(action=observe)`。
- 同一 `(entry, evidence ref)` 重复调用 → exit 0，`deduplicated=true`，不写文件。

成功输出：

```
updated L-runtime-0042  Seen 3× (2026-10-05, 2026-10-12, 2026-10-20) · last evidence 2026-10-20
  evidence +1 → pr:acme/app#1188
  promotion_eligible: true (3 distinct dates)
```

退出码：`0` 追加/幂等；`3` 条目不存在/kind 不符/证据不合法；`4` 证据预算；`6` 工作树脏/版本冲突。

### 5.3 `ratchet ledger verify`

对每个 **promoted** 条目重查 GitHub：证据是否仍存在，`attested_at_commit` 是否指向默认分支上的、
作者与条目一致的 commit。**不修改账本**，只读。

```
ratchet ledger verify [--path <dir>] [--strict] [--json]
```

- 只检查 `state=promoted`；candidate 与 retired 跳过。
- token：`RATCHET_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN`，否则回退 `gh auth token`
  （`RATCHET_NO_KEYRING=1` 关闭回退）。没有 token → exit 5，不猜。
- 每条 promoted 条目检查：
  1. evidence 的 run / PR / issue / release tag / commit 仍存在（`verify.evidence_missing`）；
     evidence 缺该类型的 ref 是 `verify.evidence_incomplete`。
  2. `attested_at_commit` 是 40 位小写 SHA；缺失 → warning `verify.attestation_missing`，
     格式错 → `verify.attestation_invalid`，commit 不存在 → `verify.attestation_missing`。
  3. commit 作者等于 `author_agent`（有则比它）或 `created_by`；GitHub App 的 `name[bot]`
     与登记键 `name` 视为同一人；否则 `verify.author_mismatch`。
  4. commit 是默认分支的祖先；否则 `verify.attestation_not_ancestor`。
- 401/403/5xx/网络错误是 fail closed 的 exit 5（`verify.api_error`），不把读不到当通过。
- `--strict`：`verify.attestation_missing` 警告也导致 exit 4；默认只打印 warning。

```
verify: acme/app @ main
WARN verify.attestation_missing L-release-0001: no attested_at_commit; the entry cannot be tied to a commit
1 promoted entries checked · 0 failed · 1 warnings
```

退出码：`0` 全部通过（默认允许 attestation warning）；`2` 参数；`3` 账本/配置不可读；
`4` 有 failure，或 `--strict` 下有 warning；`5` 无 token / GitHub 错误 / evidence 不完整。
错误码目录见 [data-model.md §10.2](data-model.md)。

### 5.4 `ratchet ledger list`

```
ratchet ledger list [--shard NAME] [--state candidate,promoted|all]
                    [--kind seen|open_since] [--owner role:NAME] [--class-key SLUG]
                    [--sha <40hex>] [--ref owner/repo#123]
                    [--since DATE] [--until DATE]
                    [--sort severity|age|last-evidence] [--limit N]
                    [--short] [--json]
```

`--state` 接受逗号分隔的多个值（`candidate,promoted`）或 `all`。默认 `candidate,promoted`（active），按 severity 再按 `last_evidence_at` 升序。retired 从 `archive/` 读。

人类输出（默认多行）：

```
L-runtime-0042  [S2] promoted  runtime/queue  owner=role:runtime-owner
  Seen 3× (2026-10-05, 2026-10-12, 2026-10-20) · last evidence 2026-10-20 · sunset 2027-04-18
  ｜改 rowSource 的 go:embed 集必须轮换 rowSourceKey。
  ｜Why: 否则每个用户升级时重读每个调用分片（acme/app#1794）。
  ｜Rule R-runtime-0042 · guards G-runtime-0007 (active) · version 3

L-ci-0007  [S2] promoted  ci/release  owner=role:ci-owner
  Open since 2026-09-11 (91d) · last verified 2026-12-11 · Seen 0× · sunset 2027-06-09
  ｜Windows race job 在并行套件下不稳定，不能当作通过。
  ｜Why: 三次发布背后是 cancelled 的 Windows job，用户遇到启动崩溃（acme/app#2557）。
  ｜Rule R-ci-0007 · guard waiver expires 2027-01-15 · version 5
```

`--short`：每条一行，字段以两个空格分隔：

```
L-runtime-0042  S2  promoted  seen=3  last=2026-10-20  runtime/queue
L-ci-0007       S2  promoted  open_since=2026-09-11  verified=2026-12-11  ci/release
```

`--json` 的每条 entry 同时包含两个互斥对象，便于机器判断：

```json
{"id":"L-ci-0007","kind":"open_since",
 "seen":null,
 "open":{"since":"2026-09-11","last_verified":"2026-12-11","days":91},
 "state":"promoted","rule_id":"R-ci-0007","version":5}
```

对 `seen` 条目则 `open=null`、`seen={"count":3,"dates":["..."]}`。**两者恰好一个非 null。**

退出码：`0` 有结果（空结果也是 0）；`2` 参数；`3` 分片/引用不存在；4/5/6 不适用。

### 5.5 `ratchet ledger promote`

把候选晋升为 rule。**v0.1 只支持 1 entry ↔ 1 rule**；合并多 entry 是 v0.2。

```
ratchet ledger promote <entry-id> --pr <owner/repo#n> [--reviewed-by <handle>]
  [--by <handle>] [--scope <glob>]... [--rule-id R-...]
  [--mechanizable true|false]
  --waiver-days N --waiver-reason "..."     # mechanizable=true 时必填
  [--reason-code JUDGMENT|PROD_DATA|REAL_ACCOUNT|VISUAL|FLAKY|SECURITY|TOOLING]
  [--manual-question "..."] [--manual-where "..."]
  [--online] [--dry-run] [--json]
```

`--pr` **必填**（2026-12-11 起）：晋升必须能追到一次真实评审，`--pr` 的 `owner/repo` 必须等于账本仓库。
`review_basis` 记录复核由谁完成，CLI 按输入推导：

- `second-party`：人类 `--reviewed-by` + `--online`，由 GitHub 证明 PR 作者 ≠ reviewer、
  reviewer 有 write/admin/maintain 权限或已 approve。离线的人类 reviewer 会被拒绝
  （`promotion.second_party_unproven`），因为离线无法证明独立性。
- `agent`：reviewer 是 bot（`name[bot]`），或登录名在 `docs/ledger/agents.yaml` 某行的
  `github_handles` 里登记；自动写 `verified_by`，记下 PR、作者/权限与核对的证据。
  `ledger.promotion.agent_handles` 不再参与判定（已弃用，非空时 lint/doctor 报警告，v0.3 移除）。
- `self`：省略 `--reviewed-by`，或 reviewer 等于 `--by`/`created_by`，或在线校验发现是 PR 作者。
  不写 `reviewed_by`；active 规则会被 lint 报 `promotion.self_recorded` warning。

任一校验失败都拒绝（fail closed）；网络/限流/无 token 返回 exit 5。

**必须全部满足**（缺一项 exit 4，消息给出缺的字段）：

1. entry 存在且 `state=candidate`；`promoted`/`retired` → exit 6（已晋升/已退役）。
2. 晋升条件：`kind=seen` 且 `dates[]` ≥3 个不同日期；或 `severity=S1` 且证据 ≥1。`open_since` 的年龄**不**构成条件。
3. `why` 含具体代价（数字/链接/ID/代价词，见 data-model §4.6）。
4. `--scope` 至少一个 glob（不允许空 scope）。
5. `--reviewed-by` 可选，给了就必须是 GitHub handle；人类 reviewer 必须配 `--online`，否则 exit 4（`promotion.second_party_unproven`）。
6. `mechanizable=true`：`--waiver-days 1..90` + `--waiver-reason` 必填。v0.1 的 guard 在晋升之后单独用 YAML + lint 登记（guard 的 `rule_ids` 必须指向 active rule，无法在 rule 创建前存在）；waiver 覆盖这段空窗，到期前必须机械化。
7. `mechanizable=false`：`--reason-code`、`--manual-question`、`--manual-where` 必填。
8. 写入后 `rules.yaml` 行数 ≤ 配置 `ledger.budget.rules_max_lines`，否则 exit 4。
9. `--pr` 必填且属于账本仓库（`promotion.pr_required` / `promotion.pr_repo`，exit 2）。
10. 复核来源：`--online` 时由 GitHub 证明作者 ≠ 复核人且有 write 权限或已 approve（`promotion.self_review` / `promotion.reviewer_unprivileged`，exit 4；认证/网络 `promotion.online_auth` / `promotion.online_error`，exit 5）；离线人类 reviewer 直接拒绝（`promotion.second_party_unproven`，exit 4）；`review.mode: self-signed` 下 human 永远不能记 second-party，agent 仍按 `verified_by` 记录；agent 必须写 `verified_by`。

副作用：entry `state=promoted` + `promoted{rule_id,at,by,review_basis,reviewed_by,verified_by,pr}`；`rules.yaml` 新增 rule；`AuditEvent(action=promote)` 记录 basis；`version++`。

```
promoted L-runtime-0042 → R-runtime-0042  [S2] active
  scope: internal/usage/**
  mechanizable: true · guard waiver until 2027-01-19（到期前必须登记 guard）
  review_basis: second-party · reviewed_by: bob · by: alice
  sunset: 2027-04-18

Next:
  git add docs/ledger && git commit -m "promote: L-runtime-0042 → R-runtime-0042" -m "Rule: R-runtime-0042" -m "Evidence: acme/app#1045, #1120, #1188"
```

退出码：`0` 成功；`2` 参数；`3` entry/rule 不存在；`4` 晋升条件/预算/复核校验；`5` 在线校验拿不到证据；`6` 状态冲突/工作树脏。

### 5.6 `ratchet ledger retire`

```
ratchet ledger retire <entry-id|rule-id> --reason sunset|merged|superseded|rejected|duplicate
  --by <handle> [--reviewed-by <handle>] [--replaced-by R-...] [--pr <owner/repo#n>]
  [--note "..."] [--date YYYY-MM-DD] [--dry-run] [--json]
```

`<rule-id>`（`R-...`）会退役该 rule 及其来源 entry；墓碑仍写在 `archive/<entry-id>.yaml`。
`--date` 默认今天（UTC）；`reason=sunset` 要求该日期 ≥ 派生 `sunset_at`。
`reason=rejected|duplicate` 必填 `--reviewed-by`：必须是 `index.yaml owners[].backup` 中登记过、
且不等于 `--by`、`created_by`、分片 owner handle 的第二人；墓碑与审计事件写入 `reviewed_by`。
其他 reason 不强制，但给了 `--reviewed-by` 就按同一套身份校验。

- `entry` 必须 active（candidate 或 promoted）。
- `reason=merged|superseded` 必须给 `--replaced-by`；`rejected|duplicate` 必须给 `--note`（≥20 字）；`reason=sunset` 要求 `sunset_at <= 今天`，未到期请用 `merged|superseded|rejected`。
- 副作用：entry 从分片移入 `archive/<id>.yaml` 墓碑（`state=retired` + `retired{reason,at,by,replaced_by,pr,note}`）；若已晋升，rule `status=retired`，关联 guard `status=retired`；写 `AuditEvent(action=retire)`。
- 不删除证据；墓碑可 `ledger list --state retired` 查询。

```
retired L-ci-0007  reason=sunset  by=alice
  rule R-ci-0007 → retired; guards → retired: G-ci-0002
  tombstone: docs/ledger/archive/L-ci-0007.yaml
  replaced_by: none
```

退出码：`0`；`3` 条目不存在/参数缺失；`4` 理由不充分；`6` 状态冲突/工作树脏。

### 5.7 `ratchet ledger lint`

```
ratchet ledger lint [--path <dir>] [--budget] [--strict] [--online] [--json] [--no-color]
```

- 默认离线：schema、ID、日期、状态、预算、守卫注册、禁用字段、审计事件完整性；crew mode 下还校验
  `agents.yaml`（`agent.invalid` / `agent.unregistered` / `agent.duplicate` /
  `agent.handle_duplicate` / `agent.self_review` / `agent.dual_role`）与 `attested_at_commit` 的格式；
  `ledger.promotion.agent_handles` 非空时报 `config.agent_handles_deprecated` warning。
- `--online`：额外解析证据链接（sha 是否还在、PR/issue 是否存在、tag 是否存在）；失败标 `stale_evidence`，不删除条目。
- `--strict`：`warning` 也导致 exit 4（用于季度审计，不用于每个 PR）。
- `--budget`：只报预算类违规（`shard.over_budget`、`session.over_budget`、`promotion.rules_over_budget`），
  其余离线检查跳过。这是**合并后的权威预算检查**：PR 里的 `ledger lint` 只给快速结论，`main` 上的
  `ratchet ledger lint --budget --strict`（ci 的 `budget` job，只在 push 到 main 时跑）才是最终判定，
  超预算就是红，消息点名分片、超出量和拆分方式（`shards/<name>-2.yaml` + `index.yaml`）。

人类输出（有违规）：

```
docs/ledger · 14 entries · 3 shards · 2 rules · 1 guard

  ✗ L-ci-0007  shard.over_budget
      Why it is expensive: 该分片 168 行 / 42 条，超过 150/40；每次会话加载都要为它付上下文税，超出的部分是没人会读的旧证据。
      Where to fix: docs/ledger/shards/ci-release.yaml:1
      What to write: 合并同 class_key 的条目，或把 90 天无命中的条目 `retire --reason sunset`；不要提高预算。
      How to verify: ratchet ledger lint
  ✗ L-runtime-0042  kind.dates_on_open_since
      ...
  ! L-review-0003  sunset.due
      ...

3 errors · 1 warning · exit 4
```

`--json`：

```json
{"schema_version":1,"command":"ledger lint","ok":false,"exit_code":4,
 "summary":"3 errors, 1 warning",
 "data":{"path":"docs/ledger","entries":14,"shards":3,"rules":2,"guards":1,
   "violations":[{"code":"shard.over_budget","severity":"error","entry_id":null,
     "path":"docs/ledger/shards/ci-release.yaml","line":1,
     "message":"...","why":"...","where":"...","what":"...","how":"..."}]},
 "errors":[...],"next":[]}
```

完整错误码目录见 [data-model.md §10](data-model.md)。退出码：`0` 无 error；`4` 有 error（或 `--strict` 下有 warning）；`3` 目录/schema 不可读；`5` `--online` 时 API 失败。

---

## 6. `ratchet tick run`

按水位线扫描增量，产候选 + 报告 + 水位线。**不提交、不推送、不开 PR、不改规则。**

### 6.1 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--since <ISO8601\|T-id\|sha>` | 读水位线 | 覆盖所有源的起点，用于首次回填；正常调度不要给 |
| `--until <ISO8601>` | `now - lag` | 窗口上界；不能超过 now |
| `--source <commits\|prs\|issues\|releases\|checks>` | 配置启用的全部 | 可重复 |
| `--dry-run` | 关 | 只计算并打印摘要，不写任何文件 |
| `--strict` | 关 | `partial` 或覆盖率 < 目标时 exit 4 |
| `--report-dir <path>` | `docs/ticks` | 人读报告目录；机器可读 JSON 固定在 `<ledger>/ticks/<tick_id>.json` |
| `--max-api-calls <n>` | 配置 `tick.max_api_calls`（默认 500） | 超限 fail closed（exit 4），不静默截断 |
| `--allow-dirty` | 关 | 允许账本文件已有未提交改动（默认 exit 6） |
| `--issues` | 关 | 为候选开/关 GitHub issue（需要 `issues:write`；`--dry-run` 不调用 issue API） |
| `--json` | 关 | 输出 tick 报告 JSON |

`--since` 的语义（给了 `--since` 但该源没有水位线时，`from = since - overlap`）：
- ISO 时间：所有源从该时间（减 overlap）开始；
- `T-...`：从该 tick 的 `window.to` 开始；
- 40 位 sha：commits 源从该 sha 之后（拓扑序）开始，其余源用该 sha 的提交时间。

报告的 `window.from` / `window.to` 与实际扫描区间一致，不是命令行原文：`from` 已减去该源的
`overlap_hours`（commits/prs 48h、issues/releases 72h、checks 24h），`to` 已减去 `lag_minutes`；
`tick_id` 也取 `window.to`。所以回填时 `--since` 是事件下界，报告里的起点才是真正开始拉事件的时刻。

### 6.2 执行顺序

1. 读配置、`index.yaml`、水位线、`seen-events`；检查工作树。任何启用的源没有水位线且未给 `--since` → exit 3（`tick.watermark_missing`），消息给出首次回填命令。
2. 对每个源：手动 `--since` 时 `from = since - overlap`（可重复回放同一窗口），否则 `from = watermark.at - overlap`；`to = min(until, now - lag)`；超过 `max_window_days`（30）时分片，每片一次事务。
3. 拉事件 → 按 `(at, id)` 排序 → `seen-events` 去重 → 跑 S1/S2/S3/S4 扫描器。
4. 生成 finding 与 proposal；逐条应用到内存中的账本副本（见 §6.2.1）。
5. 逐条运行离线 lint；单条失败只跳过该条，全部失败才整体回滚（exit 4）。
6. 原子写入：分片、`ticks/<id>.json`、`<report-dir>/<id>.md`、`state/watermarks.yaml`、`state/seen-events.jsonl`、`state/audit.jsonl`；`rules.yaml` **不允许变**，写入前比对哈希，变了就 exit 4（`tick.rules_changed`）。
7. `--issues`：在账本写入后同步 GitHub issue；按 `<!-- ratchet:candidate:<entry-id> -->` 去重，候选晋升/退役时评论并关闭。缺标签只跳过标签并 warning；缺 token/权限 fail closed（exit 5）。
8. 打印摘要；水位线只在对应源成功后推进；`partial` 时成功源推进、失败源保持。

### 6.2.1 候选隔离

tick 不能因为一条候选写不进去就丢掉整轮发现。应用 proposal 时逐条验证：

1. 在内存账本副本上加入这一条，跑一次离线 lint。
2. 只把**这一条引入的新 error**（与加入这批候选之前的 lint 结果比较）算作失败；账本原有的错误不算到候选头上。
3. 失败就跳过这一条：在 `--json` 的 `data.skipped` 与 `data.warnings`、Markdown 报告的 `Warnings: candidates not written`、人类输出的 `WARNINGS` 里点名（class_key、signal、本来会分配的 entry id、错误码和消息），不混进 `FINDINGS` 清单。
4. 其余候选照写；被跳过的候选不占 entry id，也不写 audit 事件。水位线照常推进，因为窗口已经处理，报告里留有记录。
5. 退出码：**只要有候选被跳过就是 `4`**——文件照写（成功的那部分已经在账本里），但「窗口发现了、账本没记下」不能算绿：`summary` 写 `complete with N warnings`，`data.warnings[]` 与 `errors[]` 点名，Markdown 报告的标题带 `exit 4`。**所有**候选都被跳过 = `4`（`tick.lint_failed`，不写任何文件）。源读不到、覆盖率不足、`--strict` 的既有规则不变。

隔离只针对候选级 lint 错误。如果账本自身在 tick 前就不合法，最终校验仍会失败，不会被静默吞掉。

### 6.3 信号（v0.1 全部确定性，不调用模型）

| 信号 | 判定 | 去重键 | 严重度 |
| --- | --- | --- | --- |
| S1 revert | 窗口内 merged PR 标题以 `Revert "` 开头，或 body 含 `This reverts commit <sha>`；或 commit 匹配 `^revert:` | `revert:<original_sha>` | 用户可见/发布回滚 = S1，否则 S2 |
| S2 同一 issue 多次修复 | 对窗口内被触碰的 issue，回看 `tick.repeat_window_days`（默认 30 天）的 closing PR 数 ≥2（`Fixes/Closes/Resolves #N` 或 timeline cross-reference）；证据可早于窗口 | `repeat:<repo>:<issue>` | 2 次 = S2；3 次/7 天 = S1 |
| S3 red-on-main | 默认分支上 required check 的 `failure`/`timed_out`，按 check 名 + 错误签名分组；签名 = `output.title`，为空则取 `output.summary` 前 80 字符，仍为空则用 conclusion。记录 first-red/last-green。`cancelled` **不算红**：单独归为 unverified，仅当同一 SHA 之后没有成功运行才产候选，消息写明「被取消、没有后续绿跑，这棵树没被验证过」 | red：`red:<check>:<signature>`；unverified：`unverified:<check>:<signature>` | red ∈ {S1,S2}；unverified = S3 |
| S4 发布后 fix release | 相邻 release 间隔 < `hotfix_window_hours`，且 R+1 与 R 至少改同一文件，且（commit 匹配 `fix|revert|hotfix|regression` 或关联 issue 带 `bug` 标签） | `hotfix:<R>:<R+1>` | 用户可见回归 = S1，否则 S2 |

v0.1 **不做 S5**（review 漏掉的验证）：它需要判断，噪声最高；等 S1–S4 的误报率 <20% 后再评估。

### 6.4 人类输出

```
ratchet tick · owner/repo · T-owner_repo-20261211T0200Z
window 2026-12-09T02:00:00Z → 2026-12-11T01:55:00Z (manual=false)

SOURCES
  commits   before 9f2c1ab…  after 3d4e5f6…  42 events  ok
  prs       before #1234     after #1246     12 events  ok
  issues    before #5600     after #5612     13 events  ok
  releases  before v1.4.1    after v1.4.3      2 events  ok
  checks    before 1849001   after 1849402   210 events  ok

COVERAGE 100% (12/12 merged PRs classified)
FINDINGS 3 (1 new candidate, 1 observation, 1 promotion proposal, 1 skipped)
  S1 revert      L-runtime-0042  add_evidence     pr:acme/app#1245
  S3 red-on-main (new)           new_candidate    ci/windows-race  12h
  S4 hotfix      L-release-0002  add_evidence     v1.4.3 ← v1.4.2

WARNINGS 1 (candidate not written; exit 4)
  S4 hotfix      L-release-0003  hotfix-v0-1-0-v0-1-1
    schema.invalid: L-release-0003: invalid class_key …
    fix: write a class_key that matches ^[a-z][a-z0-9-]{2,63}$
    check: ratchet ledger lint

WROTE
  docs/ledger/shards/runtime-queue.yaml
  docs/ledger/ticks/T-owner_repo-20261211T0200Z.json|.md
  docs/ledger/state/watermarks.yaml
  docs/ledger/state/seen-events.jsonl
  docs/ledger/state/audit.jsonl

Next:
  git switch -c ratchet/tick-20261211T0200Z
  git add docs/ledger && git commit -m "tick: T-owner_repo-20261211T0200Z" -m "Tick: T-owner_repo-20261211T0200Z"
  gh pr create --fill --label ratchet:tick
```

`--dry-run` 以 `DRY RUN — nothing written` 结尾，且不打印 `WROTE`。

### 6.5 失败

| 情况 | 码 | 错误码 |
| --- | --- | --- |
| 水位线缺失且未给 `--since` | 3 | `tick.watermark_missing` |
| 水位线非法 | 3 | `tick.watermark` |
| 新水位线小于旧值 | 6 | `tick.watermark_regression` |
| 账本文件有未提交改动 | 6 | `tick.dirty_ledger` |
| 扫描区间（含 per-source `overlap_hours`）> `tick.max_window_days`（默认 30 天） | 4 | `tick.window_too_wide` |
| API 调用预算超限 | 4 | `tick.budget_api` |
| 源失败但其他源成功 | 0（报告 `partial`，文件已写）；`--strict` → 4 | `tick.source_failed` |
| 全部源失败 | 4 | `tick.failed` |
| 覆盖率 < 目标 | 4 | `tick.coverage_low` |
| 全部候选被跳过，或账本既有错误 | 4 | `tick.lint_failed` |
| 部分候选被跳过 | 4（文件已写，`summary` 带 `warnings`，`data.warnings[]` 点名） | 触发跳过的那条 lint 错误码，如 `shard.over_budget` |
| 认证/网络/限流 | 5 | `tick.api_error` |
| `--issues` 缺 token | 5 | `tick.issues_token_missing` |
| `--issues` token 含非法字符 | 5 | `tick.issues_token_invalid` |
| `--issues` token 被拒/无 issues:write/issue API 网络失败 | 5 | `tick.issues_auth` / `tick.issues_forbidden` / `tick.issues_network` / `tick.issues_api` |

`tick.source_failed` 的人类消息必须列出失败源、已推进源、未推进源，并给补跑命令：

```
[ratchet:tick.source_failed] issues 源失败，其他 4 个源已推进。

Why it is expensive: issues 的水位线停在 #5600；下一次 tick 会从这里补，但期间 reopened/重复修复的信号会晚到，S2 会漏。
Where to fix: 上一次 API 错误：GET /repos/owner/repo/issues?state=all&since=… → 502（3 次重试后）
What to write: 不改代码；确认 token 与限流后，用 `ratchet tick run --source issues` 补跑。
How to verify: ratchet tick run --source issues --dry-run --json
```

### 6.6 JSON

`--json` 输出完整的 tick 报告（与 `ticks/<id>.json` 相同），外加 `data.paths`；带 `--issues` 时还有
`data.issues`（`status`、`created`、`closed`、`skipped_labels`、`warnings`、每条 created/closed entry 的 issue 编号）和
`data.issue_error`。

```json
{
  "schema_version": 1, "command": "tick run", "ok": false, "exit_code": 4,
  "summary": "complete: with 1 warning: 12/12 PRs classified, 3 findings · 1 candidate skipped",
  "data": {
    "tick_id": "T-owner_repo-20261211T0200Z",
    "repo": "owner/repo",
    "status": "complete",
    "window": {"from": "2026-12-09T02:00:00Z", "to": "2026-12-11T01:55:00Z", "manual": false},
    "watermarks": {"commits": {"before": "9f2c1ab…", "after": "3d4e5f6…"}},
    "stats": {"merged_prs": 12, "classified_prs": 12, "excluded_prs": 0,
              "findings": 3, "new_candidates": 1, "updated_entries": 1,
              "promotions_proposed": 1, "skipped_candidates": 1, "api_calls": 143},
    "coverage": 1.0,
    "findings": [{"signal": "S1", "class_key": "row-source-key-rotation",
                  "entry_id": "L-runtime-0042", "severity": "S2",
                  "proposal": "add_evidence",
                  "evidence": [{"type": "pr", "repo": "acme/app", "number": 1245}]}],
    "skipped": [{"signal": "S4", "class_key": "hotfix-v0-1-0-v0-1-1",
                 "entry_id": "L-release-0003", "proposal": "new_candidate",
                 "violations": [{"code": "schema.invalid",
                                 "message": "L-release-0003: invalid class_key …"}]}],
    "warnings": [{"code": "schema.invalid", "codes": ["schema.invalid"],
                  "class_key": "hotfix-v0-1-0-v0-1-1", "entry_id": "L-release-0003",
                  "message": "L-release-0003: invalid class_key …",
                  "what": "write a class_key that matches ^[a-z][a-z0-9-]{2,63}$",
                  "how": "ratchet ledger lint"}],
    "errors": [{"code": "schema.invalid", "message": "hotfix-v0-1-0-v0-1-1: L-release-0003: invalid class_key …"}],
    "paths": ["docs/ledger/ticks/T-owner_repo-20261211T0200Z.json"]
  },
  "errors": [],
  "next": ["git switch -c ratchet/tick-20261211T0200Z"]
}
```

报告字段的完整定义见 [data-model.md §7](data-model.md)。

---

## 7. `ratchet audit`

从仓库文件 + GitHub API 重算指标。只读；`--out` 只写报告。

### 7.1 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--period <YYYY-Qn>` | 当前季度（截至今天） | 与 `--since/--until` 互斥 |
| `--since <date>` / `--until <date>` | | 自定义窗口；必须成对 |
| `--offline` | 关 | 只算文件指标；API 指标标 `unknown` |
| `--strict` | 关 | 任一指标 `warn`/`unknown` 或任一 break-glass 过期 → exit 4；默认只观察，不阻断 |
| `--out <path>` | 无 | 写报告；`.md` 或 `.json` 决定格式 |
| `--json` | 关 | stdout 输出 JSON；与 `--out` 可同时用 |

### 7.2 指标（v0.1）

| ID | 名称 | 口径 | 数据源 |
| --- | --- | --- | --- |
| `release_satisfaction` | 发布满足率 | 最近 N 个（默认 10）**已发布、非 draft、非 prerelease** release 的 tag→commit SHA 上，required workflow 有 `push`+`completed/success` 的比例；annotated tag 先 peel 到 commit；break-glass 单列并从分母移除 | Releases API + Actions runs + break-glass.yaml |
| `red_on_main` | main 红存量与半衰期 | 默认分支上 `failure`/`timed_out`/`cancelled` 的 required workflow run；value = 当前仍红的 workflow 数；`half_life_hours` = 已恢复红 episode 时长中位数 | Actions runs |
| `tick_coverage` | tick 覆盖与滞后 | 每个 merged PR 是否被某次 tick 分类；lag = merged_at→首次分类 tick 的 `window.to` 小时数，取 p95；未被分类列出 PR 号 | tick 报告 + Pulls API |
| `promotion_rate` | 晋升率 | 窗口内 promoted entry / 窗口内新建 entry；分母 0 → `n/a` | 分片 + audit.jsonl |
| `ledger_size` | 账本体积 | 最坏会话字节/行数、最大分片行数/字节、rules 行数；超预算 → `warn` | 本地文件 |
| `guard_tests` | 守卫测试 | value = active guard 数；detail 计算 mechanizable active rule 中被 active guard 覆盖的比例，阈值沿用 `audit.targets.guard_conversion`；无 mechanizable rule → `n/a` | rules.yaml + guards.yaml |

`break_glass` 不再单列为指标：open/expired/closed 记录在报告的 BREAK-GLASS 段，`--strict` 对过期记录 exit 4。

`release_satisfaction` 用与 `gate verify` **完全相同**的谓词；audit 与 gate 结论不一致视为 bug（exit 1）。

### 7.3 人类输出

```
ratchet audit · owner/repo · 2026-Q4 (2026-10-01 → 2026-12-11)

METRICS
  release_satisfaction   100.0%  (10/10; break-glass 0)            ok
  red_on_main             1       (1/3 workflows open; half-life 4h) warn
  tick_coverage          100.0%  (48/48 PRs; lag p95 18h)          ok
  promotion_rate          18.2%  (4 promoted / 22 candidates)      ok
  ledger_size             14.1KB / 412 lines (max shard 128 lines) ok
  guard_tests             4       (4 active guards / 15 mechanizable rules; 26.7%) warn (target ≥30%)

BREAK-GLASS
  BG-2026-12-05-01  tag  v1.4.3  approved by bob  expires 2026-12-12  open

LEDGER
  shards: runtime/queue 128, ci/release 96, review 88
  sunset due (≤30d): L-review-0003 (2027-01-02)

DATA GAPS
  bypass_count: unknown (token lacks read:audit_log) — not reported as 0
  rule_hits_90d: not implemented in v0.1

Next:
  ratchet audit --period 2026-Q4 --out docs/ledger/audit/2026-Q4.md
```

### 7.4 JSON

```json
{
  "schema_version": 1, "command": "audit", "ok": true, "exit_code": 0,
  "summary": "6 metrics: 4 ok, 1 warn, 0 unknown, 1 n/a",
  "data": {
    "period": {"label": "2026-Q4", "from": "2026-10-01", "to": "2026-12-11"},
    "metrics": [
      {"id": "release_satisfaction", "value": 1.0, "unit": "ratio",
       "numerator": 10, "denominator": 10, "status": "ok",
       "detail": {"break_glass": 0},
       "sources": ["github.releases", "github.actions", "ledger.break_glass"]},
      {"id": "tick_coverage", "value": 1.0, "unit": "ratio",
       "numerator": 48, "denominator": 48, "status": "ok",
       "detail": {"lag_p95_hours": 18}, "sources": ["ledger.ticks", "github.pulls"]},
      {"id": "promotion_rate", "value": 0.182, "unit": "ratio",
       "numerator": 4, "denominator": 22, "status": "ok"},
      {"id": "ledger_size", "value": 14438, "unit": "bytes",
       "detail": {"max_shard_lines": 128, "session_lines": 412}, "status": "ok"},
      {"id": "red_on_main", "value": 1, "unit": "count",
       "detail": {"open": 1, "workflows": 3, "half_life_hours": 4}, "status": "ok"},
      {"id": "guard_tests", "value": 4, "unit": "count",
       "detail": {"active_guards": 4, "mechanizable_rules": 15, "coverage_ratio": 0.267},
       "status": "warn"}
    ],
    "break_glass": [{"id": "BG-2026-12-05-01", "scope": "tag", "target": "v1.4.3",
                     "expires_at": "2026-12-12", "status": "open"}],
    "gaps": [{"metric": "bypass_count", "reason": "token_lacks_read_audit_log"}],
    "sources": [{"name": "github.actions", "as_of": "2026-12-11T02:00:00Z", "status": "ok"}]
  },
  "errors": [], "next": ["ratchet audit --period 2026-Q4 --out docs/ledger/audit/2026-Q4.md"]
}
```

`value: null` + `status: "unknown"` 表示数据不可得；**绝不把未知写成 0**。分母为 0 → `value: null` + `status: "n/a"`。

退出码：`0` 报告生成；`4` `--strict` 下有 unknown/过期例外/覆盖不足；`3` 配置/账本不可读；`5` 需要 API 但认证/网络失败（`--offline` 可绕过）。

---

## 8. `ratchet break-glass`

人工例外的**记录**，不是权限：它不能让你绕过 ruleset，也不会让 `gate verify`/`ledger lint` 返回 0；它让绕过可审计、有第二人、会到期。真正执行例外仍由 admin 在平台操作；`audit` 负责把对应 release/merge 标为 break-glass 单列。

### 8.1 `ratchet break-glass open`

```
ratchet break-glass open --scope merge|tag|budget|rule|tick
  --target <sha|tag|entry-id|rule-id|tick-id>
  --reason "..." --requested-by <handle> --approved-by <handle>
  --expires YYYY-MM-DD [--pr <owner/repo#n>] [--evidence <spec>]...
  [--json]
```

break-glass 的 `--evidence` 没有 `--observed-at`：`observed_at` 取记录的 `created_at`。

约束：

- `approved_by ≠ requested_by`（自批 exit 4）。
- `--expires` 必须 > 今天且 ≤ `created_at + 30d`（v0.1 硬上限；超了 exit 4）。
- `reason` ≥20 字且含具体代价（数字/链接/ID）。
- ID 自动分配 `BG-<YYYY-MM-DD>-<2位序号>`；同日重复递增。
- 写入 `docs/ledger/state/break-glass.yaml` + `AuditEvent(action=break_glass)`。

```
opened BG-2026-12-11-01  scope=tag  target=v1.4.3  expires=2026-12-18
  requested_by alice · approved_by bob
  reason: 发布窗口只剩 30 分钟；v1.4.3 的 ci 在精确 SHA 上 cancelled，重跑需 25 分钟；影响 2 个企业客户。
```

### 8.2 `ratchet break-glass list`

```
ratchet break-glass list [--status open|closed|expired|all] [--json]
```

默认 `all`，按 `expires_at` 升序。`expired` 是派生状态（`status=open` 且 `expires_at < today`），不写回文件。

### 8.3 `ratchet break-glass close`

```
ratchet break-glass close <id> --by <handle> [--note "..."] [--json]
```

只能关闭 `open` 或 `expired`；写 `close{at,by,note}`、`status=closed`、`AuditEvent(action=break_glass_close)`。已关闭 → exit 6。

退出码：`0`；`2` 参数；`3` 记录不存在；`4` 自批/到期超限/理由不足；`6` 已关闭/ID 冲突/工作树脏。

---

## 9. `ratchet review sign`

把“另一个 agent 线程在**这个精确 head** 上做过复核”写进 PR body。它服务于
`review.mode: agent-pair`：证明的是第二个线程参与过，**不是**第二个人类；输出和 Studio 都把
这种记录标成 amber，不能记成 `review_basis: second-party`。

```
ratchet review sign --pr <n> --head <40 hex> --by <thread-code>
  --ran "<commands>" [--broke "<text>"] [--not-tried "<text>"] [--json]
```

- `--head` 必须是 40 位小写 SHA；短 SHA 或大写 exit 2。
- `--by` 必须是线程号格式（如 `MAGP-22`），且不能等于 PR body `Agent:` / `Thread:` 行里的作者线程。
- `--ran` 必填；写进 `## Ran`，不接受空字符串。
- 写回字段：`Reviewed-head: <head>`、`Reviewed-by: <thread>`、`## Ran`；`--broke` / `--not-tried`
  省略时保留已有段落，没有就写“未由 reviewer 报告/列出”，不伪造内容。
- 签名前检查：PR 打开、head 精确匹配、除 `reviewed-head` 之外的 check 全绿、作者线程可解析且与
  `--by` 不同。GitHub 的 job-level `if` 跳过按 `skipped` 满足 required check，但至少要有 1 个非
  skipped 的 success；全 skipped 不算绿。判定以 `conclusion` 为准，`conclusion` 为空才算 pending，
  `status` 残留为 `in_progress` 不影响已写出的结论。客户端读 check-runs API，不读 `gh pr checks`
  的 bucket，因为 gh 会把 status 照抄进 bucket。任一不满足 exit 4，不写 body。
- 任何 push（包括 update-branch）都会换 head，旧签名失效，必须重新签。

作者线程来自 PR body 中一行可解析的 `Agent:` 或 `Thread:`，例如：

```
Agent: Capy / deepseek-v4 / thread MAGP-22
```

退出码：`0` 已签；`2` 参数/线程格式/本地配置；`4` 条件不满足；`5` `gh` 缺失、未登录或 GitHub API 失败。

---

## 10. `ratchet merge`

只在五类事实同时成立时 squash-merge，并把 head 锁进 `--match-head-commit`：

```
ratchet merge <pr> [--dry-run] [--json]
```

检查顺序：

1. PR 是 `OPEN`，base 是 `default_branch`；
2. 当前 head 上**所有** check（包括 `reviewed-head`）都绿；
3. `Reviewed-head` 等于当前 head；
4. `Reviewed-by` 存在、是线程号，且不等于 body 的 `Agent:` 作者线程；
5. `## Ran` 非空。

`--dry-run` 跑完全部检查，打印 `mergeable:`，不调用 merge。真正合并执行：

```
gh pr merge <pr> --repo <owner/name> --squash --match-head-commit <current-head>
```

`gh` 在 head 变化时拒绝合并，因此检查和合并之间换 head 不会合错树。退出码：`0` 已合并/可合并；
`2` 参数/配置；`4` 任一条件不满足；`5` `gh` 缺失、权限/分支保护拒绝或 API 失败。

---

## 11. `ratchet crew`

`ratchet crew` 用于在本地多工作线程环境中拆分任务、领取文件路径租约、在独立 worktree 执行验收命令并记录证据。它提供 `plan`、`claim`、`verify`、`release`、`status` 五个子命令。所有状态均存储在本地 git 仓库与工作区文件中，不依赖服务器、调度器、数据库或托管队列。在合并前，该流程通过核对 `HEAD` 与命令运行记录提供可核查的本地证据。任务循环的完整说明见 [crew.md](crew.md)。

### 11.1 任务、运行记录与租约

- **任务文件**：`docs/crew/tasks/<id>.yaml`，由 `plan` 写入运行命令的 checkout（通常是主 checkout）。字段含 `schema_version: 1`、`id`、`title`、`issue`（整数或 `null`）、`status`（新建为 `planned`）、`done_when`（字符串数组）、`scope`（字符串数组）、`out_of_scope`（字符串数组）、`depends_on`（任务 id 数组）、`created_at`（ISO 时间）。
- **运行记录**：`docs/crew/runs/<id>.yaml`，位于 worker worktree 内；`claim` 写入骨架，`verify` 重写。字段含 `schema_version: 1`、`task`、`head`（40 位 SHA）、`worktree`、`branch`、`owner`、`verified`（`claimed`、`replay`、`evidence-only` 或 `failed`）、`verified_at`、`commands`（每条含 `command`、`exit_code`、`duration_ms`、`stdout_tail`、`stderr_tail`，stdout 与 stderr 各保留末尾 2000 字符）。
- **本地认领记录**：`.git/ratchet/crew/<id>.json`，保存 `worktree`、`branch`、`owner`、`head`；`verify` 未指定 `--worktree` 时读取该文件定位 worktree。
- **租约**：git ref `refs/ratchet/lease/<scope 的 sha256 前 16 位>`，内容含 `scope`、`task`、`owner`、`generation`、`acquired_at`、`expires_at`。租约只在本地 clone 内维护，不 push、不 fetch。
- **标识格式**：任务 id 必须匹配 `^[a-z][a-z0-9-]{1,63}$`；`--owner` 必须是线程码，匹配 `^[A-Z][A-Z0-9]*-[0-9]{1,6}$`（例如 `MAGP-22`）。

### 11.2 `ratchet crew plan <id>`

```bash
ratchet crew plan demo --title "Add the lease model" --done "bun test test/crew-lease.test.ts" --scope "src/crew/**"
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `<id>` | 无（必填） | 任务 id，匹配 `^[a-z][a-z0-9-]{1,63}$`。 |
| `--title <text>` | 无（必填） | 任务标题，不能为空。 |
| `--done "<command>"` | 无（必填） | 验收命令，可重复，至少一条；首尾 trim，空串丢弃，全空报错。 |
| `--scope <glob>` | 无（必填） | 按路径前缀表达的文件范围，可重复，至少一条；必须是 repo 相对路径或 glob，不能以 `/` 开头、不能含 `..`、首尾不能有空格。 |
| `--out-of-scope <text>` | 无（可选） | 范围外说明，可重复，空串丢弃。 |
| `--depends-on <id>` | 无（可选） | 依赖的任务 id，可重复，每项须为合法任务 id。 |
| `--issue <n>` | `null` | 关联的 issue 编号，可选，正整数；只记录编号，不创建 issue。 |
| `--force` | 关 | 覆盖已存在的任务文件；默认文件已存在即失败。 |
| `--dry-run` | 关 | 只打印 YAML 文本和摘要 `planned <id>`，不写任何文件，不给出下一步命令。 |

执行顺序：
1. 校验 `id`、`title`、`done_when`、`scope`、`depends_on`。
2. 检查 `docs/crew/tasks/<id>.yaml` 是否已存在。
3. 写入 YAML（`--dry-run` 不写）。
4. 打印输出。非 `--dry-run` 时 JSON 的 `next` 给出 `ratchet crew claim demo --owner <thread>`。

```
planned /repos/ratchet/docs/crew/tasks/demo.yaml
planned demo
```

### 11.3 `ratchet crew claim <id>`

```bash
ratchet crew claim demo --owner MAGP-22
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `<id>` | 无（必填） | 任务 id，匹配 `^[a-z][a-z0-9-]{1,63}$`。 |
| `--owner <thread>` | 无（必填） | 线程码，匹配 `^[A-Z][A-Z0-9]*-[0-9]{1,6}$`。 |
| `--base <ref>` | `ratchet.yaml` 的 `default_branch` | 基准 ref，必须能解析成 40 位 commit。 |
| `--worktree <path>` | `../<仓库目录名>-<id>` | worker worktree 路径；默认解析为仓库根目录上一级的 `<仓库目录名>-<id>`。 |
| `--ttl <minutes>` | `120` | 租约有效期（分钟），正整数，最小值为 `1`。 |

执行顺序：
1. 校验 `owner` 与 `ttl`，读取任务文件并确认状态为 `planned` 或 `claimed`。
2. 解析 `base`；检查分支 `crew/<id>` 不存在，检查 `worktree` 路径不存在且不等于主 checkout。
3. 将 `scope` 去重排序后逐个取租约（通过 `git update-ref` 比较并交换，最多重试 3 次）。
4. 执行 `git worktree add -b crew/<id> <worktree> <base>`。
5. 在新 worktree 写运行记录骨架（`verified: claimed`，命令列表为空），在主 checkout 写 `.git/ratchet/crew/<id>.json`；中途失败会释放本任务已取得的租约（worktree 或分支可能已经创建）。

租约规则：同一 `scope` 已有未过期租约且不属同一 `owner` 与同一 `task` 时失败；其他 `task` 的未过期租约若路径前缀重叠也失败（例如 `src/crew/**` 与 `src/crew/lease.ts` 冲突）。过期租约可以接管，同一 `owner` 与同一 `task` 再取视为续租，两种情况 `generation` 均加 1。

```
claimed demo
  worktree /repos/ratchet-demo
  branch   crew/demo
  lease    src/crew/** generation 1
claimed demo on crew/demo
```
输出中每个 `scope` 占一行 `lease`，最后一行是摘要。

### 11.4 `ratchet crew verify <id>`

```bash
ratchet crew verify demo
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `<id>` | 无（必填） | 任务 id，匹配 `^[a-z][a-z0-9-]{1,63}$`。 |
| `--worktree <path>` | `.git/ratchet/crew/<id>.json` 中的 `worktree` | worker worktree 路径；无认领记录时必须显式提供。 |
| `--no-run` | 关 | 审计路径，只接受同一 `head` 上全绿的旧运行记录并标为 `evidence-only`，不执行命令。 |
| `--timeout <seconds>` | `600` | 每条 `done_when` 命令的单独超时秒数，正整数。 |

执行顺序：
1. 读取任务文件与运行记录，解析 worktree 的 `HEAD`；`default_branch` 必须是 `HEAD` 的祖先，否则报错并提示先 rebase。
2. 默认模式以 worktree 为工作目录，按顺序用 `bash -lc` 重放每条 `done_when`（每条单独超时），记录退出码、耗时及 stdout/stderr 尾部；全部退出 `0` 记 `replay`，否则记 `failed` 并以退出码 `4` 退出。
3. 传 `--no-run` 时不执行命令，要求旧记录 `head` 等于当前 `HEAD`、至少含一条命令且全部退出 `0`，然后把运行记录标成 `verified: evidence-only`，并刷新 `verified_at`。
4. 写入 `docs/crew/runs/<id>.yaml`。

```
verified demo
  head     <40 位 SHA>
  evidence /repos/ratchet-demo/docs/crew/runs/demo.yaml
  mode     replay
  ok bun test test/crew-lease.test.ts
  ok bunx tsc --noEmit
verified demo (replay)
```
失败时每条失败命令输出一行 `FAIL <command>`，摘要为 `verified demo: N command(s) failed`，退出码 `4`。

### 11.5 `ratchet crew release <id>`

```bash
ratchet crew release demo --owner MAGP-22
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `<id>` | 无（必填） | 任务 id，匹配 `^[a-z][a-z0-9-]{1,63}$`。 |
| `--owner <thread>` | 无（必填） | 线程码，匹配 `^[A-Z][A-Z0-9]*-[0-9]{1,6}$`。 |
| `--force` | 关 | 允许非 `owner` 的线程释放租约。 |

释放该任务的全部租约并删除 `.git/ratchet/crew/<id>.json` 认领记录；任务没有任何租约时失败。`release` 不删除 worktree、不删除 `crew/<id>` 分支，也不修改任务文件的 `status`。人类输出为每个 `scope` 一行 `released <scope>`，最后摘要为 `released N lease(s) for demo`。

### 11.6 `ratchet crew status`

```bash
ratchet crew status
```

不接受任何参数，多给参数报用法错误。按文件名排序读取 `docs/crew/tasks/*.yaml`；运行记录通过 `.git/ratchet/crew/<id>.json` 认领记录定位，`release` 清掉认领记录后不再显示。每个任务输出 `id`、`status`、`title`、`scope`、每个租约的 `scope`/`owner`/`generation`/`expires_at`，以及运行记录的 `verified` 与 `head`（无运行记录时不输出该行）。没有任何任务时打印 `no crew tasks` 与摘要 `0 task(s)`。

```
demo  planned
  Add the lease model
  scope src/crew/**, test/crew-*.test.ts
  lease src/crew/** MAGP-22 generation 1 until 2026-12-11T13:00:00.000Z
  run evidence-only at 3f2c1ab9d8e4f6a0b1c2d3e4f5a6b7c8d9e0f1a2
1 task(s)
```

### 11.7 边界

- 租约是本地 git ref，不 push 也不从远端 fetch；换一台机器看不到别的机器的租约。
- 租约只阻止另一个 worker 认领同一 `scope`，不阻止任何进程直接改文件。
- `scope` 冲突按字面路径前缀重叠判断，两个 `task` 的 `scope` 前缀重叠就不能同时持有。
- `crew` 不写 ledger、不改 rules、不创建 issue、不开 PR；worker 在 `verify` 之后自己开 PR，走正常的 `ratchet review sign` 与 `ratchet merge`。
- `crew` 不绕过 review、gate、merge 的任何检查；运行记录只是 review 的输入。
- `done_when` 通过 `bash -lc` 执行，Windows shell 不在本批覆盖范围内。
- `release` 不清理 worktree 和分支。
- `crew` 只写任务文件、运行记录、认领记录和租约 ref，外加 `claim` 创建的 worktree 与 `crew/<id>` 分支；账本、规则文件、workflow 都不在其中。

### 11.8 失败与退出码

`crew` 不调用网络。正常路径用 `0`、`2`、`3`、`4`、`6`；未捕获的内部错误由顶层退出 `1`。具体如下：

- `0`：成功。
- `2`：用法或配置错误。用法包括未知子命令、缺任务 id、`plan` 缺 `--title`、`claim`/`release` 缺 `--owner`、未知参数、`status` 带参数、非法任务 id、空 `title`、没有 `--done`、没有 `--scope`、非法 `--depends-on`、非法 `owner`、`--ttl` 小于 `1`。配置错误码为 `crew.config`。
- `3`：数据不可读或缺失。错误码：`crew.git_missing`（不在 git 仓库里）、`crew.task_missing`、`crew.schema`、`crew.lease_corrupt`、`crew.run_missing`、`crew.worktree_missing`（无认领记录且未给 `--worktree`）。
- `4`：策略不满足。错误码：`crew.base`（`base` 无法解析或 `default_branch` 不是 `HEAD` 祖先）、`crew.head`（无法解析 `HEAD` 或 `--no-run` 时 `head` 不一致）、`crew.task_state`（任务状态不是 `planned`/`claimed`）、`crew.worktree`（worktree 创建失败或等于主 checkout）、`crew.evidence`（`--no-run` 的旧记录不全绿）、`crew.lease_git`、`crew.lease_missing`、`crew.serialize`，以及 `verify` 命令失败（`crew.command_failed`）。
- `6`：状态冲突。错误码：`crew.task_exists`、`crew.branch_exists`、`crew.worktree_exists`、`crew.lease_held`、`crew.lease_conflict`、`crew.lease_not_owner`。

### 11.9 JSON

全局 `--json` 输出信封，顶层字段为 `schema_version`、`command`、`ok`、`exit_code`、`summary`、`data`、`errors`、`next`。各子命令的 `data` 字段如下：

- `plan`：`task`、`path`、`yaml`。
- `claim`：`task`、`worktree`、`branch`、`leases`。
- `verify`：`task`、`run`、`path`。
- `release`：`task`、`leases`。
- `status`：`tasks`（每项含 `task`、`leases`、`run` 或 `null`）。

---

## 12. `ratchet version`

```
ratchet version [--json] [--check]
```

人类输出：

```
ratchet 0.1.0 (commit 4c1d2e3, built 2026-12-11T00:00:00Z)
schema_version: 1 (supports 1)
bun: 1.4.4
```

`--check` 查询 GitHub Releases 最新版本；网络失败只 warning、exit 0（不阻塞 CI）：

```
latest: v0.1.0 (up to date)
```

JSON：`{"version","commit","built_at","schema_version","supported_schema_versions","latest"}`。

---

## 13. CI 用法示例

### 13.1 PR 门禁（`ratchet-gate.yml` 的核心步骤）

> **bootstrap 过渡：** 当前仓库实际 workflow 是 `.github/workflows/ci.yml`、`reviewed-head.yml`、
> `readme-pair.yml`，外加自维护的 `release-gate.yml`、`publish-npm.yml`、`ratchet-tick.yml`；
> required checks 仍是前三个名字；本节是 `ratchet init` 的目标生成物契约。
> 为什么不现在改名见 [ADR-0003](decisions/0003-check-names.md)。

```yaml
- name: gate
  run: |
    ratchet gate verify \
      --sha "${{ github.event.pull_request.head.sha }}" \
      --event pull_request \
      --pr "${{ github.event.pull_request.number }}" \
      --json > gate.json
```

失败时 exit 4，job 红；`gate.json` 作为 artifact 供审计。

### 13.2 发布（`workflow_dispatch`）

```bash
ratchet gate verify --sha "$SHA" --tag "$TAG" --json
# exit 0 才继续
gh api -X POST "repos/$REPO/git/refs" \
  -f ref="refs/tags/$TAG" -f sha="$SHA"
```

创建 tag 的 API 失败（含 422 已存在）必须让 job 失败；不允许 `--force`。

### 13.3 tick

```bash
ratchet tick run --strict --json > tick.json
git switch -c "ratchet/tick-$(date -u +%Y%m%dT%H%M%SZ)"
git add docs/ledger
git commit -m "tick: $(jq -r .data.tick_id tick.json)" \
           -m "Tick: $(jq -r .data.tick_id tick.json)"
gh pr create --fill --label ratchet:tick
```

### 13.4 每周审计

```bash
ratchet audit --strict \
  --out "docs/ledger/audit/$(date -u +%Y-%m).md"
```

### 13.5 在 CI 中判断结果

只依赖退出码：`0` 通过、`4` 策略不满足（不要重试）、`5` 外部错误（可重试）、`6` 冲突（人工）、`2/3` 配置或用法（改 workflow）。**不要解析人类输出。**

---

## 14. 退出码 × 命令矩阵

| 命令 | 0 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| `init` | 创建/无变化 | 互斥参数 | 非 git/无 repo/分片名非法 | — | ruleset API 失败 | 块漂移/dirty/规则集冲突 |
| `doctor` | 全部通过（允许 token 缺失的 warn） | — | 配置/账本不可读 | error 或 strict warning | 有 token 但认证/网络失败 | — |
| `gate verify` | green | 短 SHA/非法事件/PR 号缺失 | 缺配置/仓库非法/workflow 名未知 | not green/not ancestor/bad tag | 无 token/认证/限流/网络/证据不全 | tag/release 已存在 |
| `ledger add` | 创建 | 参数混用 | 分片/owner/ID/日期非法 | 预算/证据约束 | — | 同类已存在/ID 冲突/dirty |
| `ledger observe` | 追加/幂等 | 参数 | 条目/kind/证据非法 | 证据预算 | — | 版本冲突/dirty |
| `ledger verify` | 全部通过（默认允许 attestation warning） | 参数 | 账本/配置不可读 | 有 failure/strict warning | 无 token/GitHub 错误 | — |
| `ledger list` | 有结果（含空） | 参数 | 分片/引用不存在 | — | — | — |
| `ledger promote` | 晋升 | 参数 | 条目/rule 不存在 | 条件/预算/自审 | — | 状态冲突/dirty |
| `ledger retire` | 退役 | 参数 | 条目不存在 | 理由不足 | — | 状态冲突/dirty |
| `ledger lint` | 无 error | 参数 | 不可读 | 有 error/strict warning | online 解析失败 | — |
| `tick run` | complete（或 partial 非 strict） | 参数 | 水位线/配置非法 | 预算/覆盖率/lint/partial+strict | API 错误 | 水位线倒退/dirty |
| `audit` | 报告生成 | 参数 | 配置/账本不可读 | strict 失败 | API 错误 | — |
| `break-glass open` | 创建 | 参数 | — | 自批/到期超限/理由不足 | — | ID 冲突/dirty |
| `break-glass close` | 关闭 | 参数 | 不存在 | — | — | 已关闭/dirty |
| `review sign` | 已签 | 参数/线程格式/配置 | — | head/check/作者条件不满足 | gh 缺失/未登录/API 失败 | — |
| `merge` | 已合并/可合并 | 参数/配置 | — | 任一门禁条件不满足 | gh 缺失/权限/分支保护/API 失败 | — |
| `crew plan` | 生成/覆盖 | 参数 | 不在 git 仓库 | — | — | 任务已存在 |
| `crew claim` | 认领 | 参数 | 任务不可读 | base/task_state/worktree 不满足 | — | 租约/分支/worktree 冲突 |
| `crew verify` | 全绿 | 参数 | 任务/运行记录不可读 | 命令失败或 head/base/evidence 不满足 | — | — |
| `crew release` | 释放 | 参数 | — | 无租约 | — | 非 owner |
| `crew status` | 有/无任务 | 带参数 | 任务文件不可读 | — | — | — |
| `version` | 总是 | — | — | — | — | — |

`ratchet code`（v0.4）的退出码与全局表同一套：

| 退出码 | 含义 |
| --- | --- |
| `0` | 会话正常完成 |
| `1` | 运行时或 provider 错误（含达到 `code.max_turns`） |
| `2` | 用法错误：参数、配置或凭据 |
| `7` | 受控命令被门禁拒绝（全局新增；仅 `ratchet code` 使用） |
| `130` | 用户中断（Ctrl-C / SIGINT） |

---

## 15. 实现顺序（给工程师）

1. `version` + `doctor`（无网络路径）：先把配置、账本读取、错误渲染跑通。
2. `gate verify`：先做负例表（cancelled/skipped/neutral/旧 SHA/非祖先/已存在 tag），再接真实 API。
3. `ledger add/list/lint`：schema + 8 类坏条目；再补 `observe/verify/promote/retire`。
4. `tick run`：先 commits + prs 两个源，再 S3/S4；幂等测试用固定 fixture，不依赖真实 API。
5. `audit`：先文件指标（ledger_size/promotion/guard/break-glass），再接 Releases/Pulls 指标。
6. `init`：最后做，因为它要生成前面所有东西的配置；用临时目录做幂等/漂移测试。

每步的完成定义：命令 `--help` 可用、至少一个正例一个负例、`--json` 有快照测试、失败消息通过 §1.4 lint。
