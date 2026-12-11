# ADR-0003 — required check 名称：保留 `ci` / `reviewed-head` / `readme-pair`

- 日期：2026-12-11
- 状态：accepted
- Owner：Captain（magpie调研团长），实现：MAGP-11
- 关联：PR #2、[prd-v0.1.md §6.1/§6.2/§10](../prd-v0.1.md)、[gates.md](../gates.md)、
  [cli.md §13](../cli.md)

## 背景

PRD §6.1/§6.2 把 `ratchet-gate`、`ratchet-reviewed-head` 写成 `ratchet init` 生成物和
required checks 的契约；bootstrap 仓库实际用的是 `ci`、`reviewed-head`、`readme-pair`。
两者不一致。可选做法有两条：

1. 把仓库里的 workflow/job 改名为 PRD 的名字；
2. 保留现有名字，把 PRD 的 §6 明确为“目标契约”，并写清 bootstrap 过渡。

Captain 在 2026-12-11 选择第 2 条。本 ADR 记录理由与迁移条件。

## 决策

**保留 `ci`、`reviewed-head`、`readme-pair` 作为当前 required checks，不改名。**
`ratchet-gate` / `ratchet-reviewed-head` 仍是 `ratchet init` 的目标生成物和 PRD 的目标契约。
PRD 增加“bootstrap 过渡”说明；仓库文档说明实际检查名。

## 理由

1. **`ci` 和 `ratchet-gate` 不是同一个谓词。** `ci` 跑 lint、test、build，并产出精确 SHA 的
   completed/success 证据；`gate verify` 查询的正是这份证据。`ratchet-gate` 是 PR 时的消费者，
   调 `ratchet gate verify`。把 `ci` 改名成 `ratchet-gate` 会把“证据生产者”和“证据消费者”
   混成一个名字，反而让 `gate verify` 的查询口径失去意义。
2. **改名会短暂移除 required check。** 先删旧名再加新名，窗口内 GitHub 显示
   “3 of 3 required status checks are expected”，所有 PR 卡住；先加新名则要等新 workflow
   在 main 上跑过一次才有 check context。这个仓库是单人维护，卡住后没有第二个人能快速修
   ruleset。安全顺序只能是“加新名 → 等新名在 PR 上绿 → 删旧名”，不能反向。
3. **`reviewed-head` / `readme-pair` 已经是精确谓词。** 前者校验 PR body 最后一个
   `Reviewed-head` == 当前 head；后者校验两份 README 一起改。`ratchet-reviewed-head` 只是
   未来生成物的名字，现在改名没有行为收益。
4. **PRD §6 首先是 `init` 生成物的契约，不是这个 bootstrap 仓库的自我描述。** 仓库需要的是
   把差异写清楚，而不是为了字面一致去动已生效的门禁。

## 后果

- `docs/prd-v0.1.md` §6.1、§6.2、§10 增加 bootstrap 过渡说明：当前 required checks 是
  `ci`、`reviewed-head`、`readme-pair`；目标仍是 `ratchet-gate`、`ratchet-reviewed-head`。
- `docs/cli.md` §13 的 `ratchet-gate.yml` 示例保持目标契约不变，仅加一句过渡指向本 ADR。
- `docs/gates.md` 继续保持“实际仓库”的描述，并链接本 ADR 与 0002。
- 不改 workflow、不改 ruleset、不改 job 名；PR #2 的合并条件不受影响。

## 迁移条件（未来做，不在本次）

1. `ratchet-gate.yml` 存在于 main，且它的 check context 名为 `ratchet-gate`；
2. 该 check 至少在一个 PR 上跑绿一次；
3. 把 `ratchet-gate` 加入 required checks，观察一个发布周期；
4. 再决定是否把 `ci` 从 required checks 移除——但 `ci` workflow 必须保留，因为它是
   release-green 的证据源；
5. `ratchet-reviewed-head` 用同样顺序替换 `reviewed-head`；`readme-pair` 若要并入 docs 检查，
   也必须先加新检查再删旧检查。

## 复核

2027-03-11，或第一次真实 v0.1 发布后，以先到者为准。若到那时 `ratchet-gate.yml` 仍未落地，
保持现状，不为了“和 PRD 一致”而改名。
