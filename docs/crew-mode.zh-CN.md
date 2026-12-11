# Crew mode：多个写者，一个账本

Crew mode 面向一个仓库有多个 agent 和至少一个人类同时写入的情况。它不引入服务器，也不引入调度器。
协调原语仍然是 git：分支、`CODEOWNERS`、必需评审，以及任何人都能 checkout 检查的账本。

2026-12-11 的 v0.2 设计草案（机器租约、claimed/bound 身份、审计配额）保留在
[crew-mode-spec.md](crew-mode-spec.md)，用于追溯被否决的方案与理由；本文只描述实际发布的东西。

Crew mode 属于尚未打 tag 的 v0.2；v0.1 的二进制会拒绝 `--crew`。`init --crew` 打开这些文件，
隐含 `--github`，所以缺少 gate、reviewed-head、tick、PR 模板和账本骨架时也会一并生成。

```bash
ratchet init --crew --repo owner/name --owner-handle <github-login>
```

## `--crew` 写什么

| 文件 | 作用 |
| --- | --- |
| `docs/ledger/agents.yaml` | 允许写账本的自动化身份登记表。 |
| `.github/CODEOWNERS` | 每个分片一行：`docs/ledger/shards/<name>.yaml @<分片 owner>`。已有规则保留，只追加缺少的分片行。 |
| `.github/workflows/ratchet-budget.yml` | 合并后的预算 job：push 到默认分支时，用与其他 adopt workflow 同一个 `RATCHET_REF` 跑 `ratchet ledger lint --strict`。 |

第二次 `init --crew` 幂等：登记表与 workflow 内容相同就跳过，CODEOWNERS 只追加缺少的行。
`doctor` 会检查这三个文件与 `index.yaml` 是否仍然一致。

## 登记表

```yaml
agents:
  - key: capy-ai
    kind: agent
    owner: "2982136527"
    github_handles: ["capy-ai"]
    scopes: ["docs/ledger/**"]
    added_at: "2026-12-11T00:00:00Z"
```

- `key` 是小写登记键，2–64 个字符；条目用 `author_agent` 引用它。
- `kind` 只能是 `agent`。人类不登记在这里；人类写在 `created_by`、`reviewed_by`、`verified_by`。
- `owner` 是对这个 agent 负责的 GitHub handle。
- `github_handles` 是算作这个 agent 的 GitHub 登录名：至少 1 条，一个登录只能属于一行，允许
  `name[bot]`。`ledger promote` 只读这个列表来判断 reviewer 是不是 agent。
- `scopes` 是仓库相对 glob，至少 1 条。
- `added_at` 是登记时间的 UTC 时间戳。

`init` 默认写一行 `capy-ai`（`github_handles: ["capy-ai"]`），owner 是 `--owner-handle` 传入的人类
handle。别的自动化写入前，改名或新增行。文件没有 `schema_version`；顶层只接受 `agents`，未知键会让
lint 失败。

`ratchet.yaml` 里的 `ledger.promotion.agent_handles` 是 v0.2 之前「这个登录是 agent」的写法，现已弃用：
`ledger promote` 不再读它，非空时 `ledger lint` 和 `ratchet doctor` 报警告，v0.3 移除。把登录名迁到
对应 agent 行的 `github_handles`，之后的晋升才会再记 `review_basis: agent`。

## 每次写入都署名

agent 写的条目同时记录两个字段：

```yaml
created_by: alice
author_agent: capy-ai
```

`ledger add` 接受 `--author-agent <key>`（带不带 `--from` 都可以）。`created_by` 仍是执行命令的人类
handle，`author_agent` 是自动化身份。lint 强制：

| 错误码 | 触发条件 |
| --- | --- |
| `agent.invalid` | 登记表行不合法（key、owner、scope 或时间戳）。 |
| `agent.unregistered` | 条目的 `author_agent` 不在 `agents.yaml`。 |
| `agent.duplicate` | 两行登记共用同一个 key。 |
| `agent.handle_duplicate` | 同一个 GitHub 登录出现在两行，或同一行写了两次。 |
| `agent.self_review` | `review_basis: agent`，而 `verified_by` 点名了写这条的同一个 agent。 |
| `agent.dual_role` | `reviewed_by` 与 `author_agent` 是同一个 agent。 |

