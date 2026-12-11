# Crew 执行循环（v0.5）

> 本文讲 v0.5 的 `ratchet crew` 执行层；它基于的 v0.2 共享账本 crew mode（`init --crew`、`agents.yaml`、`CODEOWNERS`）是另一个功能，见 [crew-mode.zh-CN.md](crew-mode.zh-CN.md)。

v0.2 的 crew mode 让多个写者共用同一本账本。v0.5 在此基础上补上执行层：拆分任务、认领文件作用域、在独立 worktree 中工作、记录实际运行过的命令，并在进入常规复核与合并门禁前验证精确 head。

这仍然完全基于 git，不引入服务器、调度器、数据库或托管队列。

## 命令

```bash
ratchet crew plan demo \
  --title "Add the lease model" \
  --done "bun test test/crew-lease.test.ts" \
  --done "bunx tsc --noEmit" \
  --scope "src/crew/**" \
  --scope "test/crew-*.test.ts" \
  --out-of-scope "do not touch the review commands"

ratchet crew claim demo --owner MAGP-22
ratchet crew verify demo
ratchet crew release demo --owner MAGP-22
ratchet crew status
```

`plan` 会写出 `docs/crew/tasks/<id>.yaml`，其中包含 `done_when`、`scope`、`out_of_scope` 和 `depends_on`。
`claim` 会为每个作用域获取一份租约（lease），创建 `crew/<id>` 分支与同级目录 worktree，并在**该 worktree 内**写出 `docs/crew/runs/<id>.yaml` 运行记录骨架。`.git/ratchet/crew/` 下的本地认领记录让 `verify` 能定位 worktree，不必重复传入 `--worktree`。

## 租约（Leases）

每条租约存放在 `refs/ratchet/lease/<scope-hash>`，包含 scope、task、owner、generation 和过期时间（expiry）。获取租约通过 `git update-ref` 的 compare-and-swap 完成；其他任务持有未过期租约时，原有租约胜出；同一 owner 与同一 task 可以续租并把 generation 加一。已过期的租约可以接管，并将代数加一（`generation + 1`）。两个作用域在字面路径前缀重叠时发生冲突，因此 `src/crew/**` 和 `src/crew/lease.ts` 不能同时由不同任务持有。

本批次中租约只保存在当前本地克隆内。跨机器租约需要额外的 push/fetch 协议，这里并未实现。没有租约时也仍然可以改文件；租约只阻止第二个 worker **认领**同一作用域，无法阻止恶意进程直接编辑文件。

## 证据（Evidence）

默认情况下，`verify` 会在 worker 的 worktree 中重放每条 `done_when` 命令，并在 run 文件中记录每条命令、退出码、耗时、stdout/stderr 尾部输出、时间以及精确 head。任一命令失败都会写入一份失败的 run 记录并退出 `4`，不会静默通过。

`--no-run` 是唯一的纯证据路径。它要求存在一条所有命令均已通过（green）且记录的 head 等于当前 head 的 run，然后将该 run 标记为 `verified: evidence-only`。它用于审计已记录的运行，不用于跳过验证。

验证完成后，worker 开出 PR；Captain 复核记录的证据与 diff，随后适用常规的 `ratchet review sign` / `ratchet merge` 规则。只有在复核完成后才能自动合并；`crew` 从不绕过复核或门禁检查。

## 当前限制

- 租约 ref 仅保存在本地，不会推送到远端。
- `done_when` 通过 `bash -lc` 执行；本批次暂不覆盖 Windows shell。
- `crew plan` 在传入 `--issue` 时只记录 GitHub issue 编号，不会创建 issue。
- 规则晋升与账本变更仍然是独立命令；`crew` 只写入 task 与 run 文件。
