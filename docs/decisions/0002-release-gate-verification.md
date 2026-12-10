# ADR-0002 — release-gate 合入后端到端验证

- 日期：2026-12-11
- 状态：accepted
- Owner：release-owner
- 关联：PR #2（squash commit `a769300a4cb80923543b7c699a0d13acc2296780`）、
  [gates.md](../gates.md)、[prd-v0.1.md §6](../prd-v0.1.md)

## 背景

bootstrap PR 合入前，`release-gate.yml` 不在默认分支，`gh workflow run` 无法 dispatch；
也没有真实 tag 触发 tag-push 路径。PR #2 的 `Not tried` 因此明确写了“tag 端到端未验证”。
本 ADR 记录合入后的四条实际运行结果。任何一条失败都应视为 blocker；四条全部通过。

## 已验证的路径

主 SHA：`a769300a4cb80923543b7c699a0d13acc2296780`
`ci` push run：[48632599253](https://github.com/2982136527/ratchet/actions/runs/48632599253) —
`completed / success`，这是 release-green 的证据。

### 1. 负例：未验证 SHA + dry_run=true（应红，不建 tag）

```bash
gh workflow run release-gate.yml \
  -f sha=1b1bedc667a14fdb0e36a12c38a95fc93e18f5e1 \
  -f tag=v0.0.1-alpha \
  -f dry_run=true
```

- Run [48632704078](https://github.com/2982136527/ratchet/actions/runs/48632704078)：`failure`。
- `verify exact SHA` 失败，消息：
  `release-gate.yml does not exist at 1b1bedc667a14fdb0e36a12c38a95fc93e18f5e1; refusing to tag a tree with no gate`
- `build` / `create tag` 均 `skipped`；tag 不存在（`git ls-remote --tags` 为空，API 404）。

> 说明：这个 SHA 是 main 的祖先，但早于 bootstrap，所以先在“树里有门禁”这一步被拒绝。
> 它没有走到 “no completed green ci push run” 分支；该分支由单元测试的 fake deps 覆盖
> （`gate.not_green`），不是本次实际 API 验证。

### 2. 正例：main HEAD + dry_run=true（应绿，不建 tag）

```bash
gh workflow run release-gate.yml \
  -f sha=a769300a4cb80923543b7c699a0d13acc2296780 \
  -f tag=v0.0.1-alpha \
  -f dry_run=true
```

- Run [48632814628](https://github.com/2982136527/ratchet/actions/runs/48632814628)：`success`。
- `verify exact SHA` 通过（精确 SHA 的 `ci` push run = 48632599253）。
- `build` / `create tag` 均 `skipped`；tag 仍不存在。

### 3. dispatch 创建 tag：dry_run=false（验证 create-tag + artifact）

```bash
gh workflow run release-gate.yml \
  -f sha=a769300a4cb80923543b7c699a0d13acc2296780 \
  -f tag=v0.0.1-alpha \
  -f dry_run=false
```

- Run [48632936866](https://github.com/2982136527/ratchet/actions/runs/48632936866)：`success`。
- `verify exact SHA` → `build standalone binary` → `create tag` 三步全部成功。
- Tag `v0.0.1-alpha` 指向 `a769300a4cb80923543b7c699a0d13acc2296780`
  （`GET /git/ref/tags/v0.0.1-alpha`，lightweight tag，type=commit）。
- Artifact `ratchet-linux-x64`，52,487,030 bytes，`expired=false`
  （`GET /actions/runs/48632936866/artifacts`）。
- 注意：用 `GITHUB_TOKEN` 创建 tag 不会触发新的 workflow run（GitHub 防递归），
  所以这个 path 的 build/artifact 在同一 dispatch run 里完成，不会再有 tag-push run。

### 4. tag push：人工 annotated tag（验证 tag-push 再验证 + artifact）

```bash
git tag -a v0.0.1-beta a769300a4cb80923543b7c699a0d13acc2296780 \
  -m "Ratchet v0.0.1-beta verification tag"
git -c http.version=HTTP/1.1 push origin v0.0.1-beta
```

- Run [48633137103](https://github.com/2982136527/ratchet/actions/runs/48633137103)：`success`。
- `verify exact SHA` 与 `build standalone binary` 均成功；`create tag` 对 push 事件不适用，`skipped`。
- Tag `v0.0.1-beta` 是 annotated tag（tag object `7e42c7ffcc34576df6ea42dcd822e97235c3438e`），
  dereference 到 commit `a769300a4cb80923543b7c699a0d13acc2296780`。
- Artifact `ratchet-linux-x64`，52,487,030 bytes，`expired=false`
  （`GET /actions/runs/48633137103/artifacts`）。
- 这是 tag-push 路径的真实运行；它同时证明了 annotated tag 的 `^{commit}` 解析可用。

## 结论与限制

- **dispatch create-tag 与 tag-push 两条路径都已跑通**；负例与正例 dry-run 都符合预期。
- 没有创建 GitHub Release：v0.1 bootstrap 的 `release-gate` 只 build + upload Actions artifact，
  没有 `gh release create`。因此“资产”目前指 Actions artifact，不是 release asset；
  发布 release 是 v0.1 后续实现。
- 有两个 pre-release tag 指向同一个 squash commit：`v0.0.1-alpha`（dispatch 创建）与
  `v0.0.1-beta`（人工 tag push 创建），用于分别验证两条路径。tag 不可 update；
  不要删除或移动它们，保留作审计证据。
- 负例是在“树里有门禁”这一步失败的，不是 `gate.not_green` 的真实 API 负例；后者仍由
  `bun test` 的 fake deps 覆盖。若要让真实 API 也覆盖 not_green，需要制造一个 main 上
  cancelled/failed 的 `ci` push run，成本高于收益。
- `actions/checkout@v4` 在 run 日志里有 Node.js 20 deprecation 警告；不影响结果，
  但升级到 v5 应作为独立的依赖升级 PR（R12 高危改动）。
