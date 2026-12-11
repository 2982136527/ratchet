# Code standards

> 这是**已晋升的硬规则**，不是候选池。候选与证据在 `docs/ledger/`；晋升/退役规则见
> `docs/ledger/README.md`。每条规则必须有：**规则、防的事故、怎么查、反例**。
> 没有检查方式的规则不配待在这里。
>
> 2026-12-11 bootstrap 例外：下面 15 条 founding rules 通过
> [ADR-0001](decisions/0001-bootstrap.md) 直接采纳，不等 3 个本地事件；之后新增/修改规则
> 必须走账本晋升门槛。规则 ID 稳定，跨仓库引用不随正文改写而变化。

## 规则索引

| ID | 规则 | 检查 |
| --- | --- | --- |
| R1 | 一个 PR 只做一个行为变更 | PR 模板 `Goal:` + reviewer |
| R2 | 修类不修样本：覆盖所有兄弟调用点 | `Siblings:` + `grep` |
| R3 | 测试必须先在旧代码上红 | PR `Ran:` 的红/绿输出 |
| R4 | main 不允许红着过夜 | `ci` required check + `red-main` issue |
| R5 | tag 只指向精确绿 SHA | `release-gate.yml` |
| R6 | 只合并被审过的 head | `reviewed-head.yml` + `--match-head-commit` |
| R7 | 报告负空间：跑了什么、破了什么、没试什么 | PR 模板必填 + workflow |
| R8 | 读取/解析/加锁失败 = unknown，不是空 | 守卫测试 + reviewer |
| R9 | 不可逆变更走 expand → migrate → contract | 迁移 review + dry run |
| R10 | 测试自己清理资源；时序测试留余量 | teardown review + 重复跑 |
| R11 | 不反转有主人的决定 | decision 链接 + reviewer |
| R12 | 高危改动必须有一个命名人类 | CODEOWNERS/人工签字 |
| R13 | agent 改动带归属和作用域 | commit trailer + PR `Agent:` |
| R14 | 规则变更也是变更 | `docs/decisions/` + owner 签字 |
| R15 | 依赖方向单向，cli 在边缘 | `scripts/lint-repo.ts` |

---

## R1. 一个 PR 只做一个行为变更

**规则.** 一个 PR 只做一个行为变更。重构、格式化、重命名、依赖升级分开；标题里出现“顺便”就拆。

**防的事故.** 修复和重构混在一起，回滚时只能一起回滚；发布说明说不清改了什么；reviewer 只能审一半。
magpie 的 `586f2bce` 一个 5,133 行的变更只有标题，事后无法复审。

**怎么查.** PR 模板的 `Goal:` 只能是一句；reviewer 看 `git diff --stat`，出现两个不相干的目录就要求拆。

**反例.** 一个 PR 同时改认证与重命名 14 个文件；回滚认证时把重命名也退了，3 小时才恢复。

## R2. 修类不修样本：覆盖所有兄弟调用点

**规则.** 修 bug 前先 `grep` 这个模式的所有调用点；PR body 列 `Siblings:`（全部命中 + 每个的处理）。
只修一个调用点必须说明为什么其他点不受影响；没有命中也要写 `0 hits`。

**防的事故.** 同一个 bug 在另一个入口再犯；用户第二天又报一次；多发一个版本。
magpie 的 #823 在 v0.1.909 / .912 / .919 修了三次；#834 在 v0.1.920 → .925 → .931 → .938
回来了四次，每轮只修截图里的那个 agent。

**怎么查.** PR 有 `Siblings:`；reviewer 用 `grep -rn` 复核；稳定模式写成守卫测试
（路由表、枚举、序列化字段、配置字段）。

**反例.** 只修 CLI 入口，没修 GUI 入口；同一个错误在另一个界面继续出现，隔天再修一次。

## R3. 测试必须先在旧代码上红

**规则.** 新增/修改的测试必须能在修复前的代码上失败。PR 的 `Ran:` 同时贴“修复前红”和
“修复后绿”；做不到就写清原因和替代的手工验证。

