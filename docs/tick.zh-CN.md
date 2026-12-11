# Tick：把候选变成可跟踪的工作项

`ratchet tick run` 扫描窗口、把候选教训写进账本，并且从不晋升。`--issues` 补上缺失的跟踪面：
每条候选开一个 GitHub issue；候选被晋升或退役时，对应的 issue 会带结局关闭。

扫描本身仍是确定性的。issue 是外部副作用，不是账本事实的一部分；账本条目和审计事件先写。

## 运行

```bash
ratchet tick run --since 2026-12-01T00:00:00Z --dry-run   # 只检查；不写文件、不开 issue
ratchet tick run --since 2026-12-01T00:00:00Z --issues     # 写候选并同步 issue
```

`--issues` 在本地/非 TTY 默认关闭，在定时 workflow（`.github/workflows/ratchet-tick.yml`）里开启。
`--dry-run` 即使带 `--issues` 也不会调用 issue API。workflow 用 `GITHUB_TOKEN` 时依赖仓库的
`issues: write` 权限；配置了 `RATCHET_BOT_TOKEN` 时用该 secret。写入成功后，定时 workflow 会重建
`docs/studio`，并和账本一起提交，保证 `studio-drift` 保持绿色。定时 workflow 的 PR 第一行写
`Agent: ratchet-tick workflow / thread TICK-1`。`TICK-1` 是定时 tick 的保留作者代号，不是某个 agent 线程；
它的作用是让复核线程的 `Reviewed-by` 能被证明不同。

## issue 里有什么

每条新候选生成一个 issue，标题是候选 `statement`。正文包含：

- 去重标记 `<!-- ratchet:candidate:<entry-id> -->`；
- 账本保存的证据行：commit SHA、pull request、check run、release、文件或命令；
- 命中的 scanner（`S1`–`S4`）、class key、severity，以及为什么值得修；
- 标签决定，包括因仓库没有对应标签而跳过的标签。

账本 entry id 是权威键。同一候选再次被看到时，tick 不会开第二个 issue。如果人手动关闭了 issue
而账本仍是候选，tick 不会自动重开，人的决定优先。

## 去重与关闭

标记就是去重键。tick 会列出 open 和 closed 的 issue，解析标记；只有该 entry id 没有标记时才创建。

entry 不再是候选时，带标记的 issue 会被评论并关闭：

- `promoted`：评论写出 rule id；
- `retired`：评论写出退役原因；
- 账本里找不到 entry：评论说明它已不存在。

issue 同步部分失败后重跑是安全的：已有标记直接复用，缺失的补建。tick 先写账本候选再调用 issue
API，所以同步失败可能留下“有候选、无 issue”的状态；带 `--issues` 重跑即可补建。

## 标签

| 标签 | 何时 |
| --- | --- |
| `ratchet:candidate` | 每条候选 issue |
| `P0` | 账本 severity `S1` |
| `P1` | 账本 severity `S2` |
| `P2` | 账本 severity `S3` |

`S1`–`S3` 是账本的晋升/排序严重度，不是对用户影响的承诺。`P0`–`P2` 只是 triage 便利；
正文始终保留原始 severity。

仓库没有某个标签时，tick 会不带该标签创建 issue，打印 warning 并写进
`data.issues.skipped_labels`；它不会自动创建标签。一次性创建：

```bash
gh label create ratchet:candidate --color 1f6feb
gh label create P0 --color d1242f
gh label create P1 --color d29922
gh label create P2 --color 6e7781
```

## Token 与权限

issue API 需要 `issues:write`；读 issue 列表和标签需要 `issues:read`。fine-grained token 两者都要；
classic token 需要 `repo` scope（public 仓库可以是 `public_repo`）。

`ratchet doctor` 增加 `token.issues`：

- classic token 的 `X-OAuth-Scopes` 含 `repo`/`public_repo` → `ok`；
- classic token 缺该 scope，或 fine-grained token 不在响应头暴露 scope（没有写探针无法证明）→ `warn`；
- token 被拒或网络失败 → `error`。

真正的强制点在运行时：没有 token 时 `--issues` 在写任何东西之前 exit **5**。GitHub 在第一次写时
返回 401/403，命令 exit **5**，点名 issue API 并给出修法。缺标签永远不算失败。

## 失败行为

| 情况 | Exit | 错误码 |
| --- | --- | --- |
| 写之前缺 token | 5 | `tick.issues_token_missing` |
| token 无法放进 HTTP 头 | 5 | `tick.issues_token_invalid` |
| 同步时 token 被拒 | 5 | `tick.issues_auth` |
| token 无权访问/写 issue | 5 | `tick.issues_forbidden` |
| issue API 网络失败 | 5 | `tick.issues_network` |
| issue API 预算耗尽 | 5 | `tick.issues_budget` |
| 仓库/issue 不存在 | 5 | `tick.issues_not_found` |
| issue API 返回意外状态 | 5 | `tick.issues_api` |

人类摘要增加 `ISSUES N created, M closed`；JSON 结果增加 `data.issues`（`status`、计数、跳过标签、
warning、每条 created/closed entry 的 issue 编号）。同步失败同时写进 `data.issue_error` 和 `errors[]`。

## 测试

`test/tick.test.ts` 证明两个候选开两个 issue、重复跑不重复开；`test/tick-issues.test.ts` 用假 HTTP
GitHub 验证标记、证据、标签、缺标签降级，以及晋升后自动关闭。测试不调用真实 GitHub 仓库，CI 不需要
provider 或真实的 issue 写权限。
