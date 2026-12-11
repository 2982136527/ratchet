# AGENTS.md — Ratchet 的路由

本文件**只做路由，不是规则书**。它告诉你：先读什么、改哪里、跑什么、什么时候停。
预算是 <200 行、<8KB；不要用 at-import 把其他文件展开进来。需要哪个文件就显式打开哪个文件；
一次只开一个分片，改动碰到哪条教训再读那个分片。

本文件由规则 owner 维护。agent 不要直接改；要改走 PR。

## 0. 四条硬门禁（唯一适用于所有改动的规则）

1. **不直接 push `main`。** 所有改动走 PR；main ruleset 会拒绝直推和强推。
2. **不合并未验证的 head。** required checks 必须在当前 head 上绿，且 PR body 的
   `Reviewed-head:` 等于当前 head 的完整 SHA。push 之后旧值失效，重新审或重新填。
3. **不手工打 tag。** 发版只走 `release-gate` 的 `workflow_dispatch`：先验证精确 SHA 上有
   `completed / success` 的 `ci` push run，再 build，最后创建 tag。tag 创建前/后的谓词见
   `docs/gates.md`。
4. **不把密钥、token、生产凭据放进 prompt、日志、PR、测试夹具或示例。**
   不确定是不是密钥，就当作是。

门禁挡住你时，修原因；不要在聊天里要例外。例外写进 `docs/decisions/`，有 owner 和到期日。

## 1. 先读什么

每次都读：本文件 + 任务对应的**一个**分片。

| 你要做的事 | 先读 | 合并前跑 |
| --- | --- | --- |
| 改 CLI / 命令面 | `docs/architecture.md` + `docs/cli.md` + `src/cli/` | `bun test` + 手工跑命令 |
| 改 gate | `docs/gates.md` + `docs/ledger/shards/release.yaml` | `make check` + 至少一个负例 |
| 改 ledger / schema | `docs/data-model.md` + `docs/ledger/README.md` | `bun run lint` + 条目字段检查 |
| 改 tick | `docs/architecture.md` + `docs/prd-v0.1.md` §5.3 | `bun test` + 水位线用例 |
| 改 workflow / ruleset | `docs/gates.md` + `SECURITY.md` | 负例 + 命名人类 reviewer（R12） |
| 加/改规则 | `docs/code-standards.md` + `docs/decisions/` | 规则 owner 签字 |
| 加依赖 | 运行时依赖目前为 0；YAML 用 Bun 内置 | 停下来问人（R12） |

加载规则：

- 分片没有 `Verification` 段：先读代码和现有测试，在同一个 PR 补上，不要靠猜。
- 两个分片冲突：停下来开 `rule-conflict` issue；不要静默选一个。
- 超过 24KB 或 450 行：先报告“账本超预算”，不要继续加载更多文件。

## 2. 命令

```bash
bun install          # 会跑 postinstall，把 bin 链到 node_modules/.bin
bun run build        # 产出 dist/ratchet（Bun 单文件二进制）
bun run build:npm    # 产出 npm/dist/ratchet.js（Node bundle）
bun run pack:npm     # 生成 ratchet-dev-cli-<version>.tgz（不发布）
bun test             # 5 个最小测试
bun run lint         # tsc --noEmit + 仓库不变量
make check           # lint + build + test（与 CI 的 ci job 相同）
bunx ratchet --help  # 本地 CLI

bunx ratchet init --repo owner/name --owner-handle <handle> --dry-run
bunx ratchet gate verify --sha <40hex>
```

`gate verify` 的退出码是契约：`0` 绿、`2` 用法、`3` 配置、`4` 策略不满足、`5` 外部证据拿不到、
`6` 冲突。证据适配器已接（token 读 `RATCHET_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN`）；没有 token、
读不到或读不全证据才是 exit 5；**不要当通过**。

## 3. 仓库地图

| 路径 | 内容 |
| --- | --- |
| `src/cli/` | 参数、help、`init`、`gate verify`、错误与 JSON 输出；唯一边缘层 |
| `src/config/` | `ratchet.yaml` 的 schema/加载/校验；`Bun.YAML`；git 适配 |
| `src/gate/` | 纯判定：完整 SHA → commit → main 祖先 → 精确 CI 证据 |
| `src/ledger/` | 水位线类型与回归判断 |
| `src/tick/` | 确定性信号 S1-S4 与窗口规划；没有调度器、没有模型 |
| `ratchet.yaml` | 仓库配置；未知键会被拒绝 |
| `docs/ledger/` | YAML 账本：index、shards、rules、guards、state |
| `docs/code-standards.md` | 15 条 founding rules；每条带防的事故与检查方式 |
| `docs/gates.md` | ruleset、workflow、负例、残余缺口 |
| `.github/workflows/` | `ci`、`reviewed-head`、`release-gate`、`publish-npm`、`readme-pair`、`ratchet-tick` |
| `scripts/` | `link-self.ts`、`lint-repo.ts`、`build-npm.ts`、`check-npm-tarball.ts` |

