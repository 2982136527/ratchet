# Crew mode — several writers, one ledger

Crew mode is for one repository written by several agents and at least one human. It does not add a
server or a scheduler. The coordination primitive stays git: branches, `CODEOWNERS`, required
reviews, and a ledger anyone can check out.

The 2026-12-11 v0.2 design draft (machine leases, claimed/bound identities, audit quotas) is kept as
[crew-mode-spec.md](crew-mode-spec.md) for its rejected options and reasoning; this page describes
what ships.

Crew mode ships in v0.2, which is not tagged yet; a v0.1 binary rejects `--crew`. `init --crew`
turns the files on. It implies `--github`, so it also writes the gate, reviewed-head, tick, PR
template, and ledger skeleton when they are missing.

```bash
ratchet init --crew --repo owner/name --owner-handle <github-login>
```

## What `--crew` writes

| File | Purpose |
| --- | --- |
| `docs/ledger/agents.yaml` | Registry of automation identities allowed to write the ledger. |
| `.github/CODEOWNERS` | One line per shard: `docs/ledger/shards/<name>.yaml @<shard-owner>`. Existing rules are preserved; only missing shard lines are appended. |
| `.github/workflows/ratchet-budget.yml` | Post-merge budget job: on a push to the default branch it runs `ratchet ledger lint --strict` with a `RATCHET_REF` shared with the other adopt workflows. |

A second `init --crew` is idempotent: the registry and workflow are skipped when identical, and
CODEOWNERS is only appended when a shard line is missing. `doctor` checks that the three files still
agree with `index.yaml`.

## The registry

```yaml
agents:
  - key: capy-ai
    kind: agent
    owner: "2982136527"
    github_handles: ["capy-ai"]
    scopes: ["docs/ledger/**"]
    added_at: "2026-12-11T00:00:00Z"
```

- `key` is a lowercase registry key, 2–64 characters. Entries name it in `author_agent`.
- `kind` is `agent`. Humans are not registered here; they write `created_by`, `reviewed_by`, and
  `verified_by` as GitHub handles.
- `owner` is the GitHub handle accountable for the agent.
- `github_handles` are the GitHub logins that count as this agent. At least one is required, a login
  belongs to one row, and `name[bot]` is allowed. `ledger promote` reads this list and nothing else
  to decide whether a reviewer is an agent.
- `scopes` are repository-relative globs. At least one is required.
- `added_at` is the UTC timestamp the identity was registered.

`init` seeds one row named `capy-ai` with `github_handles: ["capy-ai"]`, owned by the human handle
passed to `--owner-handle`. Rename it or add rows before another automation writes. The file has no
`schema_version`; only `agents` is accepted, and unknown keys fail lint.

`ledger.promotion.agent_handles` in `ratchet.yaml` is the pre-v0.2 way to say "this login is an
agent". It is deprecated: `ledger promote` no longer reads it, `ledger lint` and `ratchet doctor`
warn while it is non-empty, and v0.3 removes it. Move each login into `github_handles` on the agent's
row; an entry promoted after that records `review_basis: agent` again.

## Every write names its author

An agent-written entry records both fields:

```yaml
created_by: alice
author_agent: capy-ai
```

`ledger add` accepts `--author-agent <key>` (with or without `--from`). `created_by` stays the human
handle that ran the command; `author_agent` names the automation identity. Lint enforces:

| Code | Fails when |
| --- | --- |
| `agent.invalid` | The registry row is malformed (key, owner, scope, or timestamp). |
| `agent.unregistered` | An entry names an `author_agent` that is not in `agents.yaml`. |
| `agent.duplicate` | Two registry rows share one key. |
| `agent.self_review` | `review_basis: agent` and `verified_by` names the same agent that wrote the entry. |
| `agent.dual_role` | `reviewed_by` names the same agent as `author_agent`. |

An agent that checks its own work is `review_basis: self`. `review_basis: second-party` still means
two distinct GitHub logins proven online; two agents sharing one login can never produce it.

