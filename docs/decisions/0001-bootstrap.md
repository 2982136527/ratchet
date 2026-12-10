# ADR-0001 — bootstrap 取舍

- 日期：2026-12-11
- 状态：accepted
- Owner：rules-owner
- 复查：2027-03-11（或出现第二个维护者时，以先到者为准）

## 背景

bootstrap 线程要把空仓库变成可开发骨架，同时让仓库按它卖的方法运行。PRD 已把 v0.1
的命令面、目录和字段冻结为 `docs/prd-v0.1.md`、`docs/cli.md`、`docs/data-model.md`。
本 ADR 记录 bootstrap 在实现边界上的取舍，避免后来者把“临时缺口”当成目标规格。

## 决定

1. **Bun + TypeScript，零运行时依赖。** CLI 用 Bun 编译成独立二进制；YAML 用 Bun 内置的
   `Bun.YAML`，不引入 npm 包。构建期只有 `typescript` 与 `@types/bun`。
2. **配置是 `ratchet.yaml`，账本根是 `docs/ledger/`。** 不使用 `.ratchet/config.json`，
   不使用 `docs/lessons/`；后者是 PRD 之前的 bootstrap 草稿，已迁移。字段以 data-model 为准。
3. **账本先落 YAML 快照，不建数据库。** 10 条回填条目状态为 `candidate`；`rules.yaml` 为空。
   15 条 founding rules 在 `docs/code-standards.md` 作为人读版本直接采纳，不等 3 个本地事件；
   这是**一次性的 bootstrap 例外**，之后新增/修改规则必须走账本晋升 + 第二人复核。
4. **`gate verify` 先做本地检查，CI 证据适配器留空。** 拿不到证据 exit 5（EXTERNAL），
   不是 exit 0；不把“本地检查通过”当成发布绿。退出码按 PRD 的 0/2/3/4/5/6 语义实现。
5. **`init` 只实现 minimal 子集。** 创建 `ratchet.yaml` + 账本骨架；不生成四个 workflow、
   PR 模板块、AGENTS 块，也不执行 ruleset。standard preset 接受但只打印提示。完整 init 由
   v0.1 实现线程补。
6. **README 是产品级双语对。** `README.md` 英文主文件，`README.zh-CN.md` 中文；任何改变
   用户可见行为的 PR 必须同时改两份，`readme-pair` 是 required check。
7. **门禁用 bootstrap 的 check 名。** required checks 是 `ci`、`reviewed-head`、`readme-pair`；
   PRD 目标的 `ratchet-gate` / `ratchet-reviewed-head` 在 CLI 完整实现后再迁移，避免空检查
   或虚假绿灯。
8. **单人仓库的 approval = 0。** GitHub 不允许自我 approve；required approval 0 是临时例外，
   有第二个人后必须改成 1。`reviewed-head` 仍然要求“审过的树 = 合入的树”。
9. **tag 创建未锁到 release bot。** 没有 App/PAT secret；tag ruleset 只禁 update。release-gate
   在 dispatch 路径上“先验证、再 build、最后创建 tag”，tag push 路径失败时删除 tag。
   这是 [gates.md](../gates.md#8-残余缺口不要假装没有) 记录的残余缺口。

## 影响

- 正面：bootstrap 可以在没有付费服务、没有云端机器、没有 secret 的前提下交付；每个“未实现”
  都有明确退出码和 upgrade path。
- 负面：`gate verify` 在适配器落地前不能返回 0；`init` 不能一键给新仓库生成完整 workflows；
  `docs/lessons/` → `docs/ledger/` 的迁移改变了 bootstrap 任务书里的路径，但符合 PRD。
- 风险：如果有人把 exit 5 当通过，或把 `candidate` 当 `promoted`，账本和门禁都会失去意义。
  防线是测试、lint 和 PR 模板里的负空间，不是文档提醒。

## 复查条件

- 第二个维护者加入 → 把 approval 改成 1，并补 `reviewed_by`。
- GitHub App/PAT 可用 → 把 tag creation 限制到 release bot，禁 update/delete，删除改为审计记录。
- GitHub 证据适配器落地 → 删除 ADR 第 4 条的临时行为，把 exit 5 只留给真实 API 错误。
- `init` 完整实现 → 删除第 5 条，按 PRD 的 standard preset 生成受管块。
