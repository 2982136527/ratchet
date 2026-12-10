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

## 4. `reviewed-head`

`.github/workflows/reviewed-head.yml`，名称 `reviewed-head`：

- 触发：PR 的 `opened`、`edited`、`reopened`、`synchronize`、`ready_for_review`。
- 读取 PR body 最后一个 `Reviewed-head: <40hex>`，必须等于当前 `head.sha`。
- 同时要求 `## Ran`、`## Broke manually`、`## Not tried` 三段非空；空段直接红。
- 它只证明“审过的树 = 要合的树”，不证明审得好；不要把它宣传成 review 的替代品。

## 5. `release-gate`

`.github/workflows/release-gate.yml`，名称 `release-gate`。

**dispatch 路径（唯一建议的发版入口）**

```bash
gh workflow run release-gate.yml \
  -f sha=<40-hex> -f tag=v0.1.1 -f dry_run=true
# 确认后 dry_run=false
```

顺序固定：

1. `sha` 是完整 40 位；tag 形如 `vX.Y.Z`；tag 不存在。
2. `sha` 是 `origin/main` 的祖先。
3. `sha` 的树里存在 `.github/workflows/release-gate.yml`（防止给没有门禁的旧树打 tag）。
4. 该精确 SHA 有 `ci` 的 `event=push`、`head_branch=main`、`status=completed`、
   `conclusion=success` run。
5. 构建 `dist/ratchet` 并 smoke `--help`。
6. 最后才创建 tag（`gh api .../git/refs`）。

**tag push 路径（人类直接推 tag）**

- 同一个 verify 脚本再跑一次；失败时删除该 tag 并让 job 红。
- 成功时构建 artifact，不创建 release（v0.1 bootstrap 不发布产物）。

**为什么 dispatch 先 build 再 tag：** 用 `GITHUB_TOKEN` 创建 tag 不会触发新的 workflow run
（GitHub 防递归），所以 dispatch 必须在同一 run 里完成 build，不能指望 tag push 再跑一次。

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
| 非绿/无证据 | `... --sha <40hex>` | exit 5，`gate.api_error`（适配器未接） |
| dispatch 错 SHA | `gh workflow run release-gate.yml -f sha=<branch sha> -f tag=v0.0.0-rc.1 -f dry_run=true` | job 红，不创建 tag |
| 直推 main | 在分支上 `git push origin HEAD:main` | 被 ruleset 拒绝 |
| tag 移动 | `git tag -f v...` 后 push | 被 tag ruleset 拒绝 |

- **直推 main**：已跑（2026-12-11）。`GH013: Changes must be made through a pull request` +
  `3 of 3 required status checks are expected`，推送被拒。
- **短 SHA / 无 PR 号 / 非绿**：`bun test` 与本地命令覆盖，退出码 2 / 2 / 5。
- **dispatch 负例**：已跑（2026-12-11，合入后）。错误 SHA `1b1bedc` 的 run
  [48632704078](https://github.com/2982136527/ratchet/actions/runs/48632704078) 红在
  “release-gate.yml does not exist at 1b1bedc...; refusing to tag a tree with no gate”，
  build/create 均 skipped，未创建 tag。注意它没走到 `gate.not_green` 分支；后者仍由单元测试覆盖。
- **tag 移动**：已有 `v0.0.1-alpha` / `v0.0.1-beta` 两个 pre-release tag；ruleset 配置为禁止
  update。未做真实 force-push 实测（避免任何真实移动风险），等下一次发布前用 draft tag 补测。

### 7.1 合入后实测（2026-12-11）

PR #2 合入 `a769300a4cb80923543b7c699a0d13acc2296780` 后，release-gate 四条路径全部符合预期，`ci` 证据也通过：

| 路径 | run | 结果 |
| --- | --- | --- |
| `ci` push（证据） | [48632599253](https://github.com/2982136527/ratchet/actions/runs/48632599253) | success |
| 负例：未验证 SHA + dry_run | [48632704078](https://github.com/2982136527/ratchet/actions/runs/48632704078) | failure，无 tag |
| 正例：main HEAD + dry_run | [48632814628](https://github.com/2982136527/ratchet/actions/runs/48632814628) | success，无 tag |
| dispatch 建 tag + build | [48632936866](https://github.com/2982136527/ratchet/actions/runs/48632936866) | success，tag + artifact |
| 人工 tag push + build | [48633137103](https://github.com/2982136527/ratchet/actions/runs/48633137103) | success，artifact |

- Tag：`v0.0.1-alpha`（lightweight，commit `a769300`）、`v0.0.1-beta`（annotated，tag object
  `7e42c7f`，commit `a769300`）。
- Artifact：`ratchet-linux-x64`，52,487,030 bytes，未过期。
- 没有 GitHub Release：`release-gate` 只上传 Actions artifact；发布 release 是 v0.1 后续。
- 完整记录与限制见 [ADR-0002](decisions/0002-release-gate-verification.md)。

## 8. 残余缺口（不要假装没有）

1. **tag 创建未限制到 release bot。** 当前 tag ruleset 只禁 update；任何有写权限的人仍可直接
   推 `v*`。release-gate 会验证并在失败时删除，但“创建”本身没有被平台锁住。要真正做到
   PRD §6.2 的“只有 release bot 能创建”，需要 GitHub App/PAT 作为 bypass actor；bootstrap
   不引入 secret，所以留到 v0.1 实现。
2. **tag 删除被允许。** 这是 release-gate 撤销坏 tag 的必要条件；代价是写权限用户也能删 tag。
   审计依赖 workflow run，不是平台锁。
3. **没有 merge queue。** 个人仓库/当前计划不保证支持；降级为 `--match-head-commit`
   + required checks + “分支必须最新”。
4. **GitHub 证据适配器未实现。** `ratchet gate verify` 在本地检查后 exit 5；在适配器落地前，
   不要把 exit 5 当通过，也不要用“本地看着没问题”打 tag。
5. **CODEOWNERS 还没有强制 review。** `.github/CODEOWNERS` 已声明 owner，但 required
   approval 是 0（单人仓库）；有第二个人后把 approval 改成 1。
6. **workflow 改动本身是高危。** 一个改 `.github/workflows/**` 的 PR 可以改掉门禁；这类 PR
   必须由命名人类在最后一次 push 后 review（R12）。
