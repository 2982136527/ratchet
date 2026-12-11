# ADR-0005 — 多写者共用一个账本（crew mode）的数据模型

- 日期：2026-12-11
- 状态：accepted（D1 / D2 / D5 由 MAGP-22 实现；D3 / D4 由 MAGP-23 实现）
- Owner：Captain（magpie调研团长）
- 决策原文：`handoffs/ratchet-v0.2-crew-design.md`（Captain scope）
- 关联：SWO-109（母 issue）、SWO-110（A：D1/D2/D5）、SWO-111（B：D3/D4）、
  [data-model.md §4.3.1](../data-model.md)、[cli.md](../cli.md)、[gates.md §3](../gates.md)

## 背景

v0.1 假设一个写者。几个 agent 加至少一个人共用同一个仓库时，四件事同时坏掉：

1. **ID 撞车。** 两个写者各自数到 `L-merge-0003`，合并后两条不同的事件共用一个 ID，
   `rule.entry_ids`、审计历史全部变歧义。
2. **预算漂移。** 每个 PR 都在分片预算内，合并结果超了；本地检查通过所以没人发现。
3. **证据归属。** 五个 agent 都写 `verified_by`，无法分辨谁说的、是不是作者自己。
4. **tick 抢跑。** 两台机器跑同一个窗口，产出重叠的候选集。

## 决策

### D1 条目 ID 内容寻址（本 ADR 已实现）

`L-<shard 第一段>-<sha256(class_key + ":" + first_evidence_id)[0:12]>`。同一事件在任何机器上
算出同一个 ID，重复写入是 no-op；人写条目可加可读后缀。v0.1 的 `L-<shard>-<4 位>` 永久合法，
`ledger lint` 报 `data.legacy_ids` 计数。

拒绝的方案：在 `index.yaml` 里放中心计数器。它让每个写者串行通过一个文件，把合并变成锁。

### D2 预算在合并之后判定（本 ADR 已实现）

PR 里的 `ledger lint` 保留快速结论；权威检查是 `main` 上的 `ratchet ledger lint --budget --strict`
（`ci` 的 `budget` job，只在 push 到 main 时跑）。超预算在 main 上是红，不是 warning，消息点名
分片、超出量，并给出拆到 `shards/<name>-2.yaml` 的做法。任何本地检查都看不到兄弟 PR，
只有合并后的检查能看见。

### D3 每次写入署作者，agent 要登记（MAGP-23 实现）

`docs/ledger/agents.yaml` 登记所有可写账本的自动化身份；条目记 `author_agent`；未登记的 agent、
agent 给自己写 `verified_by`、`review_basis: second-party` 都要各自报错。实现：`init --crew`
写登记表与 CODEOWNERS；`ledger add --author-agent` 写条目字段；lint 用独立错误码
`agent.unregistered` / `agent.self_review` / `agent.dual_role` / `agent.invalid` / `agent.duplicate`。

### D4 证明是指针（MAGP-23 实现）

每次写账本就是一次 git commit，commit sha 就是证明；条目事后记 `attested_at_commit`，
`ratchet ledger verify` 重算证据是否仍存在、提交是否是默认分支祖先、提交作者是否与条目作者一致。
v0.2 不引入密码学签名。实现：`attested_at_commit` 缺失是 warning（`--strict` 下 exit 4），格式错是
`attestation.invalid`；verify 的错误码见 [data-model.md §10.2](../data-model.md)。

### D5 tick 跨机器幂等（本 ADR 已实现）

候选按 `(source, event_id)` 去重；`tick_id` 由窗口推导，不含运行时刻。两台机器跑同一窗口写出
**字节级一致**的文件，git 合并时是 identical content。为此持久化报告里不再有
`started_at` / `finished_at` / `duration`：这些是运行时刻，不是这次 tick 的结论。

## 迁移

- 既有条目、`archive/<id>.yaml`、`rule.entry_ids` 都不用动：旧 ID 合法，改名会打断所有引用。
- 新写入（tick 候选与 `ledger add`）默认用内容寻址；显式 `--id` 仍然可以写旧形式或带 slug 的新形式。
- `verify` 里读 v0.1 账本时，`data.legacy_ids` 给仓库一个可见的迁移债务数字，而不是一片红。

## 后果

- 好：两个写者的 PR 不再撞 ID；合并冲突只可能是同一文件的文本冲突，不再有"两条不同事件同一个 ID"。
- 好：预算在合并后仍然可证，`main` 变红就说明有人要拆分片。
- 差：**`L-<shard>-<12 hex>` 不能靠人读出来源**，所以要靠 `class_key` 与 evidence 看内容；
  人写条目建议加 slug 后缀。
- 差：`--budget` 只是预算子集，schema 错误仍然只在完整 `ledger lint` 里出现；两个都要跑。

## 残余风险

- 两台机器对同一事件的 `first_evidence_id` 若有分歧（例如一台多看到一条证据），ID 会不同 →
  合并后是两条而不是一条。扫描器的证据顺序由代码决定，所以当前实现一致；新的 scanner 必须保持
  "主事件固定在第一项"。
- `ledger verify` 依赖 GitHub API 可读；没有 token 或 401/403 时 fail closed（exit 5），不能当成通过。
- `attested_at_commit` 允许后补，所以它证明的是"这条写入在某个 commit 里"，不是"写入时就写了指针"；
  force-push 掉该 commit 会让 verify 报 `verify.attestation_not_ancestor` 或 `verify.attestation_missing`。
