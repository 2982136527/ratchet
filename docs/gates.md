# Gates

> 这是 bootstrap 实际建成的门禁，不是目标规格。目标规格见
> [prd-v0.1 §6](prd-v0.1.md) 与 [cli.md §4](cli.md#4-ratchet-gate-verify)。
> 所有平台设置都用 `gh api` 建过；下面的 ID 与命令可复核。

## 1. 三种「绿」

| 谓词 | 定义 | 用途 |
| --- | --- | --- |
| required-check 绿 | GitHub 认为 required checks 通过（skipped/neutral 也算） | 合并门禁 |
| release-green | 指定 workflow 在**精确 SHA** 上有 `status=completed`、`conclusion=success` 的 **push** run | 发布门禁 |
| tree-green | 该 SHA 的树能构建并启动 | 发布后的第二道 |

三者不能互相折算。PR 上的绿只证明审过的树；main 上的 push 绿才证明要发布的 commit。
cancelled / skipped / neutral / timed_out / action_required / stale / startup_failure 都不是绿。

## 2. 已建成的 ruleset

| 名称 | ID | 目标 | 规则 |
| --- | --- | --- | --- |
| `main-protection` | `29224307` | `~DEFAULT_BRANCH` | 禁删除、禁强推、必须 PR、required checks `ci` + `reviewed-head` + `readme-pair`、分支必须最新、review thread 必须解决 |
| `tags-immutable` | `29224323` | `refs/tags/v*` | 禁止 update（tag 不可移动） |

复核：

```bash
gh api repos/2982136527/ratchet/rulesets --jq '.[] | {id,name,target}'
gh api repos/2982136527/ratchet/rulesets/29224307 --jq '{rules:[.rules[].type]}'
gh api repos/2982136527/ratchet/rulesets/29224323 --jq '{rules:[.rules[].type]}'
```

已知取舍：

- `required_approving_review_count` 是 **0**，因为当前是单人仓库，GitHub 不允许自我 approve。
  这是 [ADR-0001](decisions/0001-bootstrap.md) 记录的临时例外；有第二个人后必须改成 1。
- `tags-immutable` 只禁 update，不禁 creation/deletion。原因见 §5 残余缺口。
- required checks 是 bootstrap 的 `ci` / `reviewed-head` / `readme-pair`，不是 PRD 目标里的
  `ratchet-gate` / `ratchet-reviewed-head`。迁移时先让新 workflow 跑起来，再替换 required checks，
  不要同时改两边。

## 3. `ci`

`.github/workflows/ci.yml`，名称 `ci`：

- 触发：`pull_request` 与 `push` 到 `main`。
- 步骤：`bun install --frozen-lockfile` → `bun run lint` → `bun run build` → `bun test`。
- `concurrency.cancel-in-progress` 只对非 main 生效；main 的 run 不被下一次 push 取消。
  **cancelled 不是绿**，这是 10-05 的直接教训（见 [L-release-0002](ledger/shards/release.yaml)）。
- **`budget`**（`push` 到 `main` 时才跑）：`bun src/cli/index.ts ledger lint --budget --strict`。
  PR 里的 `ledger lint` 只给快速结论；两个各自的 PR 都合法、合并后分片超预算的情况只有这条能看见
  （ADR-0005 D2）。超预算 = 红，消息点名分片、超出量，并给出把条目拆到 `shards/<name>-2.yaml` 的做法。
- 另有 `cross-build`（五个目标）与 `windows-smoke`。`windows-smoke` 在 `windows-latest` 上构建
  `ratchet-windows-x64.exe`、跑 `--version`、在临时仓库 `ratchet init`，并对已知绿 SHA
  `0390ef5…` 跑 `gate verify` 断言 exit 0。它是**观察项，不在 required checks 里**：先收集真机
  证据，等它稳定后再讨论是否提升为 required。
- `ci` 里还有 npm 打包冒烟：`npm pack ./npm`（prepack 跑 `bun scripts/build-npm.ts`）、在
  `/npm-prefix` 全局安装 tarball，然后在 Node 下跑 `--version`、`init --github`、
  `doctor --offline`，并断言无 token 的 `gate verify` exit 5。registry 尚未发布（`@ratchet-dev/cli`）。
- 另有 `doctor`（**观察项，不在 required checks 里**）：跑 `bun src/cli/index.ts doctor --offline`。
  本仓库早于 `init --github`（用 `release-gate.yml` / `reviewed-head.yml`，没有定时 tick），
  doctor 会对三个生成文件报 policy error（exit 4）；job 把这个已知缺口转成 warning，其余退出码
  （配置 3、内部 1）照常失败。等仓库改用生成物命名后，这段 wrapper 应当删掉，让 doctor 成为硬检查。

## 4. `reviewed-head`

`.github/workflows/reviewed-head.yml`，名称 `reviewed-head`。行为由 `ratchet.yaml` 的
`review.mode` 决定；设计理由见 [ADR-0004](decisions/0004-reviewed-head-approval.md)。

- 触发：PR 的 `opened`、`edited`、`reopened`、`synchronize`、`ready_for_review`，
  review 的 `submitted`、`edited`、`dismissed`，以及 PR 评论的 `created`、`edited`。
- `approval`（`init --github` 默认）：要求一条 `state=APPROVED`、reviewer ≠ PR 作者的 review，
  且该 reviewer 的 review body 或 PR 评论里带 `Reviewed-head: <当前 head>`。作者在 PR body
  里自签不满足，失败消息直接说“你在给自己的 PR 签字”。
- `self-signed`：读取 PR body 最后一个 `Reviewed-head: <40hex>`，必须等于当前 `head.sha`；
  同时打印 `::warning::`，说明它不能证明人类独立性。用于只有一个写权限账号的仓库。
- `agent-pair`：要求 body 的 `Reviewed-head` 等于当前 head，`Reviewed-by` 是线程号，且与 body
  中 `Agent:` / `Thread:` 行的作者线程不同；同时打印 warning，说明它证明的是第二个 agent 线程，
  不是第二个人。签名字段由 `ratchet review sign` 写入，`ratchet merge` 再复核一遍。
- 三种模式都要求 `## Ran`、`## Broke manually`、`## Not tried` 三段非空；空段直接红。
- GitHub 对 job-level `if` 跳过的 job 给 conclusion `skipped`。`ratchet review sign` / `ratchet merge` 与 reviewed-head 把它视为满足 required check，但参与判定的 check 里至少要有一个非 skipped 的 success；全 skipped 的 job 集合不算绿。判定以 conclusion 为准：conclusion 为空才算 pending，status 残留为 in_progress 不影响已写出的 conclusion。客户端读 check-runs API，不读 `gh pr checks` 的 bucket，因为 gh 会把 status 照抄进 bucket。任何必须证明“跑过”的 check 不得用 job-level `if` 跳过。
- 它只证明“审过的树 = 要合的树”（`approval` 还证明 review 不是作者本人），不证明审得好；
  不要把它宣传成 review 的替代品。

本仓库自己的 `reviewed-head.yml` 配置为 `agent-pair`：当前只有一个维护账号，但有并行的 agent
线程；这是“第二个线程复核”，不是“第二个人复核”。`doctor` 会数有写权限的协作者，只有 1 个时
仍然给出 warning，并说明 agent-pair 的边界。

## 5. `release-gate`

`.github/workflows/release-gate.yml`，名称 `release-gate`。

**dispatch 路径（唯一建议的发版入口）**

```bash
gh workflow run release-gate.yml \
  -f sha=<40-hex> -f tag=v0.1.2 -f dry_run=true
# 确认后 dry_run=false
```

顺序固定：

1. `sha` 是完整 40 位；tag 形如 `vX.Y.Z`；tag 不存在。
2. `sha` 是 `origin/main` 的祖先。
3. `sha` 的树里存在 `.github/workflows/release-gate.yml`（防止给没有门禁的旧树打 tag）。
4. 该精确 SHA 有 `ci` 的 `event=push`、`head_branch=main`、`status=completed`、
   `conclusion=success` run。
5. **dogfood**：在同一 SHA 上用 Ratchet 自己的 CLI 跑
   `ratchet gate verify --sha <sha> --tag <tag> --require-ancestor`，必须 exit 0。
6. 矩阵构建五个平台：`ratchet-linux-x64`、`ratchet-linux-arm64`、`ratchet-darwin-arm64`、
   `ratchet-darwin-x64`、`ratchet-windows-x64.exe`。原生目标跑 `--help`，交叉目标用 `file` 检查格式。
7. 汇总产物并生成 `SHA256SUMS`；release body 由 `scripts/release-body.ts` 从同一份校验和生成。
8. 创建 **annotated tag**：先 `POST git/tags` 建 tag 对象，再让 `git/refs` 指向该对象；
   然后创建 draft release、上传 6 个资产（5 个二进制 + `SHA256SUMS`）、发布并标为 latest。
9. 最后核对 release 的资产名集合，缺一个就红。

**tag push 路径（人类直接推 tag）**

- 同一个 verify 脚本再跑一次；失败时删除该 tag 并让 job 红。
- 成功时构建五个平台的 artifact，不创建 release（tag push 不是发版入口，只做验证）。

**为什么 dispatch 先 build 再 tag：** 用 `GITHUB_TOKEN` 创建 tag 不会触发新的 workflow run
（GitHub 防递归），所以 dispatch 必须在同一 run 里完成 build、tag、release。

**失败恢复：** 如果 tag 已创建但 release 建失败，不要重跑 dispatch（tag 已存在会被门禁拒绝）；
用同一个 tag 手工补 `gh release create` / `gh release upload`，并把失败 run 与补做记录进
release issue。tag 永不移除或移动。

**npm 发布：** release 发布后由 release-gate dispatch `publish-npm.yml`（`GITHUB_TOKEN` 建的
release 不会触发 `release: published`）。它只接受已存在的 tag，先过同一套
`gate verify --sha <sha> --require-ancestor`，再 `npm publish`；认证先 token、后 OIDC 的切换、
守卫与失败恢复见 [npm-publish.md](npm-publish.md)。

## 6. `readme-pair`

`.github/workflows/readme-pair.yml`，名称 `readme-pair`：PR 改了 `README.md` 但没改
`README.zh-CN.md`（或反过来）就红。失败消息直接写“改了 README.md 就要同步 README.zh-CN.md”。
这是 required check。

## 7. 负例与复核

负例（计划与实际；完整输出记录在 PR）:

| 负例 | 命令 | 期望 |
| --- | --- | --- |
| 短 SHA | `ratchet gate verify --sha 1b1bedc` | exit 2，`gate.bad_sha` |
| 无 PR 号 | `... --event pull_request` | exit 2，`gate.pr_missing` |
| 非绿/无 run | `... --sha <40hex>` | exit 4，`gate.not_green`（读不到才 exit 5） |
| dispatch 错 SHA | `gh workflow run release-gate.yml -f sha=<branch sha> -f tag=v0.0.0-rc.1 -f dry_run=true` | job 红，不创建 tag |
| 直推 main | 在分支上 `git push origin HEAD:main` | 被 ruleset 拒绝 |
| tag 移动 | `git tag -f v...` 后 push | 被 tag ruleset 拒绝 |

- **直推 main**：已跑（2026-12-11）。`GH013: Changes must be made through a pull request` +
  `3 of 3 required status checks are expected`，推送被拒。
- **短 SHA / 无 PR 号 / 非绿**：`bun test` 与本地命令覆盖，退出码 2 / 2 / 4；
  adapter/限流/网络失败才是 5。
- **dispatch 负例**：已跑（2026-12-11，合入后）。错误 SHA `1b1bedc` 的 run
  [48632704078](https://github.com/2982136527/ratchet/actions/runs/48632704078) 红在
  “release-gate.yml does not exist at 1b1bedc...; refusing to tag a tree with no gate”，
  build/create 均 skipped，未创建 tag。注意它没走到 `gate.not_green` 分支；后者仍由单元测试覆盖。
- **tag 移动**：已有 `v0.0.1-alpha` / `v0.0.1-beta` 两个 pre-release tag；ruleset 配置为禁止
  update。未做真实 force-push 实测（避免任何真实移动风险），等下一次发布前用 draft tag 补测。

## 8. 残余缺口（不要假装没有）

1. **tag 创建未限制到 release bot。** 当前 tag ruleset 只禁 update；任何有写权限的人仍可直接
   推 `v*`。release-gate 会验证并在失败时删除，但“创建”本身没有被平台锁住。要真正做到
   PRD §6.2 的“只有 release bot 能创建”，需要 GitHub App/PAT 作为 bypass actor；bootstrap
   不引入 secret，所以留到 v0.1 实现。
2. **tag 删除被允许。** 这是 release-gate 撤销坏 tag 的必要条件；代价是写权限用户也能删 tag。
   审计依赖 workflow run，不是平台锁。
3. **没有 merge queue。** 个人仓库/当前计划不保证支持；降级为 `--match-head-commit`
   + required checks + “分支必须最新”。
4. **GitHub 证据适配器已实现（v0.1）。** `src/gate/github.ts` 读取精确 SHA 的 `push` run，
   `src/gate/run.ts` 编排祖先/绿/ tag 判定。仍有的缺口：token 必需（没有就 exit 5）；用 Bun 内置
   `fetch`（无新依赖、无外部命令）；GitHub Enterprise 不支持；请求不自动重试。`gate verify` 还需要
   `PATH` 上有 git 来定位仓库根：缺失且祖先检查开启时 exit 5（`gate.git_missing`），
   `--no-require-ancestor` 可显式跳过；祖先证据本身来自 GitHub compare API，不读本地历史。
   真实验证：`RATCHET_INTEGRATION=1 bun test test/gate.integration.test.ts`（已知绿 SHA 0，
   未验证 SHA 非 0）；单元负例见 `test/gate.test.ts` 与 `test/gate-github.test.ts`。
5. **CODEOWNERS 还没有强制 review。** `.github/CODEOWNERS` 已声明 owner，但 required
   approval 是 0（单人仓库）；有第二个人后把 approval 改成 1。
6. **workflow 改动本身是高危。** 一个改 `.github/workflows/**` 的 PR 可以改掉门禁；这类 PR
   必须由命名人类在最后一次 push 后 review（R12）。
