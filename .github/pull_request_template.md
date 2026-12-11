## Goal

<!-- 一句话。写得出两句就说明该拆 PR（R1）。 -->

## Done when

<!-- 可观察的验收条件；不是“代码写完”，而是“什么行为/输出证明它好了”。 -->

## Siblings

<!-- 修 bug 必填：grep 命中的兄弟调用点，每个写处理方式；没有就写 0 hits（R2）。 -->

## Ran

<!-- 精确命令 + 结果。修复类必须同时贴“修复前红”和“修复后绿”（R3）。没跑写 not run（R7）。 -->

```text
$
```

## Broke manually

<!-- 你手动改坏/点坏/删掉/停掉了什么来验证失败路径；没有就写 none（R7）。 -->

## Not tried

<!-- 没跑什么、为什么。没跑是诚实，省略是隐瞒（R7）。 -->

## Risk

- [ ] low — 隔离改动，回滚容易
- [ ] medium — 共享路径，需要 reviewer 看影响面
- [ ] high — workflow / 密钥 / 认证 / 依赖 / 数据删除 / 不可逆变更 → 需要命名人类 reviewer（R12）

影响面：

## Agent

<!-- agent 写的：工具/模型/线程 id；人写的：human（R13）。agent-pair 需要下面这行可解析的 Agent 行。 -->
Agent: 

## Reviewed-head

<!-- 必填：评审者在最后一次 push 之后填写完整 SHA；push 后不更新会红（R6）。 -->
Reviewed-head: 

<!-- agent-pair 模式必填：复核线程的 code（与 Agent 行的作者线程不同）。 -->
Reviewed-by:
