# ADR-0007：agent-pair 复核与合并

- 状态：accepted
- 日期：2026-12-11
- owner：Captain magpie
- 到期：2027-03-31（复核是否仍只有一个写权限账号，以及 agent-pair 是否被滥用）

## 背景

`approval` 需要第二个有写权限的人类账号，`self-signed` 只证明“作者声称审过”。本仓库当前只有
一个维护账号，但同一 Captain 下会并行运行多个 agent 线程。需要一个介于两者之间的模式：允许
另一个 agent 线程复核并签名，同时不把它伪装成第二个人类。

## 决定

1. `review.mode` 增加 `agent-pair`。它不是 `init` 的默认值，必须显式写入 `ratchet.yaml`。
2. PR body 必须有一行可解析的作者线程：`Agent: ... thread <CODE>`（或 `Thread: ... <CODE>`）。
   线程号格式为 `[A-Z][A-Z0-9]*-[0-9]{1,6}`。
3. 复核线程运行 `ratchet review sign --pr <n> --head <40hex> --by <thread> --ran "<commands>"`。
   命令只在 PR 打开、head 精确匹配、除 `reviewed-head` 外的 check 全绿、`--by` 与作者线程不同
   时写回 `Reviewed-head`、`Reviewed-by` 和 `## Ran`。
4. `ratchet merge <pr>` 重新读取 PR 和 checks，只在五项条件都成立时调用
   `gh pr merge --squash --match-head-commit <head>`：
   - PR 打开且 base 是默认分支；
   - 当前 head 的所有 check（含 `reviewed-head`）都绿；
   - `Reviewed-head` 等于当前 head；
   - `Reviewed-by` 存在、是线程号、且不等于作者线程；
   - `## Ran` 非空。
5. GitHub 的 `reviewed-head` workflow 也执行第 2-4 项（head / reviewer / Ran），并打印
   `::warning title=review.mode agent-pair::`，明确“证明的是第二个线程，不是第二个人”。
6. 账本晋升仍只写 `review_basis: agent` + `verified_by: <thread> + 具体检查内容`；禁止把
   agent-pair 写成 `second-party`，也不写 `reviewed_by`。Studio 继续显示 amber。

## 代价与边界

- `Reviewed-by` 在 PR body 里，作者技术上可以自己改。这个模式不提供密码学独立性，只提供
  **可审计的线程声明**；真正的第二人证明仍然需要 `approval`。
- `ratchet merge` 依赖 `gh` 的认证和分支保护；`gh` 不可用或权限不足时 exit 5，不降级为通过。
- 任何 push 都会换 head，旧签名失效；必须重新 `review sign`。

## 验证

- `test/review-policy.test.ts`：body 解析、五类合并条件、签名条件。
- `test/review-command.test.ts`：假 client 验证签名写回、拒绝同作者/旧 head/红 check、merge 传精确 head。
- `test/reviewed-head.test.ts`：静态渲染 workflow，在真实 shell 中跑 agent-pair 正例与负例。
