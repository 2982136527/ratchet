# 在现有仓库里接入 Ratchet

> 针对 `ratchet 0.4.0`（tag `v0.4.0`）编写。
> 范围：一个已经在用 GitHub Actions 的 GitHub 仓库；私有仓库配合 token 可用。
> 时间：两条命令大约 5 分钟。每一步都可以停下，没有任何破坏性操作。

**做完之后你会得到**

- `ratchet gate verify` 拒绝给一个没有 completed/success `ci` push run 的精确 SHA 打 tag。
- `docs/ledger/` 里是带证据、带硬预算的候选经验；`ratchet ledger lint` 让超预算变成红色检查，
  而不是 warning。
- `ratchet tick run` 按水位线评审已合并的工作、写候选，但从不自动晋升。带 `--issues` 时每条候选会开一个 GitHub issue，候选晋升或退役时自动关闭。
- `ratchet doctor` 用一屏告诉你：上面这些哪些已经接好，哪些还缺。

**前置条件**

- 一个启用了 Actions 的 GitHub 仓库。
- 想把新检查设成 required 的话，需要 admin 权限；不设 workflow 也能跑。
- 本地和 CI 都有 [Bun](https://bun.sh) ≥ 1.4。
- 一个能读 Actions、checks、issues、pull requests 的 token（`GH_TOKEN`、`GITHUB_TOKEN` 或
  `RATCHET_GITHUB_TOKEN`）；`--issues` 还需要 `issues: write`。所有命令都会回退到
  `gh auth token`，本地登录过 gh 就够；CI 里设 `RATCHET_NO_KEYRING=1` 并显式传 token。

想先看成品再动自己的仓库，读
[`2982136527/ratchet-example`](https://github.com/2982136527/ratchet-example)：里面有账本、
tick 报告，以及一次真实的对未测试 SHA 以 exit 4 结束的 gate run。

---

## 第一步 — 安装 CLI

最快的路线是下载 release 二进制并校验 checksum：

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
ratchet version
```

预期输出：

```text
0.4.0
```

Windows：

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**npm — Node >= 20。** `@ratchet-dev/cli` 已发布到 registry：

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

不想全局安装时，每条命令前加 `npx @ratchet-dev/cli`。

**从源码构建**，如果你想用这篇文档对应的精确 commit：

```bash
git clone https://github.com/2982136527/ratchet.git "$HOME/src/ratchet"
cd "$HOME/src/ratchet"
git checkout 933614647e2a9b788ca78efbd9f45869c4f9c2f5
bun install
bun run build
export PATH="$HOME/src/ratchet/dist:$PATH"
```

**CI 里**不要复制 `node_modules`。每个 Ratchet workflow 会在 job 内构建 pin 住的 commit
（大约 30–60 秒）。pin 就是生成文件里的 `RATCHET_REF`。

---

## 第二步 — 两条命令

### 1. 生成接入文件

在仓库根目录：

```bash
ratchet init --github
```

`index.yaml` 的 owner handle 依次取自 `gh api user`、origin remote 的 owner、`--repo` 的 owner；
仓库属于组织、或你想指定另一个复核人时，传 `--owner-handle <login>`。

`--github` 一次写四个只有一起才成立的文件：发布门禁、reviewed-head 检查、tick 定时任务、
PR 模板；`ratchet.yaml` 与账本骨架不存在时也一并创建。

| 路径 | 触发 | 做什么 |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `push: tags: v*`、`workflow_dispatch` | 验证精确 SHA；dispatch 通过后建 tag，人类直推坏 tag 时删掉它。 |
| `.github/workflows/ratchet-reviewed-head.yml` | `pull_request`、`pull_request_review`、`issue_comment` | `approval` 要求非作者 APPROVED review 且 review body / PR 评论带当前 head；`self-signed` 接受 PR body 签名并打 warning；`agent-pair` 要求 head + 与作者不同的 `Reviewed-by` 线程号，并打“不是第二个人”的 warning。三种模式都要求负空间三段非空。 |
| `.github/workflows/ratchet-tick.yml` | `schedule`、`workflow_dispatch` | 配置 bot token 时按计划跑 `ratchet tick run --issues`，并在候选 PR 里重建 Studio；没有 token 时只出报告。 |
| `.github/pull_request_template.md` | — | `Reviewed-head:` 槽位与 `Ran` / `Broke manually` / `Not tried` 三段。 |
| `ratchet.yaml` | — | 仓库、默认分支、`review.mode`、账本预算、tick 窗口。 |
| `docs/ledger/` | — | 三个分片（`release`、`verification`、`process`）、index、rules、guards、水位线。 |

加 `--crew` 隐含 `--github`，并额外写 `docs/ledger/agents.yaml`、`.github/CODEOWNERS` 和
`.github/workflows/ratchet-budget.yml`（合并后跑 `ledger lint --budget --strict`，分片超预算会让默认分支变红）。`ledger promote` 判定 reviewer 是不是 agent 时只读登记表里的
`github_handles`；`ratchet.yaml` 的 `ledger.promotion.agent_handles` 仍可解析，但只报警告。登记表格式与
额外的 `doctor` 检查见 [crew-mode.zh-CN.md](crew-mode.zh-CN.md)。

预期输出（0.4.0 的文件清单是稳定的）：

```text
Ratchet init · you/repo · github
Review mode: self-signed — only 1 account has write access; no second pair of eyes

PLAN
  create    ratchet.yaml
  create    docs/ledger/index.yaml
  create    docs/ledger/shards/release.yaml
  create    docs/ledger/shards/verification.yaml
  create    docs/ledger/shards/process.yaml
  create    docs/ledger/rules.yaml
  create    docs/ledger/guards.yaml
  create    docs/ledger/state/watermarks.yaml
  create    docs/ledger/state/seen-events.jsonl
  create    docs/ledger/state/audit.jsonl
  create    docs/ledger/state/rule-hits.jsonl
  create    docs/ledger/state/break-glass.yaml
  create    docs/ledger/README.md
  create    .github/workflows/ratchet-gate.yml
  create    .github/workflows/ratchet-reviewed-head.yml
  create    .github/workflows/ratchet-tick.yml
  create    .github/pull_request_template.md

Next 3 steps:
  1. git add .github ratchet.yaml docs/ledger && git commit -m "chore: adopt Ratchet"
  2. git push
  3. ratchet doctor
Created 17 file(s), skipped 0.
```

生成器的行为：

- **幂等。** 再跑一次会跳过所有文件：`Everything is up to date (17 file(s) unchanged).`
- **`--dry-run`** 打印同样的计划，不写文件。
- **已有的 `ratchet.yaml` 会被复用。** 账本目录、分片、仓库都来自 config，不来自参数；只跑过
  `ratchet init`（只有账本）的仓库再跑 `--github` 只会补 CI 文件，不碰账本。
- **已存在的 workflow 不会被静默覆盖。** 内容相同就跳过；内容不同算冲突：整次运行不写任何文件，
  exit 6。先和 `docs/adopt/` 里的模板 diff，再决定是否 `--force`；覆盖时输出会列出每一个被覆盖的文件。
- **已存在的 PR 模板是追加，不是覆盖。** 只补缺失的 `Reviewed-head` 与负空间三段，放在
  `ratchet:begin` 标记之后；模板其余内容不动。
- **`--force`** 只重写三个 workflow；PR 模板始终只追加缺失段，绝不整体替换。两个参数都不会改写
  `ratchet.yaml`、index 或账本数据。

push 之前值得看的四个地方：

- `ratchet-gate.yml` 与 `ratchet-tick.yml` 里的 `RATCHET_REF` 是完整 40 位 SHA，不是分支。
  一个会自己变的发布门禁不是门禁；升级 pin 单独开 PR。
- `ratchet.yaml` 里的 `gate.required_workflows` 默认 `[ci]`。如果你的测试 workflow 名字不同
  （是 workflow 的 `name:`，不是文件名），改这里。下面的 ruleset 是另一套命名：required status
  checks 匹配的是 **job** 名，不是 workflow 名。粘贴 JSON 前先看「Required checks 匹配 job 名」。
- `ratchet-tick.yml` 的 cron 是 `17 3 * * *`。和备份或其他定时任务撞车就改小时；文件里的注释写了。
- `init --github` 能读协作者列表时会替你选 `review.mode`：>1 个写权限账号 → `approval`（另一个账号
  的 APPROVED review + review body/PR 评论里的当前 head）；正好 1 个 → `self-signed`，并说明没有
  第二双眼睛；读不到（没 token、离线、403）→ `approval` 安全默认并提示。已有的 `ratchet.yaml`
  不会被改写；只剩 1 个 writer 时 `ratchet doctor` 会再次提示。

提交并推送：

```bash
git add .github ratchet.yaml docs/ledger
git commit -m "chore: adopt Ratchet"
git push
```

### 2. 体检

```bash
ratchet doctor
```

```text
Ratchet doctor · you/repo · ratchet 0.4.0

  ok    git.present              git version 2.39.5
  ok    config.parse             ratchet.yaml
  warn  code.config              openai-compatible · gpt-4.1-mini · OPENAI_API_KEY not set
  ok    ledger.lint              0 entries · 3 shards · 0 errors
  ok    workflow.gate            .github/workflows/ratchet-gate.yml · pinned
  ok    workflow.reviewed_head   .github/workflows/ratchet-reviewed-head.yml
  ok    workflow.tick            .github/workflows/ratchet-tick.yml · pinned
  ok    template.reviewed_head   .github/pull_request_template.md · Reviewed-head + Ran / Broke manually / Not tried
  ok    token.present            gh auth token
  ok    token.scopes             repository + actions visible · you/repo
  ok    token.issues             issues:write implied by classic token scope
  warn  branch.required_checks   no required status checks on main
        Why it is expensive: Without required checks 1 non-green PR can still merge; the gate only refuses at tag time, after the work is already on main.
        Where to fix: branch protection or a ruleset for main
        What to write: Settings -> Branches -> Add ruleset, or copy the `gh api .../rulesets` command from docs/adopt.md (needs admin).
        How to verify: gh api repos/you/repo/rules/branches/main

0 errors · 2 warnings · 0 skipped
```

`doctor` 只读，检查这些：

| 检查 | 回答的问题 |
| --- | --- |
| `git.present` | `PATH` 里有没有 git？ |
| `config.parse` | `ratchet.yaml` 能否解析、键是否已知？ |
| `code.config` | 配置的 provider key 是否可见且格式正确？缺 key 是 warning，key 格式错误是 error。 |
| `ledger.lint` | 账本是否满足 schema 与字节/行数预算？ |
| `workflow.gate` / `workflow.reviewed_head` / `workflow.tick` | 三个 workflow 是否齐全，`RATCHET_REF` 是否是完整 SHA？ |
| `template.reviewed_head` | PR 模板是否有 `Reviewed-head` 槽位与负空间三段？ |
| `token.present` | 这个 shell 能看到 token 吗？（warning 而不是 error：本地离线仍可诊断） |
| `token.scopes` | token 能否读仓库和 Actions run？ |
| `token.issues` | token 能否创建候选 issue？classic token 检查 scope 头；fine-grained token 无法只读证明，未暴露时 doctor 报 warning。 |
| `review.writers` | 有写权限的协作者有几个？只有 1 个时 approval 模式无法证明第二个人，应改 `self-signed` 或显式选择 `agent-pair`（后者证明第二个线程，不是第二个人）。 |
| `branch.required_checks` | 当前分支（或它继承的默认分支）是否把 reviewed-head workflow 的 check（它的 `name:`，默认 `ratchet-reviewed-head`）设成 required？ |

退出码：

- `0` — 可用。允许 warning；warning 描述的是需要 admin 权限或 token 才能补的活。
- `4` — 有 error，或 `--strict` 下有 warning。
- `3` — `ratchet.yaml` 或账本不可读，或配置的 provider key 格式错误；先修这个。
- `5` — token 被拒或网络不可达。用 `--offline` 区分两者。
- `2` — 用法错误。

常用参数：`--offline`（只做本地检查，不探测 token、不调 API）、`--strict`（warning 也算失败，
适合放进你自己的 CI）、`--json`（一个文档，`data.checks[]`）。

**第一次跑时 `branch.required_checks` 的 warning 是预期内的。** 修复需要 admin 权限，值得做：
required checks 比 tag 时的拒绝更早挡住坏合并。Settings → Branches → Add branch protection rule，
或者用 admin 权限：

#### Required checks 匹配 job 名

下面的 `required_status_checks` 和 `gate.required_workflows` 不是同一套名字。status check 的
context 是 **check run 的名字**；对 GitHub Actions 来说，它是 job 的 `name:`（省略 `name:` 时是 job
id），不是 workflow 的 `name:`。生成的 `ratchet-reviewed-head` workflow 把 job 命名为
`ratchet-reviewed-head`，所以这个 context 一定存在；`ci` 只有测试 job 叫 `ci` 时才存在。写 ruleset
之前，先列出一个 commit 实际报出来的 check：

```bash
gh api "repos/$OWNER/$REPO/commits/main/check-runs" --jq '.check_runs[].name'
```

只有一个测试 job 时，显式命名，让两个文件对齐：

```yaml
name: ci          # workflow 名：gate.required_workflows 匹配它
jobs:
  test:
    name: ci      # check context：required_status_checks 匹配它
```

如果两边对不上，workflow 明明是绿的，每个 PR 都会卡在 `Expected — Waiting for status to be
reported`。`ratchet doctor` 读的是 ruleset，不是 check run，所以它抓不到这个不一致。



```bash
OWNER=your-org REPO=your-repo
gh api --method POST "repos/$OWNER/$REPO/rulesets" --input - <<'JSON'
{
  "name": "ratchet-main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "ci" },
          { "context": "ratchet-reviewed-head" }
        ]
      }
    }
  ]
}
JSON
```

预期：HTTP 201，返回的 JSON 里有 `id` 和 `"enforcement": "active"`。如果组织统一管理 ruleset，
把两个 check 名字填进那套系统。配好之后 `ratchet doctor --strict` exit 0——这才是值得放进你自己
CI 的状态。

`approval` 模式下，评审人先 approve PR，再在 review body 或 PR 评论里写 `Reviewed-head: <40 位 head>`；
作者的 PR body 不是证据。`self-signed` 模式下，作者在最后一次 push 后填 PR body，workflow 会打印
warning 说明这不能证明第二个人。`agent-pair` 模式下，另一个 agent 线程运行 `ratchet review sign`，
写入 `Reviewed-head`、`Reviewed-by` 和它实际跑过的命令；workflow 仍会 warning：第二个线程不等于
第二个人。再 push 任何签名都会失效；要么重新评审，要么重新签。这就是它的作用。

---

## 可选 — 跑第一次 tick

tick 需要 GitHub token。它读 commits、已合并 PR、issues、check runs、releases；第一次还没有水位线，
所以必须给起点。

```bash
export RATCHET_GITHUB_TOKEN="$(gh auth token)"
ratchet tick run --since 2026-11-20T00:00:00Z --dry-run
```

预期形状：

```text
ratchet tick · you/repo · T-...