## Attestation is a pointer

Each ledger write is a git commit. The commit SHA pins the author, the time, and the exact bytes.
After the write lands, record it on the entry:

```yaml
attested_at_commit: 9f2c1e0b7a4d3c5e6f708192a3b4c5d6e7f80912
```

A follow-up commit that adds the pointer is allowed; edit the shard and run `ratchet ledger lint`
(there is no separate attestation command yet). Lint rejects anything that is not a full
40-character lowercase SHA (`attestation.invalid`); a missing pointer is not a lint error.

`ratchet ledger verify` re-checks promoted entries against GitHub:

```bash
RATCHET_GITHUB_TOKEN=... ratchet ledger verify
RATCHET_GITHUB_TOKEN=... ratchet ledger verify --strict
```

For every promoted entry it verifies:

1. Every evidence item still exists: Actions run, PR, issue, release tag, or commit.
2. `attested_at_commit` is a full SHA and that commit exists.
3. The commit author matches `author_agent` when set, otherwise `created_by`. A GitHub App login
   such as `capy-ai[bot]` matches registry key `capy-ai`.
4. The commit is an ancestor of the default branch.

| Code | Meaning |
| --- | --- |
| `verify.evidence_missing` | A referenced object is gone (deleted run, missing PR, deleted tag). |
| `verify.evidence_incomplete` | The evidence type has no ref (`sha`, `number`, `tag`, or `run_id`). |
| `verify.attestation_missing` | No `attested_at_commit`, or the named commit does not exist. Missing on the entry is a warning. |
| `verify.attestation_invalid` | The pointer is not a full 40-character lowercase SHA. |
| `verify.attestation_not_ancestor` | The commit is not on the default branch. |
| `verify.author_mismatch` | The commit author does not match `author_agent`/`created_by`. |
| `verify.author_unknown` | The commit has no author login or name. |
| `verify.api_error` | GitHub denied the request or returned a server error. |

Exit codes: `0` clean; `2` usage; `3` ledger/config unreadable; `4` any failure, or any warning with
`--strict`; `5` no token, GitHub error, or incomplete evidence. Unreadable evidence is never a pass.
Warnings do not fail a default run, so a repository can adopt the pointer incrementally; CI should
run `--strict` once the promoted entries carry attestations.

## Review ownership and the budget

`.github/CODEOWNERS` maps each shard file to the handle of its `index.yaml` owner role. With branch
protection set to require code-owner review, a shard cannot change without its owner. `doctor` compares
the two files and fails with `doctor.crew_codeowners_mismatch` when they disagree, or
`doctor.crew_codeowners_missing` when the file is absent.

The budget workflow is the only check that can see two merged PRs at once:

```yaml
on:
  push:
env:
  RATCHET_REF: <40-character SHA>
jobs:
  ratchet-budget:
    if: github.ref_name == github.event.repository.default_branch
    steps:
      - run: ratchet ledger lint --strict
```

The template pins the shared v0.1.5 ref, which predates `--budget`; full strict lint still fails on an
over-budget shard. Switch the step to `--budget --strict` in the pin-bump PR once the shared ref has
that flag. An over-budget shard is red on the default branch, with the shard, the overflow, and the split that
fixes it. The job is pinned by `RATCHET_REF`; `doctor` reports `doctor.crew_budget_missing` or
`doctor.crew_budget_unpinned` when the workflow drifts.

## What crew mode is not

- It is not a server, lock service, or work queue. Git is the only coordination state.
- It does not claim agents are trustworthy. It makes each contribution attributable and makes the one
  claim automation cannot prove — a second human — impossible to fake.
- It adds no cryptographic signing. Provenance comes from git history plus signed commits on the
  default branch; `ratchet ledger verify` checks the pointer, not a signature.
- It does not schedule ticks or assign work.

See [ADR-0005](decisions/0005-crew-ledger.md) for the decisions and [data-model.md](data-model.md) for
the file schema.
