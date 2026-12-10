# How Ratchet compares

Ratchet v0.1 is an execution and verification plane, not a code reviewer, a CI system, or an issue
tracker. This page compares it with the tools it is most often confused with.

The magpie column is based on `yetone/magpie` at main `1cc1b40a` (2026-12-11): `LESSONS.md` is
2,314 lines with a `reviewed-through` watermark and a three-date promotion rule, and
`docs/code-standards.md` is the promoted rule set. It is a strong single-author practice; Ratchet
keeps the same evidence-and-threshold lineage and makes it machine-checkable.

## English

| | Ratchet v0.1 | GitHub required checks | Review bot (CodeRabbit-class) | Issue tracker (Jira-class) | magpie-style LESSONS.md |
| --- | --- | --- | --- | --- | --- |
| **What it proves** | An exact commit was tested, the reviewed head matches, and the tag target is verified. | A workflow passed on a PR. | A model or rule set commented on a diff. | The state of a piece of work. | A lesson was written down and reviewed. |
| **Source of truth** | git: `ratchet.yaml` + YAML ledger | Platform settings | Vendor database | Vendor database | A Markdown file in git |
| **Blocks a release** | Yes, by exact SHA, fail closed | Merge only; a tag can still point anywhere | No | No | No; it is documentation |
| **Learns from incidents** | Evidence, dates, promotion threshold, guard check | No | Weakly, as comments | No | Yes, in prose |
| **Promotion gate** | 3 independent dates, or 1 S1 + a named second reviewer + a check | Not applicable | Not applicable | Not applicable | Author/editor judgment; repeat counts in prose |
| **Model in the loop** | No in v0.1; the tick is deterministic | No | Yes | No | Depends on the harness |
| **Survives a tool swap** | Yes: files + a CLI | Tied to GitHub | Tied to the bot | Tied to the vendor | Yes |

### What Ratchet does not do

- **It does not review code.** No diff comments, no style checks. Use a review bot or a human.
- **It does not manage work.** The ledger rejects assignees, due dates, priorities, and comment
  threads by design. Use your issue tracker.
- **It does not run your tests.** It reads the CI runs your repository already produced.
- **It does not auto-fix or auto-merge.** The tick can open a candidate PR; a human decides.
- **It has no hosted dashboard.** v0.1 is a CLI plus files in git. No SaaS, no database, no account.
- **It is GitHub Actions only.** GitLab, Bitbucket, Jenkins, and GitHub Enterprise are not supported
  in v0.1.
- **A green gate is not a good product.** It proves the exact tree passed the workflows you named; it
  cannot prove the design is right.

## 中文

| | Ratchet v0.1 | GitHub required checks | Review bot（CodeRabbit 类） | Issue tracker（Jira 类） | magpie 式 LESSONS.md |
| --- | --- | --- | --- | --- | --- |
| **证明什么** | 精确 commit 被测试过、评审的 head 一致、tag 目标已验证。 | 某个 workflow 在 PR 上通过。 | 模型或规则对 diff 发表了意见。 | 一项工作的状态。 | 一条经验被写下来并 review 过。 |
| **真相源** | git：`ratchet.yaml` + YAML 账本 | 平台设置 | 厂商数据库 | 厂商数据库 | git 里的 Markdown 文件 |
| **能拦发布** | 能，按精确 SHA，fail closed | 只拦合并；tag 仍可指向任何地方 | 不能 | 不能 | 不能；它是文档 |
| **从事故学习** | 证据、日期、晋升门槛、守卫检查 | 不会 | 弱：只留评论 | 不会 | 会，以散文形式 |
| **晋升门槛** | 3 个独立日期，或 1 个 S1 + 具名第二评审人 + 一条检查 | 不适用 | 不适用 | 不适用 | 作者/编辑判断；重复次数写在正文里 |
| **环路里有模型吗** | v0.1 没有；tick 是确定性的 | 没有 | 有 | 没有 | 取决于 harness |
| **换工具后还在吗** | 在：文件 + CLI | 绑在 GitHub 上 | 绑在 bot 上 | 绑在厂商上 | 在 |

### 我们没有的

- **不评审代码。** 没有 diff 评论、没有风格检查。那是 review bot 或人的事。
- **不做工作管理。** 账本按设计拒绝 assignee、due date、priority、评论线程。那是 issue tracker 的事。
- **不跑你的测试。** 它读仓库已经产生的 CI run，不是 CI 系统。
- **不自动修、不自动合并。** tick 可以开候选 PR；晋升什么、发布什么，由人决定。
- **没有托管面板。** v0.1 是 CLI + git 文件；没有 SaaS、没有数据库、没有账号。
- **只支持 GitHub Actions。** GitLab、Bitbucket、Jenkins、GitHub Enterprise 在 v0.1 都不支持。
- **绿门禁不等于好产品。** 它只证明这棵树通过了你点名的 workflow，证明不了设计是对的。

## Where the comparison is unfair in Ratchet's favour

Ratchet is new and small. Required checks and review bots are mature products with support,
integrations, and years of edge cases. Ratchet has none of that yet, and its v0.1 only supports
GitHub Actions. The honest reason to adopt it now is the exact-SHA release gate and the
evidence-carrying ledger, not feature breadth.