SOURCES
  checks    ok    ...
  commits   ok    ...
  issues    ok    ...
  prs       ok    ...
  releases  ok    ...

COVERAGE 100.0% (...)
FINDINGS 0 (0 new candidate, ...)
complete: ...
```

**dry-run 不写文件。** 输出看起来正常后，真实跑一次并提交：

```bash
ratchet tick run --since 2026-11-20T00:00:00Z --issues
git add docs/ledger docs/ticks
git commit -m "chore: record the first Ratchet tick"
git switch -c chore/first-tick && git push -u origin chore/first-tick
gh pr create --fill
```

如果上面已经配了 ruleset，直接 `git push` 到 main 会被拒绝，报
`2 of 2 required status checks are expected`：required checks 作用于分支更新，不只是合并。
tick 的结果也要走 PR：`approval` 模式由评审人 approve 并签当前 head；`self-signed` 模式由作者在最后
一次 push 后填 `Reviewed-head:`；`agent-pair` 模式由另一个线程 `ratchet review sign`，再 `ratchet merge <pr>`。

**第一次最容易卡住的地方是 lag 窗口。** 每个来源在读之前会减掉一个 lag（commit/PR 5 分钟，
issues/releases 10 分钟，checks 15 分钟）。最近几分钟的事件被故意排除，避免分类一个还没完成的
push。如果刚合并完就跑 tick 看到 0 条，等 5–15 分钟再跑；水位线保证重跑幂等。

30 天上限**包含** per-source overlap（commits/PRs 48 小时），所以一次最多往回 28 天左右。
更早的历史要拆：

```bash
ratchet tick run --since 2026-10-01T00:00:00Z --until 2026-10-20T00:00:00Z
ratchet tick run --since 2026-10-21T00:00:00Z --until 2026-11-09T00:00:00Z
ratchet tick run --since 2026-11-10T00:00:00Z
```

### 打开定时任务

`ratchet-tick.yml` 已经带每日 cron（`17 3 * * *`）。默认是**只出报告**：打印 tick JSON 并上传
artifact。要让它开候选 PR 和候选 issue，在仓库 secret 里加 `RATCHET_BOT_TOKEN`：一个
fine-grained PAT，带 `contents: write`、`pull-requests: write`、`issues: write`（`--issues`
还要 `issues: read`）。

为什么要单独 token：用内置 `GITHUB_TOKEN` 创建的 PR 不会触发后续 workflow，required checks 永远
不会在 tick 的 PR 上跑。PAT（或 GitHub App）能解决。tick 不会晋升规则，也不会合并自己的 PR。

没有 bot token 时，workflow 会先查这个仓库允不允许 `GITHUB_TOKEN` 开 PR；不允许就保留分支和 artifact，
以一条点名该开关的 warning 结束（见「已知问题」）。

---

## 可选 — 双向验证一次门禁

没见过它失败的 gate 不算 gate。找一个在默认分支上、但没有 completed green `ci` push run 的
commit。root commit 通常是好选择，因为 CI 往往更晚才加：

```bash
ROOT="$(git rev-list --max-parents=0 HEAD)"
ratchet gate verify --sha "$ROOT" --tag v0.4.0
```

预期：exit 4，四段消息：

```text
release-green FAILED  you/repo@<root-sha>
  ci         MISSING  no workflow run exists for this SHA
