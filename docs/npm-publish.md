# npm 发布（publish-npm）

npm 的版本号是不可复用的：`@ratchet-dev/cli@0.1.2` 一旦发布，就永远是这份字节。
所以这条流水线不是“能打包就发”，而是**只发一个已经被门禁验证过的 release tag**。

## 1. 入口

`.github/workflows/publish-npm.yml`，job 名 `publish @ratchet-dev/cli`。

两种触发：

- `release: published`：有人用 PAT / GitHub App 创建并发布 release 时自动跑。
- `workflow_dispatch`：输入一个已存在的 tag，例如 `v0.1.3`。

**为什么 release-gate 还要显式 dispatch：** 用仓库自己的 `GITHUB_TOKEN` 创建 release
不会再触发 `release: published`（GitHub 防递归）；`release-gate` 的 release job 在
验证完资产后执行：

```bash
gh workflow run publish-npm.yml --ref main -f tag="$TAG"
```

`workflow_dispatch` 是 `GITHUB_TOKEN` 仍能启动的少数事件之一。没有这一步，自动发布是
一个永远不会触发的死触发器。

手动补发：

```bash
gh workflow run publish-npm.yml --ref main -f tag=v0.1.3
gh run watch
```

## 2. 守卫（按顺序，任一失败即红，不发布）

1. tag 形如 `vX.Y.Z`；拒绝 prerelease tag（`v0.3.0-rc.1` 之类不能占据 `latest`）。
2. checkout 出来的 `HEAD` 必须等于 `refs/tags/<tag>^{commit}`（annotated tag 会解引用）。
3. 该 commit 必须是 `main` 的祖先（tag 不能打在侧分支上）。
4. `npm/package.json` 的 `name` 必须是 `@ratchet-dev/cli`：`v0.1.2` 的树还叫 `@ratchet/cli`，
   会被这条拒绝——它不能用来发新名字的包。
5. `v$(npm/package.json version)` 必须等于 tag：`v0.1.3` 只能发 0.1.3。
6. `bun src/cli/index.ts gate verify --sha <sha> --require-ancestor` 必须 exit 0：
   精确 SHA 上有 `completed / success` 的 **push** `ci` run，且 SHA 在 main 上。
   证据拿不到是 exit 5，不是通过。

