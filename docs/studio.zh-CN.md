# Studio：把账本变成一页离线 HTML

Studio 是渲染器，不是应用服务器。它读 `ratchet.yaml`、`docs/ledger/**` 和 `docs/ticks/*.json`，
写出一个自包含的 `index.html`，外加生成它的 JSON 快照。它从不写账本，也不调用网络。

本仓库的发布页是
[2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/)。站点用相对
路径链接过去，fork 或本地预览都不需要写死域名。

## 构建

```bash
bun install
bun src/cli/index.ts studio build                 # docs/studio/index.html + ledger.json
bun src/cli/index.ts studio build --out /tmp/studio --lang zh
```

- 默认写到 `docs/studio/`。`--out <dir>` 把两个文件写到别处；`--lang en|zh` 只切换页面外壳语言，
  数字不变。
- 先 `bun run build`，再 `./dist/ratchet studio build`，是打包后二进制的用法。
- 账本没有 lint 错误时 exit `0`。有错误时仍会渲染页面并 exit `4`；坏账本显示成一份 findings
  列表，不是空白页。`ratchet.yaml` 缺失或损坏时 exit `3`。

## 本地服务

```bash
bun src/cli/index.ts studio serve --port 4173
```

`serve` 只绑定 `127.0.0.1`，提供 `/`（HTML）和 `/ledger.json`，每个请求都重新构建。它不写文件；
在另一个终端改账本，刷新即可。`--port 0` 选一个空闲端口，Ctrl-C 退出。这是本地阅读工具，不是
托管产品：没有账号、没有数据库、没有写入。

## 五个区各回答什么

| 区块 | 回答的问题 |
| --- | --- |
| **State** | 我在看哪个仓库、哪种复核模式？有没有第二写者？schema 和最近 tick 是什么？每个分片和整个会话离预算还有多少？有哪些 lint findings？ |
| **Entries** | 每条 entry 的 statement、状态、分片、class key、严重度、复核来源和签署人是什么？证据链到哪里？退役日期是什么？有没有守卫覆盖？ |
| **Candidates** | 哪些还是候选，已有几个不同日期，离晋升还缺什么（`3 dates` 或 S1），最近哪次 tick 看到过它？ |
| **Ticks** | 最近六次 tick 报告实际扫了哪个窗口，产出多少发现和候选，跳过了什么、为什么，覆盖率多少，连续窗口漂移多少？ |
| **Audit** | 七个审计指标的值、分子/分母、数据源分别是什么？用哪条命令重算？哪些指标是 gap？ |

State 区同时渲染 lint findings；红色 finding 不会被藏到审计表后面。

## 为什么数字与 CLI 一致

Studio 不重新实现指标：

- 它调用与 `ratchet ledger lint` 相同的 `analyzeLedger`。
- 它调用与 `ratchet audit` 相同的 `runAudit`，参数是 `offline: true`。
- 计数、复核统计、分片预算、候选都是这两个结果的投影；页脚会打印生成它的
  `ratchet audit --offline --json` 与 `ratchet ledger lint --json`。

`test/studio.test.ts` 在 fixture 账本上证明：页面上的 audit 指标必须等于
`ledger audit --offline --json`，计数与 violations 必须等于 `ledger lint --json`。如果 Studio
的数字和这两条命令任一不一致，错的是 Studio。

页面故意用 `--offline`：需要联网的指标显示为 `—`/`unknown` 并附 gap 原因，绝不伪造 0。所以
在线的 `ratchet audit` 可能显示一个值、页面显示 gap；页脚写清了页面用的是哪条命令。

确定性也是契约：构建的「现在」取账本文件里最新的时间戳，不取墙钟，所以同一棵树两次构建字节级
一致。CI 的 `studio-drift` job 会重建 `docs/studio`，提交的文件不一致就失败。

## 绿色、琥珀色、红色分别代表什么

- **绿色** — `second-party` 复核（两个不同的 GitHub 登录，且在线证明）、分片在预算内，或审计指标
  状态为 `ok`。
- **琥珀色** — `self-recorded` 或 `agent review — not a second person`。这是诚实标签，不是失败。
  在一个只有一个写者的 `self-signed` 仓库里，已晋升条目通常是琥珀色：页面在说「没有第二个人证明
  过」，这句话是正确的。页头会数出缺少第二方的条目数，但从不把它们称为 approved。
- **红色** — lint 错误、分片超预算，或审计阈值不满足。红色表示账本坏了，而不只是未被证明。

`self-signed` 仓库不是 Studio 的 bug。它表示工作流只能验证作者自己的签名；琥珀色提醒读者不要把
它当成独立复核。

## 体积

已提交的快照故意做得很小：`docs/studio/index.html` 约 30 KB，`docs/studio/ledger.json` 约 33 KB
（合计 62,903 字节），远低于 300 KB 预算。CSS 和过滤脚本内联；没有 CDN、字体、图片或压缩依赖。
`test/studio.test.ts` 也把这两个文件锁在预算内，避免以后改渲染器时悄悄变大。

## 本文使用的数字快照

下面的示例数字来自
`47ee992719faa3b178e11e11ccb4aa58bb38d0f6`（Studio 第一期合并后的 main）：

- **16 条 entry**、**3 条 promoted**、13 条候选、3 条规则、0 个守卫、7 个分片。
- **3 条 agent 复核**、0 条自记录、0 条第二方。
- `review.mode: self-signed`，一个 owner handle，还没有 tick 报告。

这一快照下页面的诚实提示是
`3 of 16 entries have no second-party review (0 self-recorded, 3 agent-reviewed)`。
这些是快照，不是常量：账本变化后重建页面，并同步更新本节。

## 不做什么

Studio 不是托管面板、不是编辑器，也不是第二个真相来源。它不晋升规则、不改条目、不开 PR、不合并
任何东西。站点入口只是入口；离线页面才是产品。