依赖方向：`cli → {config, gate, ledger, tick}`；`tick → ledger`；其余模块不互相导入。
不允许环；除 `cli` 外任何模块不得导入 `cli`。`bun run lint` 会拦。

## 4. 改代码之前

- 用一句话写清目标，再用一句话写清回滚方式；写不出就说明改动太大，拆。
- 先找兄弟调用点：`grep -rn '<pattern>' src test docs`，把结果列进 PR 的 `Siblings:`。
  只修一个调用点不算修（R2）。
- 先写会失败的测试，或记录“为什么写不了测试 + 用什么手工检查替代”（R3）。
- 失败路径要真的走一遍：删掉配置、改坏 SHA、断网、让 command 返回非零。
  “没有失败路径”通常意味着没测失败路径。
- 碰 workflow、密钥、认证、依赖、发布脚本、删除数据的改动：停下来找命名人类（R12）。

## 5. 开 PR 之前

- 一个 PR 一个目标；两个目标就拆（R1）。
- PR body 用模板，必须有：
  - `Goal:` 一句话
  - `Done when:` 可观察的验收条件
  - `Siblings:` `grep` 命中与处理；没有写 `0 hits`
  - `Ran:` 精确命令 + 结果；修复类同时贴修复前红/修复后绿
  - `Broke manually:` 你手动改坏/点坏/删掉了什么
  - `Not tried:` 没跑什么、为什么
  - `Risk:` low / medium / high + 影响面
  - `Agent:` 工具/模型/线程 id；人写 `human`
  - `Reviewed-head:` 40 位 SHA，等于当前 head
- 没跑的检查写 `not run`，不要省略（R7）。
- diff 保持可审：不要顺手格式化、不要无关重命名。
- 改用户可见行为：同时改 `README.md` 和 `README.zh-CN.md`；`readme-pair` 会拦。

## 6. 合并与发布

- required checks（`ci`、`reviewed-head`、`readme-pair`）在当前 head 上绿；cancelled 不是绿。
- 合并走 `gh pr merge --match-head-commit <Reviewed-head>`，或等价的 merge queue。
- 发布只走 `release-gate`：输入完整 SHA 与 `vX.Y.Z`，先 `dry_run=true`；确认后再创建 tag。
  拒绝时不要重打 tag；修前进或 revert，把拒绝记录进 release issue。
- 发布后验证 `dist/ratchet --help` 在 tag 树上能跑；把 run 链接贴进 release issue。

## 7. 学习闭环

- tick 只做确定性扫描 S1-S4（revert、重复修复、red-on-main、发布后 24h 内 fix release），
  **不调用模型，不做 S5**；只写候选，不改规则、不改 workflow、不合并自己的 PR。
- 作者只能加 `candidate` 条目，必须带日期 + 证据（PR/issue/SHA/tag）+ 具体代价；
  不要自己标 `promoted`。
- 同一类失败第二次出现：把证据加到已有条目，不要新建重复条目（R14）。
- 晋升需要 3 个独立日期、或 1 个 S1；有 check；晋升必须写真实复核来源（`review_basis`: second-party / agent / self），只有 second-party 写 `reviewed_by`。
- 规则挡住合法改动：开 `rule-conflict` issue，带证据；不要静默忽略，也不要在聊天里解决。

## 8. 什么时候停下来问人

- 产品行为、UX 取舍、公开 API 破坏、定价、权限。
- 不可逆的数据变更、删除、没有 dry run 的迁移。
- 密钥、凭据、认证流程、供应链、新依赖。
- 一次发布内回滚不了的东西。
- 你用证据解决不了的规则冲突。

## 9. 东西在哪

| 问题 | 去哪 |
| --- | --- |
| 为什么这样分层？ | `docs/architecture.md` |
| 门禁到底拦什么？ | `docs/gates.md` |
| 命令/退出码/JSON 契约？ | `docs/cli.md` |
| 账本字段怎么填？ | `docs/data-model.md` + `docs/ledger/README.md` |
| npm 怎么发？ | `docs/npm-publish.md` |
| 这个取舍谁定的？ | `docs/decisions/` |
| 安全怎么报？ | `SECURITY.md` |

## 10. 给 agent 的最后一句话

先读，再改；先红，再绿；一个目标，一个 PR；没跑就说没跑；门禁挡你就修原因。
不要用“我检查过了”代替命令输出。
