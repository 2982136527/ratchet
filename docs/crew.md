# Crew run loop (v0.5)

> This page covers the v0.5 `ratchet crew` execution layer. The v0.2 shared-ledger crew mode it builds on (`init --crew`, `agents.yaml`, `CODEOWNERS`) is a different feature: [crew-mode.md](crew-mode.md).

v0.2 crew mode made several writers share one ledger. v0.5 adds the execution slice around it:
split a task, claim its file scope, work in an isolated worktree, record what was actually run, and
verify the exact head before the normal review and merge gates.

This is still git-only. No server, scheduler, database, or hosted queue is involved.

## Commands

```bash
ratchet crew plan demo \
  --title "Add the lease model" \
  --done "bun test test/crew-lease.test.ts" \
  --done "bunx tsc --noEmit" \
  --scope "src/crew/**" \
  --scope "test/crew-*.test.ts" \
  --out-of-scope "do not touch the review commands"

ratchet crew claim demo --owner MAGP-22
ratchet crew verify demo
ratchet crew release demo --owner MAGP-22
ratchet crew status
```

`plan` writes `docs/crew/tasks/<id>.yaml` with `done_when`, `scope`, `out_of_scope`, and `depends_on`.
`claim` acquires a lease for every scope, creates `crew/<id>` and a sibling worktree, and writes a
run skeleton at `docs/crew/runs/<id>.yaml` **inside that worktree**. The local claim record under
`.git/ratchet/crew/` lets `verify` find the worktree without repeating `--worktree`.

## Leases

A lease lives at `refs/ratchet/lease/<scope-hash>` and contains the scope, task, owner, generation,
and expiry. Acquisition is a `git update-ref` compare-and-swap; an existing unexpired lease held by another task wins, while the same owner and task can renew with `generation + 1`.
Expired leases can be taken over with `generation + 1`. Two scopes conflict when their literal path
prefixes overlap, so `src/crew/**` and `src/crew/lease.ts` cannot be held by different tasks.

Leases are local to the clone in this batch. Cross-machine leases need a push/fetch protocol and are
not claimed here. Code writes outside a lease are still possible; the lease prevents a second worker
from *claiming* the same scope, not a hostile process from editing the files.

## Evidence

`verify` replays every `done_when` command by default, in the worker worktree, and records each
command, exit code, duration, stdout/stderr tail, time, and exact head in the run file. A failed
command writes a failed run and exits 4; it does not quietly pass.

`--no-run` is the only evidence-only path. It requires an existing run whose commands are all green
and whose head equals the current head, then marks the run `verified: evidence-only`. It is for
auditing a recorded run, not for skipping verification.

After verification, the worker opens a PR; the Captain reviews the recorded evidence and the diff,
then the normal `ratchet review sign` / `ratchet merge` rules apply. Merging can be automated only
after review; `crew` never bypasses the review or gate checks.

## Current limits

- The lease ref is local, not pushed to the remote.
- `done_when` runs through `bash -lc`; Windows shells are not covered in this batch.
- `crew plan` records a GitHub issue number when given `--issue`, but does not create issues.
- Promotion and ledger mutation remain separate commands; `crew` writes tasks and runs only.