agent 检查自己的工作是 `review_basis: self`。`review_basis: second-party` 仍然要求两个不同的
GitHub 登录并在线证明；两个 agent 共用一个登录永远产生不了它。

## 证明是指针

每次写账本都是一次 git commit。commit SHA 固定了作者、时间和确切字节。写入落地后，把指针记到条目：

```yaml
attested_at_commit: 9f2c1e0b7a4d3c5e6f708192a3b4c5d6e7f80912
```

允许后续再提交一次补指针：编辑分片后跑 `ratchet ledger lint`（目前没有单独的 attestation 命令）。
lint 拒绝任何不是完整 40 位小写 SHA 的值（`attestation.invalid`）；
指针缺失不是 lint 错误。

`ratchet ledger verify` 对已晋升条目重新查 GitHub：

```bash
RATCHET_GITHUB_TOKEN=... ratchet ledger verify
RATCHET_GITHUB_TOKEN=... ratchet ledger verify --strict
```

对每条 promoted 条目检查：

1. 每条 evidence 仍然存在：Actions run、PR、issue、release tag 或 commit。
2. `attested_at_commit` 是完整 SHA，且该 commit 存在。
3. commit 作者与 `author_agent`（有则比它）或 `created_by` 一致。GitHub App 登录
   `capy-ai[bot]` 会匹配登记键 `capy-ai`。
4. 该 commit 是默认分支的祖先。

| 错误码 | 含义 |
| --- | --- |
| `verify.evidence_missing` | 引用的对象没了（run 被删、PR 不存在、tag 被删）。 |
| `verify.evidence_incomplete` | 该 evidence 类型缺少引用的 `sha`/`number`/`tag`/`run_id`。 |
| `verify.attestation_missing` | 没有 `attested_at_commit`，或该 commit 不存在。条目缺失时是 warning。 |
| `verify.attestation_invalid` | 指针不是完整 40 位小写 SHA。 |
| `verify.attestation_not_ancestor` | commit 不在默认分支上。 |
| `verify.author_mismatch` | commit 作者与 `author_agent`/`created_by` 不一致。 |
| `verify.author_unknown` | commit 没有 author login 或 name。 |
| `verify.api_error` | GitHub 拒绝请求或返回服务端错误。 |

退出码：`0` 干净；`2` 参数；`3` 账本/配置读不了；`4` 有失败，或 `--strict` 下有 warning；
`5` 没有 token、GitHub 出错或 evidence 不完整。读不到证据绝不算通过。默认运行 warning 不失败，
仓库可以逐步补指针；promoted 条目都带上指针后，CI 应改用 `--strict`。

## 评审归属与预算

`.github/CODEOWNERS` 把每个分片文件映射到 `index.yaml` owner 角色对应的 handle。分支保护要求
code-owner review 时，分片没有 owner 评审就不能改。`doctor` 比对两个文件：不一致时报
`doctor.crew_codeowners_mismatch`，文件缺失时报 `doctor.crew_codeowners_missing`。

预算 workflow 是唯一能同时看见两个已合并 PR 的检查：

```yaml
on:
  push:
env:
  RATCHET_REF: <40 位 SHA>
jobs:
  ratchet-budget:
    if: github.ref_name == github.event.repository.default_branch
    steps:
      - run: ratchet ledger lint --strict
```

模板 pin 的是共享的 v0.1.5 ref，还没有 `--budget`；全量 strict lint 仍会在分片超预算时失败。
等共享 ref 带上该 flag 后，在 pin-bump PR 里把命令改成 `--budget --strict`。分片超预算会让默认分支变红，消息点名分片、超出量，以及拆到 `shards/<name>-2.yaml` 的做法。
job 由 `RATCHET_REF` 固定；workflow 漂移时 `doctor` 报 `doctor.crew_budget_missing` 或
`doctor.crew_budget_unpinned`。

## Crew mode 不是什么

- 它不是服务器、锁服务或工作队列。git 是唯一的协调状态。
- 它不声称 agent 可信。它让每份贡献可归属，并让自动化唯一无法证明的声明——第二个人类——
  无法伪造。
- 它不引入密码学签名。来源由 git 历史与默认分支上的签名 commit 提供；`ratchet ledger verify`
  检查的是指针，不是签名。
- 它不调度 tick，也不派活。

决策原文见 [ADR-0005](decisions/0005-crew-ledger.md)，文件 schema 见 [data-model.md](data-model.md)。