[ratchet:gate.not_green] no release-green ci run for <short-sha>

Why it is expensive: ...
Where to fix: ...
What to write: ...
How to verify: ratchet gate verify --sha <root-sha>
```

如果 root commit 刚好有绿 run，换一个没有绿 run 的 commit。

再取默认分支当前的 head，并确认它的 `ci` push run 已经绿：

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --tag v0.4.0
```

预期：exit 0，输出里有成功 run 的 URL、`ancestor ok`、`tag v0.4.0 absent`。

如果第一条 exit 5 而不是 4：token 缺失或读不到 Actions，按四段消息修。exit 5 不是通过。

同样的验证在 `ratchet-gate.yml` 的 `workflow_dispatch` 里跑。先 dry run：

```bash
gh workflow run ratchet-gate.yml \
  -f sha="$(git rev-parse HEAD)" -f tag=v0.4.0 -f dry_run=true
gh run watch
```

只有确实要建 tag 时，才在默认分支上用 `dry_run=false`。

---

## 附录 A — 手工路线

给想先逐字读一遍再让生成器写文件的人。CLI 内嵌的正是 `docs/adopt/` 里这几个文件，两条路线产物一样。

```bash
cd /path/to/your/repo
mkdir -p .github/workflows
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-gate.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-reviewed-head.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-tick.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/pull_request_template.md" .github/
ratchet init --owner-handle <你的-github-login> --shards release,verification,process
git add .github ratchet.yaml docs/ledger
git commit -m "chore: adopt Ratchet"
git push
ratchet doctor
```