**防的事故.** “修复”没有复现问题；测试在旧代码上也绿，等于没测；bug 过两周回来。
magpie 10-05 的 v0.1.880 在 16:10:15Z 发布，它的 ubuntu 测试 16:10:46Z 才开始——
先发版，后跑测试。

**怎么查.** reviewer 看 `Ran:` 两段输出；可疑时本地 `git stash` 后跑测试；高风险 PR 在
merge-base 上补跑一次。

**反例.** 加了 `test_foo`，但在 main 上也绿；两周后同一 bug 再次出现。

## R4. main 不允许红着过夜

**规则.** main 上 required check 红了：停止合并，30 分钟内修或 revert；开 `red-main` issue，
写 owner、状态（fixing / accepted / fixed）、到期日。禁止把“same on main”当基线继续合。

**防的事故.** 红 main 变成常态；后面的 PR 在坏树上叠；发布时不知道哪次是绿的。
magpie 有 324 个标题带 “red on main” 的 open issue；10-05 的 v0.1.880 在测试开始前就发布了。

**怎么查.** `red-main` 存量 <3、半衰期 <2 天；CI 失败时自动开 issue；每日 tick 检查；
`accepted` 必须有 owner + 到期日。

**反例.** main 红了 3 天，期间合了 11 个 PR、发了 2 个版；最后发现是 flaky 掩盖的真 bug。

## R5. tag 只指向精确绿 SHA

**规则.** 发版只走 `release-gate`。被 tag 的 SHA 必须有 `ci` 的 `status=completed`、
`conclusion=success` 的 **push run**；cancelled 不是绿；“包含它的后续 commit 绿过”不是精确绿。
tag 前验证，tag push 后再验证一次。

**防的事故.** 在 cancelled run 上发版，用户下载到没测过的树。magpie 10-05 的 170 个 tag
只有 13 个（7.6%）在 tag commit 上全绿，130 个被下一次 push 取消；全量 6,118 个 tag 中
发布前被测过的只有 4.36%。

**怎么查.** `.github/workflows/release-gate.yml` 机械拒绝；`docs/gates.md` 的 ruleset；
`bun run lint` 检查 workflow 仍包含精确 SHA 查询。

**反例.** tag 在 `abc1234`；ci run 4 秒后被取消；release 已发布；Linux 崩溃；回滚 40 分钟。

## R6. 只合并被审过的 head

**规则.** 记录 `Reviewed-head: <40 位 sha>`；`reviewed-head` 是 required check；push 后必须重新审/更新。
`review.mode: approval` 时由非作者评审人在 review body 或 PR 评论写；`self-signed` 时作者写 PR body，
workflow 会打印独立性 warning；`agent-pair` 时由另一个线程执行 `ratchet review sign` 写
`Reviewed-head` + `Reviewed-by`，`ratchet merge` 只在两者都匹配当前 head 时合并。合并仍用
`--match-head-commit <sha>`，或等价的 merge queue。

**防的事故.** 审的是 A，合的是 B；approval 之后又 push 了没审的 commit；agent 把 review 当形式。
magpie 的 #974 在评审期间 push 后仍然合并，是上游 code-standards 自己记录的反例。

**怎么查.** `reviewed-head` 在每次 `synchronize` 时比对；branch ruleset 把它设为 required；
审计抽查 PR body 与 merge commit。
**独立复核靠身份校验，不靠字符串.** 晋升记录 `review_basis`：`second-party` 只有在 `promote --online`
由 GitHub 证明 PR 作者 ≠ 复核人、且复核人有 write/admin/maintain 权限或已 approve 时才算数；
`agent` 必须由受信 agent handle 复核并写清核对了哪些 sha/run/PR；否则只能记 `self`，active 规则会被
lint 报 `promotion.self_recorded`。填一个不同的名字不算第二人；`owners[].backup` 只用于退役时
`rejected`/`duplicate` 的复核登记。

**反例.** 在 `abc1234` 获批；作者 push `def5678`；直接合并；回归；reviewer 说“我以为合的是我审的那版”。

## R7. 报告负空间：跑了什么、破了什么、没试什么

**规则.** PR body 必须写三段：`Ran:`（精确命令 + 结果）、`Broke manually:`（手动改坏/点坏/
删掉了什么来验证失败路径）、`Not tried:`（没跑什么、为什么）。“没跑”是诚实，“没写”是隐瞒。

**防的事故.** “测过了”只等于 happy path；Windows/GUI/真账号没测；发布后才发现。
magpie 的 `586f2bce` 5,133 行只有标题；上游验收标准写明 “A check that wasn't run is listed
as not run, never left out”。

**怎么查.** PR 模板必填；`reviewed-head` workflow 检查三段存在且非空；reviewer 先看 `Not tried:`。

**反例.** PR body 写 “tested locally”；没写 Windows；Windows-only 崩溃在发布后出现。

## R8. 读取/解析/加锁失败 = unknown，不是空

**规则.** 读文件/配置/缓存、解析 JSON、拿锁失败时，返回明确的 unknown/error；不要强制成
空列表、0、false 或“没有数据”。UI 显示“未知/重试”，不要显示“空”。

**防的事故.** 权限错误看起来像“没有项目”；用户重建数据；缓存损坏被当成空；静默数据丢失。
本仓库的 `gate verify` 在拿不到 CI 证据时 exit 5，而不是 exit 0；config 解析失败拒绝启动，
不静默用默认值。fail closed 的退出码以 `docs/cli.md` §1.3 为准，规则文档不得自创码。

**怎么查.** 每个新 `catch` / `if err` 的返回值 review；守卫测试覆盖“失败 → unknown”；
日志区分“空”和“读失败”；tick 检查新增的默认值。

**反例.** config 读取失败返回 `{}`；CLI 以为没配置，静默用默认值；门禁放行了一个坏 SHA。

## R9. 不可逆变更走 expand → migrate → contract

**规则.** schema/API/数据/权限的破坏性变更分三步：先加新（expand），双写/回填/兼容读（migrate），
确认旧代码下线后再删旧（contract）。同一发布里不做破坏性步骤；迁移必须 dry run + 回滚计划。

**防的事故.** 迁移先删列，旧代码还在读；回滚代码回滚不了数据；用户数据丢失。这是“No way back”
类改动，必须有命名人类。

**怎么查.** 数据 owner review；`migrate --dry-run` 输出进 PR；feature flag/双写开关；
contract 步骤单独 PR；回滚演练记录。

**反例.** 同一个 release 里删了 column；回滚恢复了代码但没恢复数据；3 个客户受影响。

## R10. 测试自己清理资源；时序测试留余量

**规则.** 测试启动的进程、临时目录、端口、账号、容器，测试结束必须清理；不要用固定 `sleep`
当同步；用带 deadline 的轮询；并发/时序测试在隔离环境跑，失败要能复现。

**防的事故.** 泄漏的进程/端口让下一套测试 flaky；“flake”掩盖真实竞态；CI 越跑越慢。
magpie 的 #1524（TempDir 在测试结束后仍被写）就是隔离问题；测试隔离修了两次、每次漏一个包。

**怎么查.** teardown review；重复跑 20 次；flaky 测试进 quarantine 必须有 owner + 到期日，
不能永久 skip；CI 检查残留进程/端口。

**反例.** 一个 flaky 测试被当成测试问题压了三周，实际是限流缺口；用户遇到 429。

## R11. 不反转有主人的决定

**规则.** 代码/注释/文档里看出是刻意为之的选择（守卫、光标行为、API 形状、默认值），先找
decision 记录和 owner；不要以“清理”“简化”“看起来没用”为由删掉。要改，走 owner 的决策。

**防的事故.** agent 把守卫当死代码删了；产品决定被反转；可访问性/安全补丁被“优化”掉。
magpie 的 code-standards 明确写 “Don't reverse deliberate decisions”，并点名 #820（未保存编辑
保护）与 #921（可点击控件显示手形光标）。

**怎么查.** `docs/decisions/` 链接；reviewer 问“为什么这里有个 guard？”；删除守卫必须引用 decision。

**反例.** 删掉滚动守卫；维护者当初为可访问性加的；一周后用户报键盘无法滚动；revert。

## R12. 高危改动必须有一个命名人类

**规则.** 碰 workflow、密钥、认证、权限、依赖、发布脚本、删除/导出用户数据的改动，必须有
一个命名的人类 reviewer 在最后一次 push 后 approve；agent 不能单独合并；打 `risk:high` 标签。

**防的事故.** 供应链/认证改动由 agent 合并；影响所有用户；审计时找不到人。本仓库目前是
单人维护，这一条尤其意味着：**agent 不要自行改 `.github/workflows/**` 或 ruleset。**

**怎么查.** CODEOWNERS + branch protection 要求 code owner review；`risk:high` 触发额外 reviewer；
merge queue 不绕过；审计抽查高危 PR 的人审记录。

**反例.** agent 升级了一个 transitive dep；postinstall 脚本偷 env；没有人类看过；影响全部 CI。

## R13. agent 改动带归属和作用域

**规则.** agent 写的 commit 带 `Co-authored-by:` trailer；PR body 的 `Agent:` 写工具/模型/线程 id；
agent 在 PR 里写清“改了什么、没碰什么”。人不要冒充 agent，agent 不要冒充人。

**防的事故.** 审计分不清人/agent；坏改动追不到会话和提示词；合规/CODEOWNERS 假设身份有意义。
magpie 抽样 20 个 commit，18 个没有归属 trailer，只能靠账本与 PR 记录追。

**怎么查.** `git log --format='%b' | grep 'Co-authored-by'`；PR 模板 `Agent:` 必填；审计抽查；
bot 账号权限最小化。

**反例.** commit author 写成人类，实际是 agent；没有会话日志；无法复现。

## R14. 规则变更也是变更

**规则.** 新增/修改/删除一条规则，必须有 `docs/decisions/NNNN-*.md`：日期、owner、证据、
反对意见、到期日。规则 PR 要 rule owner 签字；不允许在聊天里定规则，不允许静默编辑。

**防的事故.** 规则越堆越多、互相冲突、没人知道为什么；规则与架构脱节；账本变成官僚层。
magpie 的 `reviewed-through` 停在 10-13，内容却写到 12-10；34 条 “Moved” 对 28 条规则，
是缺出口的迹象。2026-11-30 的整理还删掉了 11-14 “14 个 tag 无绿跑”的具体后果。

**怎么查.** `docs/code-standards.md` 只接受带 decision 链接的 PR；季度审计每条规则有
owner/check/review 日期；季度报告晋升/退役/合并四个数。

**反例.** 一条规则在聊天里定的；两个仓库照做；4 个月后没人能解释；删除时已经产生 3 次误报。

## R15. 依赖方向单向，cli 在边缘

**规则.** `src/cli` 是唯一允许做多模块编排的层；域模块（gate/ledger/config）保持纯输入输出，
不反向导入 cli，不互相缠绕。允许的边：`cli → {config, gate, ledger, tick}`、`tick → ledger`。
新增边先改 `docs/architecture.md`，再加检查。

**防的事故.** 循环依赖让构建/测试顺序不可解释；改一个 CLI 参数导致 gate 判定变化；域逻辑
被 I/O 和配置绑死，无法单测。本仓库的 `scripts/lint-repo.ts` 检查无环和“只有 cli 能导入 cli”。

**怎么查.** `bun run lint` 的 import graph 检查；reviewer 看新增 import；新模块先画进架构图。

**反例.** `gate` 导入 `cli/args` 来复用参数类型；改 CLI 默认值后，gate 在测试里行为变了。