**为什么不用 `gate verify --tag`：** `--tag` 的语义是“这个 tag 必须还不存在”（发版前的检查）；
发布流水线里 tag 已经存在，用了会得到 `gate.tag_exists`（exit 4）。tag 与 SHA 的一致性由
第 2 步的 git 检查承担。这一点在 [#14](https://github.com/2982136527/ratchet/pull/14) 里确认过。

守卫的本地负例（临时 clone，不推任何 tag）：

| 场景 | 结果 |
| --- | --- |
| tag 指向 82b21ba，checkout 是 060b564 | exit 1，消息给出两个 SHA |
| checkout 02cca36（改名前）且 tag 指向它 | exit 1，`ships @ratchet/cli, not @ratchet-dev/cli` |
| tag v0.1.3，package.json 仍是 0.1.2 | exit 1，提示 bump 版本走单独 PR |
| tag v0.1.3-rc.1 | exit 1，拒绝 prerelease |
| tag 打在 PR head ae44b8f 上 | exit 1，`is not an ancestor of main` |

`gate verify` 的负例：PR head（不在 main、只有 PR run）exit 4 `gate.not_ancestor`；
`v0.1.2` 的 merge commit `02cca36` exit 0（`ci` push/main completed/success）。

## 3. 认证：先用 token，再切 OIDC

workflow 按这个顺序选认证，并在日志里只打印用的是哪一种（**永不打印 token 本身**）：

1. `NPM_TOKEN` secret 存在 → `NODE_AUTH_TOKEN` 交给 npm。
2. secret 为空且 `ACTIONS_ID_TOKEN_REQUEST_URL` 存在（`id-token: write` 生效）→
   OIDC trusted publishing，同时要求 npm CLI >= 11.5.1（Node >= 22.14；workflow 用 Node 24）。
3. 两者都没有 → exit 1，消息告诉你要加 secret 还是配 trusted publisher。

### 3.1 首次发布：NPM_TOKEN

1. npmjs.com → Access Tokens → **Granular Access Token**，权限 `Read and write`，
   包范围限定 `@ratchet-dev`（组织 token 需要组织 owner 权限）。
2. GitHub 仓库 Settings → Secrets and variables → Actions → New repository secret：
   `NPM_TOKEN`。
3. 触发 `publish-npm`（见上）。

首次发布必须用 token：trusted publisher 是在**已存在的包**的设置页里配置的，包还不存在时
没有那个入口。

### 3.2 之后切 trusted publishing（OIDC）

1. npmjs.com → `@ratchet-dev/cli` → Settings → **Trusted Publisher** → GitHub Actions，
   按 workflow 里的实际值填：
   - Organization or user：`2982136527`
   - Repository：`ratchet`
   - Workflow filename：`publish-npm.yml`（只写文件名，带 `.yml`）
   - Environment name：留空（workflow 没有用 environment）
   - **Allowed actions：必须勾上 `npm publish`。** 2026-09-03 之后新建的 trusted publisher
     默认只允许 `npm stage publish`；不勾这一项，OIDC 会被拒绝。
2. 用 OIDC 成功发一次（可以先发下一个 patch 版本验证）。
3. 删除 `NPM_TOKEN` secret：之后 token 不再被使用；留着只是多一个长期凭据。

**已知风险：** [npm/cli#9969](https://github.com/npm/cli/issues/9969) 报告过部分仓库的
immutable OIDC subject claims 会让 OIDC 换 token 时报 `package not found`。如果第一次 OIDC
发布出现 404 且 token 已删：先把 `NPM_TOKEN` 加回来恢复发布，把 run 链接记进 release issue，
再查 npm 侧修复；不要在 workflow 里改 claim 或加 `--force`。

## 4. 发布的确切产物

```bash
bun run pack:npm
# build-npm.ts → npm pack → check-npm-tarball.ts
# 产出 ratchet-dev-cli-<version>.tgz；断言 yaml 许可、files[] 条目、无运行时依赖

npm publish ./npm --access public --provenance --tag latest \
  --registry https://registry.npmjs.org
```

- `npm publish ./npm` 会跑 `prepack`（同一个 commit 上重建 bundle）。本地
  `npm publish ./npm --dry-run` 的 shasum 与 `pack:npm` 产物的 shasum 相同
  （`b4914b0…`），所以被断言的就是被发布的字节。
- `--provenance` 需要 `id-token: write`；仓库必须 public。
- `--access public` 是 scoped 包的必须项（默认是 restricted）。
- `--registry` 显式指向 npmjs.org，避免 runner 上的镜像/代理配置改变目标。

## 5. 第一次 npm 发布是下一个 release，不是 v0.1.2

`v0.1.2` 的 tag 树（`02cca36`）里包名还是 `@ratchet/cli`，改名在 #14 才合入（`060b564`）。
tag 不可移动，所以：

- 不要 `gh workflow run publish-npm.yml -f tag=v0.1.2`：name 守卫会红。
- 第一次 npm 发布随下一个 release tag（例如 `v0.1.3`）走：先 bump 版本 → PR → 合入 main →
  `release-gate` 发布 → 它 dispatch `publish-npm`。
- README / site / release body 在第一次真正发布之前保持 “npm — coming soon”；
  发布成功后单独一个 PR 把安装命令改成 `npm i -g @ratchet-dev/cli`（中英同步，`readme-pair` 会拦）。

已发生：

- 第一次发布是 **`v0.1.3`**（2026-12-10T23:00:25Z）。包当时是 restricted，PR #18 改成 public 之后
  才用 run `48668668380` 证明匿名可装。
- **`v0.1.4`** 是第二次、也是第一次全绿走完的一次：`publish-npm` run `48685576721` 发布 `0.1.4`，
  provenance 是 `slsa.dev/provenance/v1`，`dist-tags.latest = 0.1.4`。
- README 在合并 v0.1.4 之前就改成了 `npm install -g @ratchet-dev/cli`，但 **`scripts/release-body.ts`
  里那句 “npm — coming soon” 没有跟着删**，所以 v0.1.4 的 release notes 发出时仍写着
  “not on the registry yet”。同批修掉。

## 6. 失败恢复

- `EPUBLISHCONFLICT`（版本已存在）：同一版本不可重发。修前进，发下一个 patch；不要删 release、
  不要移动 tag、不要 `--force`。
- `401 / 403 / ENEEDAUTH`：检查 `NPM_TOKEN` 是否存在/过期、是否有 `@ratchet-dev` 写权限；
  或 trusted publisher 的 org/repo/workflow 文件名是否与 workflow 完全一致。
- 守卫失败：按消息修——版本 bump 走新 PR，tag 不动；旧树就发布新的 tag。
- release 已创建但 npm job 失败：release 保留，补发用 dispatch；记录 run 链接。

## 7. 验证

本地（不发布）：

```bash
npm publish ./npm --dry-run --access public --registry https://registry.npmjs.org
# 应显示 @ratchet-dev/cli@<version>、5 个文件、tarball shasum
```

真发布之后：

```bash
npm view @ratchet-dev/cli@<version> version dist.integrity dist.tarball
npm view @ratchet-dev/cli dist-tags
```

npmjs.com 的版本页应显示 provenance（由 `publish-npm.yml` 在公开仓库上签名）。

发布后立刻查会看到两种 404，含义完全不同，都不能直接当成“发布失败”：

- **packument 根 404**（`registry.npmjs.org/@ratchet-dev%2fcli`）→ 包是 restricted，不是延迟；
  修法是 PR #18 那条（改包可见性，再用匿名 `npm view` 证明）。
- **根 200、版本 manifest 404**（`.../cli/<version>`）→ registry 复制延迟。v0.1.4 的发布在 `00:54:07Z`，
  版本 URL 到 `00:56:18Z` 才变 200。带随机 query 轮询版本 URL
  （`?cb=$(date +%s%N)`），不要只看一次就判失败。

## 8. 安全边界

- `NPM_TOKEN` 只存在于仓库 secret，不写进 workflow、PR、日志、测试夹具。
- `id-token: write` 只给 `publish-npm` 的这个 job；`release-gate` 拿的是 `actions: write`
  用来 dispatch，不碰 npm 凭据。
- 发布 workflow 不做 `npm publish --dry-run` 的“预演后真发”两步：dry-run 与真发在同一 run 里
  没有额外保证，真正的预演在本地和 CI 的 tarball 断言里。