手工路线的用途是审阅，不是长期维护：升级时 `ratchet init --github --dry-run` 会显示生成器想做的
同一份 diff，`--force` 应用它。

## 升级 `RATCHET_REF` 固定的构建

`ratchet-gate.yml` 与 `ratchet-tick.yml` 里的 `RATCHET_REF` 是完整 40 位 SHA，永远不是分支：
一个会自己变的发布门禁不是门禁。升级到新 release 的步骤：

```bash
# 1. 看当前 CLI 会写什么。改过 workflow 的话，手改 RATCHET_REF 行，
#    不要用 --force 整体覆盖。
ratchet init --github --dry-run

# 2. 应用并审阅：正常情况下只有 pin 变化。
ratchet init --github --force
git diff -- .github/workflows/ratchet-gate.yml .github/workflows/ratchet-tick.yml

# 3. 提交、推送，并确认两个文件仍 pin 完整 SHA。
git commit -am "ci: bump RATCHET_REF to vX.Y.Z" && git push
ratchet doctor
```

`doctor` 只能验证两个文件里是完整 40 位 pin；它无法判断 pin 是否比你的二进制新——那需要联网，
而且答案会依赖 GitHub 当前状态。升级 pin 单独开 PR。

---

## 已知问题

- **v0.1.0 的 S4 在 semver tag 上会退出；v0.1.1 已修复。** 如果 24 小时内发了两个 release，
  v0.1.0 的 fix-release 扫描器会用 tag 名拼 class key，例如 `hotfix-v0.1.0-v0.1.1`。账本 schema
  只允许 `[a-z0-9-]`，于是 tick 以 exit 4 `schema.invalid` 结束并且**什么都不写**，同一轮里合法的
  S1/S2 也一起丢掉。v0.1.1 修好了 `src/tick/scan.ts`（把 tag slug 里的点去掉）。先升级二进制，再
  重跑 tick：

  ```bash
  curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh -s -- --version v0.1.1
  ```

  Windows：

  ```powershell
  $env:RATCHET_VERSION = "v0.1.1"; irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
  ```

  如果必须留在 v0.1.0，要么关掉 S4（`tick.signals: [S1, S2, S3]`），要么像
  [示例仓库](https://github.com/2982136527/ratchet-example)那样手写一条 class key 不含点的 hotfix
  条目。这段历史保留在这里：这个缺陷确实随 v0.1.0 发布过。
- **`RATCHET_REF` pin 在生成 workflow 的那个 release 上。** 这是故意的：升级二进制不会静默改变
  门禁。升级时先跑 `ratchet init --github --dry-run` 看 diff，再决定 `--force`（或手改
  `RATCHET_REF` 行），单独开 PR。pin 的二进制比 `ratchet.yaml` 旧时，`ledger.config` 会以
  exit 3 报未知键并提示 bump pin（例如到 v0.4.0）；不要靠删键来消错。
- **`GitHub Actions is not permitted to create or approve pull requests`。** 仓库不允许时，内置的
  `GITHUB_TOKEN` 开不了 tick PR。两条路选一条：**Settings → Actions → General → Workflow permissions →
  允许 GitHub Actions 创建和批准 pull request**，或加一个 `RATCHET_BOT_TOKEN` secret（fine-grained PAT，
  需要 `contents: write`、`pull-requests: write`、`issues: write`）。两者都没有时，`ratchet-tick` 仍会把产物提交到
  `ratchet/tick-<date>` 并上传报告，然后以一条 `::warning::` 说明这个开关，而不是抛原始错误——
  原始报错是 `GraphQL: GitHub Actions is not permitted to create or approve pull requests`。
- **用 `GITHUB_TOKEN` 创建的 tick PR 不触发 CI。** 写入模式需要 `RATCHET_BOT_TOKEN`。
- **`--issues` 没有 `issues: write` 会 fail closed。** fine-grained token 要有 `issues: read` 和
  `issues: write`；classic token 需要 `repo`/`public_repo`。缺标签只是 warning；缺 token 在写账本前 exit 5，写被 GitHub 拒绝则在候选写入后 exit 5（带 `--issues` 重跑补建）。
- **没有 npm 包。** 用 release 二进制或从源码构建，并保留完整 SHA pin。

## 本仓库不是标准接入方

`ratchet doctor --offline` 在 `2982136527/ratchet` 自己身上会报 `doctor.workflow_missing`。这是预期的：
CI 里的 `doctor` job 故意把这个 exit 4 降级成 warning，而那三个生成物本来就不在计划里。

| 生成物 | 本仓库实际跑的 | 为什么不是故障 |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `.github/workflows/ci.yml`（lint、ledger lint、build、`bun test`、pack、npm smoke） | 这个仓库**就是**工具本身，`init --github` 出现之前它就有自己的 ci。[ADR-0003](decisions/0003-check-names.md) 保留 `ci` / `reviewed-head` / `readme-pair` 这三个 check 名。 |
| `.github/workflows/ratchet-reviewed-head.yml` | `.github/workflows/reviewed-head.yml`——同一个谓词，更早的名字 | 改 required check 的名字是一次独立迁移，不是加一个文件的副作用。 |
| `.github/workflows/ratchet-tick.yml` | `.github/workflows/ratchet-tick.yml`——文件存在，但构建当前 checkout，不 pin `RATCHET_REF` | 拿自己的克隆去 tick，等于用一个已经被替换掉的二进制。doctor 把缺 pin 报成 `workflow.tick` **warn**，不是 error。 |
| `.github/workflows/ratchet-budget.yml` | `.github/workflows/ratchet-budget.yml`——文件存在，但构建当前 checkout，不 pin `RATCHET_REF` | 预算检查必须读它守护的同一份 `ratchet.yaml`。pin 的旧 CLI 不认识新配置键（例如 v0.4.0 的 `code:`），会把一次配置新增变成 main 的假红。 |

所以在本仓库里 `doctor.workflow_missing` 的含义是「这里不是生成出来的」，不是「坏了」。
**不要**把 `docs/adopt/workflows/*.yml` 覆盖到手维护的文件上来让它闭嘴：那会把发布门禁和
reviewed-head 检查换成 pin 死的接入方副本。要一个干净的 `doctor`，得按 ADR-0003 单独开迁移 PR
换生成物名字。

其它仓库（包括 `ratchet-example`）应当把这三条都当作真错误。

## 排错

| 症状 | 原因 | 修法 |
| --- | --- | --- |
| `[ratchet:gate.bad_sha]` exit 2 | 短 SHA、分支名或 `HEAD` | 传 `$(git rev-parse HEAD)`；只接受 40 位十六进制。 |
| `[ratchet:gate.not_green]` exit 4，但 CI 看起来是绿的 | 绿 run 属于 PR 或别的 SHA | 门禁要的是默认分支上该精确 SHA 的 `completed/success` **push** run；merge commit 和 PR head 不是同一个 SHA。 |
| exit 5 `gate.token_missing` / API error | 没 token、scope 不够、网络 | 导出 `RATCHET_GITHUB_TOKEN` 或 `GH_TOKEN`，需要 Actions/Checks 读权限。exit 5 是 fail closed，不是通过。 |
| `[ratchet:init.conflict]` exit 6 | 生成的 workflow 与模板不一致 | 和 `docs/adopt/` diff，然后加 `--force` 重跑；输出会列出被覆盖的文件。 |
| `ratchet doctor` 报 `token.present` warning | 这个 shell 没有 token | `export RATCHET_GITHUB_TOKEN="$(gh auth token)"`；只想本地检查就加 `--offline`。 |
| `ratchet doctor` exit 4 `workflow.*` | 少了一个生成的 workflow | `ratchet init --github` 后提交该文件。 |
| `ratchet doctor` exit 4 `template.reviewed_head` | PR 模板缺段 | `ratchet init --github` 只追加缺失的段。 |
| `[ratchet:tick.watermark_missing]` exit 3 | 第一次 tick 没给 `--since` | 用 `--since <ISO8601>` 跑一次建立水位线。 |
| `[ratchet:tick.dirty_ledger]` exit 6 | 账本有未提交改动 | 先提交，或故意重跑时加 `--allow-dirty`。 |
| `tick.window_too_wide` exit 4 | 窗口加 per-source overlap 超过 30 天 | 拆成 20 天以内的窗口；不要提高 `max_window_days`。 |
| 刚合并完 tick 找到 0 条 | 事件还在 per-source lag 窗口里 | 等 5–15 分钟重跑；水位线保证安全。 |
| tick 开的 PR 没有 CI | PR 是 `GITHUB_TOKEN` 创建的 | 加 `RATCHET_BOT_TOKEN`（fine-grained PAT，含 contents、pull requests、issues 写权限）后重跑。 |

退出码是契约：`0` OK、`2` 用法、`3` 数据/配置、`4` 策略不满足、`5` 外部证据拿不到、`6` 冲突。
脚本按退出码分支，不要解析英文文本。

---

## 做完的样子

- `ratchet doctor` exit 0（允许 warning；配好 ruleset 后 `--strict` 也 exit 0）。
- `main` 上 `ratchet ledger lint` exit 0。
- `ratchet gate verify --sha <坏 SHA>` exit 4；`--sha <绿的 head>` exit 0。
- `docs/ticks/` 里有一份覆盖率 100%、findings 带证据链接的报告。
- `Reviewed-head:` 过期的 PR 是红的；再 push 会让旧值失效。
- tick 按计划跑，只有出现新证据时才开 PR。

完整文件地图和账本政策在 [`docs/ledger/README.md`](ledger/README.md)；门禁的判定顺序和残余缺口在
[`docs/gates.md`](gates.md)。
