# Contributing to Ratchet

Ratchet is pre-release. The command surface is intentionally small, and the process is part of the
product: this repository is expected to follow the rules it ships. Read this file before opening a
pull request.

## Before you start

1. Read [AGENTS.md](AGENTS.md). It is the router: it tells you which one document to read for your
   task, which command to run, and where the hard gates are.
2. Read [docs/code-standards.md](docs/code-standards.md). It has 15 rules, each with the incident it
   prevents. A PR that ignores them will be sent back.
3. Open the one YAML shard that matches your change under [docs/ledger](docs/ledger/README.md).
   Do not load the whole ledger into context.

## Setup

```bash
bun install
bun run build
bun test
bun run lint
make check
```

This repository is already initialized (`ratchet.yaml` and `docs/ledger/` are committed). In a new
repository, run `bunx ratchet init --repo owner/name --owner-handle <your-github-login>`; add
`--dry-run` to inspect the plan first. The bootstrap `init` creates the config and ledger skeleton
only; the four generated workflows from the PRD are not implemented yet.

`make check` runs the same lint, build, and test steps as the `ci` workflow.

The `postinstall` script links this repository's `bin` into `node_modules/.bin` so `bunx ratchet`
works locally. Bun does not create that self-link for the root package; the script is intentionally
small and only touches `node_modules/.bin/ratchet`.

## Branch and commits

- Branch from `main`: `feat/<topic>`, `fix/<topic>`, or `docs/<topic>`.
- One PR, one behavioral goal. Split refactors, formatting, and renames out of fixes (R1).
- Write a commit body when the change is not obvious: what you ran, what you broke by hand, what you
  did not try (R7).
- Agent-written commits must carry an attribution trailer; the PR must say which tool, model, and
  thread produced the change (R13). Never impersonate a human or another agent.
- Do not commit `node_modules/`, `dist/`, secrets, tokens, credentials, or customer data.

## Pull requests

Use the template. The fields that block a merge:

- **Reviewed-head** — a full 40-character SHA equal to the current PR head. If you push after review,
  the old value is stale and the check turns red. Re-review and update it (R6).
- **Ran**, **Broke manually**, **Not tried** — the negative space. "Not run" is an acceptable answer;
  omitting it is not (R7).
- **Siblings** — for a bug fix, run `grep -rn` for the pattern and list every call site and its
  treatment. Write `0 hits` if there are none (R2).

Also:

- A test for a fix must fail on the old code. Paste the red and the green output in `Ran:` (R3).
- If the change affects user-visible behavior, update **both** `README.md` and `README.zh-CN.md`.
  The `readme-pair` check fails when only one changes.
- Keep the diff reviewable. Do not reformat or rename unrelated files.

## Testing

- `bun test` must pass. New behavior needs a test, or a written reason why it cannot be tested and a
  manual check that was actually performed (R3, R7).
- Never weaken, rename, or delete an existing test to make a change pass. If the test is wrong, say
  why in the PR and change the test in its own commit (R10).
- Tests must clean up processes, temp directories, ports, and files. Do not use fixed sleeps as
  synchronization (R10).
- A flaky test is a finding, not noise. Quarantine it with an owner and an expiry date; do not skip
  it forever.

## Changing a rule

Rules are code. A new or changed rule needs a decision record in
[docs/decisions](docs/decisions/), the evidence that justifies it, an owner, a review date, and a
second reviewer who is not the author. The bootstrap exception for the 15 founding rules is recorded
in [ADR-0001](docs/decisions/0001-bootstrap.md); it does not apply to new rules (R14).

Lessons start as `candidate` in the ledger. The author of a change may add evidence; only the rule
owner promotes. A promotion needs three independent dates, or one S1 incident plus a blameless
review, and a `reviewed_by` who is not the author. See [docs/ledger/README.md](docs/ledger/README.md).

## Review and merge

- `ci`, `reviewed-head`, and `readme-pair` must be green on the current head. A cancelled run is not
  green. `gate verify` currently exits 5 after local checks because the GitHub evidence adapter is
  not wired up; exit 5 is not a pass.
- Merge with `gh pr merge --match-head-commit <Reviewed-head>` or an equivalent merge queue. Do not
  merge a head that was not reviewed.
- Resolve review threads; do not merge with an open objection.
- High-risk changes (workflows, credentials, auth, permissions, dependencies, release scripts,
  destructive data changes) need a named human reviewer after the last push (R12). Agents must not
  merge their own high-risk work.

## Releases

Do not run `git tag` or `gh release create` locally. The only sanctioned entry point is:

```bash
gh workflow run release-gate.yml -f sha=<40-hex> -f tag=vX.Y.Z -f dry_run=true
```

Run with `dry_run=true` first. The gate verifies that the exact SHA is an ancestor of `main` and has a
completed, successful `ci` **push** run; only a non-dry run builds and creates the tag. `gate verify`
itself currently exits 5 until the GitHub adapter lands; the workflow uses `gh api` for the same
predicate. See [docs/gates.md](docs/gates.md).

## Security

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md).

## Code map and dependencies

Keep the dependency direction one-way: `cli -> {config, gate, ledger, tick}`, `tick -> ledger`, and
nothing else. Domain modules stay pure and take their inputs as arguments. `bun run lint` checks for
cycles and for non-CLI modules importing the CLI layer (R15). If you need a new edge, update
[docs/architecture.md](docs/architecture.md) first.

## What gets rejected

- A PR without a test, or without a written reason and a manual check.
- A fix that only covers the call site in the report (R2).
- A `Reviewed-head` that does not match the current head.
- A behavior change that updates only one README.
- Secrets, credentials, or customer data anywhere in the diff.
- A direct push to `main`, a manual tag, or a merged high-risk change without a named human.
