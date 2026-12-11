## Goal

<!-- One sentence. Two sentences means the PR should be split. -->

## Done when

<!-- The observable acceptance condition, not "the code is written". -->

## Siblings

<!-- For a bug fix: grep hits for the same pattern and what happened to each. Write "0 hits" when there are none. -->

## Ran

<!-- Exact commands and results. A fix shows the red before and the green after. Write "not run" when you did not run it. -->

```text
$
```

## Broke manually

<!-- What you broke, deleted, or stopped by hand to exercise the failure path. Write "none" when there is none. -->

## Not tried

<!-- What you did not run, and why. Omission is not honesty. -->

## Risk

- [ ] low — isolated change, easy rollback
- [ ] medium — shared path, a reviewer must look at the blast radius
- [ ] high — workflow / secrets / auth / dependencies / data deletion / irreversible change

Blast radius:

## Agent

<!-- Tool / model / thread id for agent work; "human" otherwise. agent-pair needs the parseable Agent line below. -->
Agent: 

## Reviewed-head

<!-- Required. review.mode approval: the independent reviewer writes the full 40-character SHA in the review body or a PR comment. self-signed: the author fills it here and the workflow prints a warning. -->
Reviewed-head:

<!-- agent-pair 模式必填：复核线程的 code（与 Agent 行的作者线程不同）。 -->
Reviewed-by:
