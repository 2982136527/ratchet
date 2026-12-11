# ADR-0004 — `Reviewed-head` 需要非作者的 GitHub approval

- 日期：2026-12-11
- 状态：accepted
- Owner：Captain（magpie调研团长），实现：MAGP-23
- 关联：SWO-105、[gates.md §4](../gates.md)、[adopt.md](../adopt.md)、
  [data-model.md §3](../data-model.md)

## 背景

`reviewed-head` 检查只读 PR body 里的 `Reviewed-head: <40hex>`。作者（或任何能编辑 body 的人）
可以自己写这一行，所以它只证明“有人声明审过这棵树”，不证明“有第二个人审过”。MAGP-22 的
#27/#28 就是这样签的：check 变绿，但复核人就是作者本人。

GitHub 不允许作者 approve 自己的 PR。因此**非作者 APPROVED review** 是平台替我们担保的身份
证明；body 里的字符串不是。一个可以自签的复核检查，只是仪式。

## 决策

`ratchet.yaml` 增加 `review.mode`：

- `approval`（`ratchet init --github` 的默认）：要求一条 `state=APPROVED`、reviewer ≠ PR 作者的
  review，且该 reviewer 的 review body 或 PR 评论里带 `Reviewed-head: <当前 head>`。
  作者在 PR body 里自签不满足这个条件，失败消息直接写“你在给自己的 PR 签字”。
- `self-signed`：保留 body 签名校验，用于只有一个写权限账号的仓库。工作流必须打印
  `::warning::`，说明这只能证明“审过的树 = 要合的树”，不能证明独立性。

配置缺失时按 `self-signed` 读取，避免老仓库升级后直接变红。新 `init --github` 能读协作者列表时
按写权限人数选：>1 写 `approval`，1 写 `self-signed` 并打印原因，读不到写 `approval`（安全默认）。
已存在的 `ratchet.yaml` 不被改写。

`doctor` 读取 `/repos/{owner}/{repo}/collaborators`，只有一个写权限账号时提示：当前仓库只能
`self-signed`，没有第二双眼睛，并给出修改 `review.mode` 的位置。

## 为什么不把 `review.mode` 和账本 `review_basis` 合并

两者记录的是不同事实：

- `review.mode` 管“人类复核是否可证明”，是 PR 门禁的属性；
- `review_basis` 管“这次晋升的证据是谁核对的”，是账本条目的属性。

`self-signed` 只说明人类独立性未被证明，不说明没有证据。agent 回读 sha / run / PR 是可核验的
事实，仍然记为 `review_basis: agent` + `verified_by`；`second-party` 在 `self-signed` 仓库不可用。

## 备选方案

1. **只保留 body 签名**：实现零成本，但它已经被证明可以自签；不解决本轮问题。
2. **只允许 `approval`**：单账号仓库无法合并任何 PR；会逼用户删除 required check 或伪造 body。
3. **依赖 ruleset 的 `required_approving_review_count`**：GitHub 同样禁止自我 approve，
   单账号仓库无法满足；而且 ruleset 只能证明“有人 approve”，不能证明 approve 的是当前 head。

## 后果

- 工作流增加 `pull_request_review` 与 `issue_comment` 触发；review 提交、编辑、驳回都会重跑。
- `approval` 模式需要 `pull-requests: read`（读 reviews）与 `issues: read`（读 PR 评论）。
- 新 push 后旧的 approval 不会自动失效，但它的签名 sha 与当前 head 不符，因此 check 仍会红；
  这是有意的：审的是 A，合的是 B 时必须重新签。
- 仓库自己的 `reviewed-head.yml` 使用 `self-signed` 并打印 warning；这是当前单人维护的真实状态，
  不假装有第二个 review。ADR-0001 的 `required_approving_review_count: 0` 例外继续有效。
- 账本：`self-signed` 仓库禁止 `second-party`，`agent` 与 `self` 保留；现有的 agent 记录不迁移。

## 迁移

已有仓库不需要改 `ratchet.yaml`：缺 `review` 时按 `self-signed` 运行，行为与升级前一致。
要启用可证明的复核：加一个写权限协作者，设 `review.mode: approval`，让非作者在 review body 或
PR 评论里写 `Reviewed-head: <当前 head>`。`ratchet doctor` 会同时检查协作者数量。

## 复核

Captain 在 SWO-105 裁决；端到端测试覆盖作者自签失败、非作者 approve + sha 通过、注释签名通过、
`self-signed` warning 与负空间三段。
