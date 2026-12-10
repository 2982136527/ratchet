# 在现有仓库里接入 Ratchet

> 针对 `ratchet 0.1.0`（commit `63712f28693ea801214f85ec631ffdec9c806e25`）编写。
> 范围：一个已经在用 GitHub Actions 的 GitHub 仓库；私有仓库配合 token 可用。
> 时间：第一遍 20–30 分钟。每一步都可以停下，没有任何破坏性操作。

**做完之后你会得到**

- `ratchet gate verify` 拒绝给一个没有 completed/success `ci` push run 的精确 SHA 打 tag。
- `docs/ledger/` 里是带证据、带硬预算的候选经验；`ratchet ledger lint` 让超预算变成红色检查，
  而不是 warning。
- `ratchet tick run` 按水位线评审已合并的工作、写候选，但从不自动晋升。

**前置条件**

- 一个启用了 Actions 的 GitHub 仓库。
- 想把新检查设成 required 的话，需要 admin 权限；不设 workflow 也能跑。
- 本地和 CI 都有 [Bun](https://bun.sh) ≥ 1.4。
- 一个能读 Actions、checks、issues、pull requests 的 token（`GH_TOKEN`、`GITHUB_TOKEN` 或
  `RATCHET_GITHUB_TOKEN`）。本地第一次跑用 `gh auth token` 就够。

想先看成品再动自己的仓库，读
[`2982136527/ratchet-example`](https://github.com/2982136527/ratchet-example)：里面有账本、
tick 报告，以及一次真实的对未测试 SHA 以 exit 4 结束的 gate run。

---

## 第一步 — 安装 CLI

v0.1 没有发布到 npm。从源码构建二进制，并放进 `PATH`。

```bash
git clone https://github.com/2982136527/ratchet.git "$HOME/src/ratchet"
cd "$HOME/src/ratchet"
bun install
bun run build
export PATH="$HOME/src/ratchet/dist:$PATH"
```

预期输出：

```text
$ ratchet version
0.1.0
$ ratchet --help | head -3
ratchet 0.1.0 — process-native guardrails for agent-written code
```

不想改 `PATH` 的话，后面每条命令都用绝对路径：`"$HOME/src/ratchet/dist/ratchet"`。

**CI 里**不要复制 `node_modules`。每个 Ratchet workflow 会在 job 内构建同一个 pin 住的
commit（大约 30–60 秒）。见第二步。

---

## 第二步 — 加三个 workflow 和 PR 模板

Ratchet 0.1 在 CI 里有三个部件：

| 文件 | 触发 | 做什么 |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `push: tags: v*`、`workflow_dispatch` | 验证精确 SHA；dispatch 通过后建 tag，人类直推坏 tag 时删掉它。 |
| `.github/workflows/ratchet-reviewed-head.yml` | `pull_request` | PR body 的 `Reviewed-head:` 必须等于当前 head SHA，负空间三段必须非空，否则红。 |
| `.github/workflows/ratchet-tick.yml` | `schedule`、`workflow_dispatch` | 按计划跑 `ratchet tick run`。没有 bot token 时只出报告。 |

从 Ratchet checkout 复制模板和 PR 模板：

```bash
cd /path/to/your/repo
mkdir -p .github/workflows
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-gate.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-reviewed-head.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-tick.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/pull_request_template.md" .github/
```

预期输出：

```text
$ ls .github/workflows
ci.yml  ratchet-gate.yml  ratchet-reviewed-head.yml  ratchet-tick.yml
```

**Pin 住实现。** 每个模板里都有：

```yaml
env:
  RATCHET_REF: 63712f28693ea801214f85ec631ffdec9c806e25
```

把它换成你在第一步构建并测试过的完整 40 位 SHA。不要写 `main`：一个会自己变的发布门禁不是门禁。
升级 pin 单独开 PR。

如果你的测试 workflow 不叫 `ci`，改两处：模板里的 workflow 名，以及 `ratchet.yaml` 里的

```yaml
gate:
  required_workflows: [ci]
```

提交并推送：

```bash
git add .github
git commit -m "ci: add Ratchet gate, reviewed-head, and tick"
git push
```

### 把检查设成 required（推荐）

不设分支保护，gate 仍然会在发布时拒绝。required checks 只是把坏合并挡得更早。
需要 required 的是你的测试 workflow 和 `ratchet-reviewed-head`；gate 在 tag 上跑，不在 PR 上跑。

Settings → Branches → Add branch protection rule，或者用 admin 权限：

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
把两个 check 名字填进那套系统。命令因套餐/权限失败时，用上面的 UI 路径，不要为了绕过它去改
workflow。

PR 模板要求 `Reviewed-head:`。最后一次 push 之后，评审人填入完整 40 位 head SHA；再 push 就失效，
要重新评审或重新填。这就是它的作用。

---

## 第三步 — 初始化账本

在仓库根目录：

```bash
ratchet init --owner-handle <你的-github-login> --shards release,verification,process
```

预期输出（0.1 的文件清单是稳定的）：

```text
Ratchet init · you/repo · preset=minimal

PLAN
  create ratchet.yaml
  create docs/ledger/index.yaml
  create docs/ledger/shards/release.yaml
  create docs/ledger/shards/verification.yaml
  create docs/ledger/shards/process.yaml
  create docs/ledger/rules.yaml
  create docs/ledger/guards.yaml
  create docs/ledger/state/watermarks.yaml
  create docs/ledger/state/seen-events.jsonl
  create docs/ledger/state/audit.jsonl
  create docs/ledger/state/rule-hits.jsonl
  create docs/ledger/state/break-glass.yaml
  create docs/ledger/README.md

Created 13 file(s), skipped 0.
```

再跑一次会跳过所有文件（幂等）：

```text
$ ratchet init --owner-handle you --shards release,verification,process --dry-run
Would create 0 file(s), skip 13.
```

校验 schema 和预算：

```bash
ratchet ledger lint
```

预期输出：

```text
docs/ledger · 0 entries · 3 shards · 0 rules · 0 guards

0 errors · 0 warnings · exit 0
```

提交：

```bash
git add ratchet.yaml docs/ledger
git commit -m "chore: initialize the Ratchet ledger"
git push
```

**v0.1 说明：** `ratchet init` 只建账本，不生成 workflow；第二步的三个文件才是当前接 CI 的方式。
CLI help 里的 `--preset minimal|standard` 目前都只产出账本骨架。

---

## 第四步 — 跑第一次 tick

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
ratchet tick run --since 2026-11-20T00:00:00Z
git add docs/ledger docs/ticks
git commit -m "chore: record the first Ratchet tick"
git push
```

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
artifact。要让它开候选 PR，在仓库 secret 里加 `RATCHET_BOT_TOKEN`：一个 fine-grained PAT，
带 `contents: write` 和 `pull-requests: write`。

为什么要单独 token：用内置 `GITHUB_TOKEN` 创建的 PR 不会触发后续 workflow，required checks 永远
不会在 tick 的 PR 上跑。PAT（或 GitHub App）能解决。tick 不会晋升规则，也不会合并自己的 PR。

---

## 第五步 — 双向验证一次门禁

没见过它失败的 gate 不算 gate。找一个在默认分支上、但没有 completed green `ci` push run 的
commit。root commit 通常是好选择，因为 CI 往往更晚才加：

```bash
ROOT="$(git rev-list --max-parents=0 HEAD)"
ratchet gate verify --sha "$ROOT" --tag v0.2.0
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
ratchet gate verify --sha "$(git rev-parse HEAD)" --tag v0.2.0
```

预期：exit 0，输出里有成功 run 的 URL、`ancestor ok`、`tag v0.2.0 absent`。

如果第一条 exit 5 而不是 4：token 缺失或读不到 Actions，按四段消息修。exit 5 不是通过。

同样的验证在 `ratchet-gate.yml` 的 `workflow_dispatch` 里跑。先 dry run：

```bash
gh workflow run ratchet-gate.yml \
  -f sha="$(git rev-parse HEAD)" -f tag=v0.2.0 -f dry_run=true
gh run watch
```

只有确实要建 tag 时，才在默认分支上用 `dry_run=false`。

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
- **`init` 还不生成 workflow。** 从第二步复制三个模板。
- **用 `GITHUB_TOKEN` 创建的 tick PR 不触发 CI。** 写入模式需要 `RATCHET_BOT_TOKEN`。
- **没有 npm 包。** 从源码构建，并在 workflow 里 pin 完整 SHA。

## 排错

| 症状 | 原因 | 修法 |
| --- | --- | --- |
| `[ratchet:gate.bad_sha]` exit 2 | 短 SHA、分支名或 `HEAD` | 传 `$(git rev-parse HEAD)`；只接受 40 位十六进制。 |
| `[ratchet:gate.not_green]` exit 4，但 CI 看起来是绿的 | 绿 run 属于 PR 或别的 SHA | 门禁要的是默认分支上该精确 SHA 的 `completed/success` **push** run；merge commit 和 PR head 不是同一个 SHA。 |
| exit 5 `gate.token_missing` / API error | 没 token、scope 不够、网络 | 导出 `RATCHET_GITHUB_TOKEN` 或 `GH_TOKEN`，需要 Actions/Checks 读权限。exit 5 是 fail closed，不是通过。 |
| `[ratchet:tick.watermark_missing]` exit 3 | 第一次 tick 没给 `--since` | 用 `--since <ISO8601>` 跑一次建立水位线。 |
| `[ratchet:tick.dirty_ledger]` exit 6 | 账本有未提交改动 | 先提交，或故意重跑时加 `--allow-dirty`。 |
| `tick.window_too_wide` exit 4 | 窗口加 per-source overlap 超过 30 天 | 拆成 20 天以内的窗口；不要提高 `max_window_days`。 |
| 刚合并完 tick 找到 0 条 | 事件还在 per-source lag 窗口里 | 等 5–15 分钟重跑；水位线保证安全。 |
| tick 开的 PR 没有 CI | PR 是 `GITHUB_TOKEN` 创建的 | 加 `RATCHET_BOT_TOKEN`（fine-grained PAT）后重跑。 |
| `ratchet init` 没生成 workflow | v0.1 只建账本 | 第二步复制三个模板。 |

退出码是契约：`0` OK、`2` 用法、`3` 数据/配置、`4` 策略不满足、`5` 外部证据拿不到、`6` 冲突。
脚本按退出码分支，不要解析英文文本。

---

## 做完的样子

- `main` 上 `ratchet ledger lint` exit 0。
- `ratchet gate verify --sha <坏 SHA>` exit 4；`--sha <绿的 head>` exit 0。
- `docs/ticks/` 里有一份覆盖率 100%、findings 带证据链接的报告。
- `Reviewed-head:` 过期的 PR 是红的；再 push 会让旧值失效。
- tick 按计划跑，只有出现新证据时才开 PR。

完整文件地图和账本政策在 [`docs/ledger/README.md`](ledger/README.md)；门禁的判定顺序和残余缺口在
[`docs/gates.md`](gates.md)。
