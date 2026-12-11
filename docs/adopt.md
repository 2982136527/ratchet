# Adopting Ratchet in an existing repository

> Written against `ratchet 0.4.0` (tag `v0.4.0`).
> Scope: one GitHub repository that already uses GitHub Actions. Private repositories work with a token.
> Time: about five minutes for the two-command path. Nothing here is destructive; you can stop after
> any step and inspect what changed.

**What you get when you finish**

- `ratchet gate verify` refuses to release a tag on an exact SHA that has no completed, successful
  `ci` push run on the default branch.
- `docs/ledger/` holds candidate lessons with evidence and a hard budget; `ratchet ledger lint`
  makes an over-budget ledger a red check, not a warning.
- `ratchet tick run` reviews merged work by watermark, writes candidates, and never promotes them. With `--issues`, each candidate gets a GitHub issue that closes when the candidate is promoted or retired.
- `ratchet doctor` tells you, in one screen, which of the above is wired and which is still missing.

**Prerequisites**

- A GitHub repository with Actions enabled.
- Admin permission if you want to make the new checks required. The workflows still run without it.
- [Bun](https://bun.sh) ≥ 1.4 locally and in CI.
- A token that can read Actions, checks, issues, and pull requests (`GH_TOKEN`,
  `GITHUB_TOKEN`, or `RATCHET_GITHUB_TOKEN`). `--issues` additionally needs `issues: write`.
  Every command falls back to `gh auth token`, so a logged-in `gh` is enough locally; in CI set
  `RATCHET_NO_KEYRING=1` and pass the token explicitly.

If you want to see the finished state before touching your own repository, read
[`2982136527/ratchet-example`](https://github.com/2982136527/ratchet-example): it has the ledger,
the tick report, and a real gate run that exits 4 on an untested SHA.

---

## Step 1 — Install the CLI

The fastest route downloads the release binary and verifies its checksum:

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
ratchet version
```

Expected output:

```text
0.4.0
```

Windows:

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**npm — Node >= 20.** `@ratchet-dev/cli` is on the registry:

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

Without a global install, prefix every command with `npx @ratchet-dev/cli`.

**From source**, if you want the exact commit this guide was written against:

```bash
git clone https://github.com/2982136527/ratchet.git "$HOME/src/ratchet"
cd "$HOME/src/ratchet"
git checkout 933614647e2a9b788ca78efbd9f45869c4f9c2f5
bun install
bun run build
export PATH="$HOME/src/ratchet/dist:$PATH"
```

**In CI**, do not copy a `node_modules` folder. Each Ratchet workflow builds a pinned commit inside
the job (about 30–60 seconds). The pin is `RATCHET_REF` in the generated workflow files.

---

## Step 2 — Two commands

### 1. Generate the wiring

Run this from the repository root:

```bash
ratchet init --github
```

The owner handle for `index.yaml` comes from `gh api user`, then the origin remote's owner, then the
`--repo` option's owner; pass `--owner-handle <login>` when the repository owner is an organization or
when you want a different reviewer.

`--github` writes four files that only make sense together: the release gate, the reviewed-head
check, the tick schedule, and the pull-request template. It also writes `ratchet.yaml` and the ledger
skeleton if they do not exist yet.

| Path | Trigger | What it does |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `push: tags: v*`, `workflow_dispatch` | Verifies the exact SHA, then creates the tag (dispatch) or deletes a bad tag (human push). |
| `.github/workflows/ratchet-reviewed-head.yml` | `pull_request`, `pull_request_review`, `issue_comment` | `approval` requires an APPROVED review from a different account whose review body or PR comment names the current head; `self-signed` accepts the PR body signature and prints a warning; `agent-pair` requires the head plus a `Reviewed-by` thread code different from the author, and warns it is not a second person. All three require the negative-space sections. |
| `.github/workflows/ratchet-tick.yml` | `schedule`, `workflow_dispatch` | Runs `ratchet tick run --issues` on a clock when a bot token is configured, then rebuilds Studio into the candidate PR; report-only otherwise. |
| `.github/pull_request_template.md` | — | The `Reviewed-head:` slot and the `Ran` / `Broke manually` / `Not tried` sections. |
| `ratchet.yaml` | — | Repository, default branch, `review.mode`, ledger budget, tick windows. |
| `docs/ledger/` | — | Three shards (`release`, `verification`, `process`), the index, rules, guards, and watermarks. |

Adding `--crew` implies `--github` and also writes `docs/ledger/agents.yaml`,
`.github/CODEOWNERS`, and `.github/workflows/ratchet-budget.yml` (post-merge
`ledger lint --budget --strict`, so an over-budget shard is red on the default branch). The
registry's `github_handles` are also what `ledger promote` reads to decide whether a reviewer is an
agent; the older `ledger.promotion.agent_handles` in `ratchet.yaml` still parses but only warns. See
[crew-mode.md](crew-mode.md) for the registry format and the extra `doctor` checks.

Expected output (the file list is stable in v0.4.0):

```text
Ratchet init · you/repo · github
Review mode: self-signed — only 1 account has write access; no second pair of eyes

PLAN
  create    ratchet.yaml
  create    docs/ledger/index.yaml
  create    docs/ledger/shards/release.yaml
  create    docs/ledger/shards/verification.yaml
  create    docs/ledger/shards/process.yaml
  create    docs/ledger/rules.yaml
  create    docs/ledger/guards.yaml
  create    docs/ledger/state/watermarks.yaml
  create    docs/ledger/state/seen-events.jsonl
  create    docs/ledger/state/audit.jsonl
  create    docs/ledger/state/rule-hits.jsonl
  create    docs/ledger/state/break-glass.yaml
  create    docs/ledger/README.md
  create    .github/workflows/ratchet-gate.yml
  create    .github/workflows/ratchet-reviewed-head.yml
  create    .github/workflows/ratchet-tick.yml
  create    .github/pull_request_template.md

Next 3 steps:
  1. git add .github ratchet.yaml docs/ledger && git commit -m "chore: adopt Ratchet"
  2. git push
  3. ratchet doctor
Created 17 file(s), skipped 0.
```

How the generator behaves:

- **Idempotent.** Run it again and it skips everything:
  `Everything is up to date (17 file(s) unchanged).`
- **`--dry-run`** prints the same plan and writes nothing.
- **An existing `ratchet.yaml` is reused.** The ledger directory, shards, and repository come from
  the config, not from the flags. Run `ratchet init --github` on a repository that only had the ledger
  and it adds the CI files without touching the ledger.
- **Existing workflow files are never overwritten silently.** Identical content is skipped; different
  content is a conflict: the command writes nothing and exits 6. Review the diff against
  `docs/adopt/` and rerun with `--force`; the output lists every overwritten file.
- **An existing PR template is appended to, not replaced.** Only the missing `Reviewed-head`,
  `Reviewed-by`, and negative-space sections are added below a `ratchet:begin` marker; the rest of
  your template stays.
- **`--force`** rewrites the generated workflows. The PR template is never replaced: init only appends
  missing sections. Neither flag ever rewrites `ratchet.yaml`, the index, or ledger data.

Review the diff before you push. Four things are worth a look:

- `RATCHET_REF` in `ratchet-gate.yml` and `ratchet-tick.yml` is a full 40-character SHA, not a branch.
  A release gate that changes without a commit is not a gate. Bump it in its own PR.
- `gate.required_workflows` in `ratchet.yaml` defaults to `[ci]`. If your test workflow is named
  something else (the workflow's `name:`, not the filename), change it there. The ruleset below is a
  different name space: required status checks match the **job** name, not the workflow name. See
  "Required checks match the job name" before you paste the JSON.
- The tick cron in `ratchet-tick.yml` is `17 3 * * *`. Change the hour if that collides with backups
  or another scheduled job; the comment in the file says so.
- `review.mode` is chosen while `init --github` can read the collaborator list: more than 1 write
  access → `approval` (an APPROVED review from a different account, whose review body or PR comment
  names the current head); exactly 1 → `self-signed` with an explanation that no second pair of eyes
  exists; unreadable (no token, offline, 403) → `approval` as the safe default and a hint. An existing
  `ratchet.yaml` is never changed; `ratchet doctor` repeats the warning when only 1 writer remains.
  `agent-pair` is available for parallel agent threads but must be set explicitly: it proves a second
  thread reviewed the head, not a second human.

Commit and push:

```bash
git add .github ratchet.yaml docs/ledger
git commit -m "chore: adopt Ratchet"
git push
```

### 2. Diagnose

```bash
ratchet doctor
```

```text
Ratchet doctor · you/repo · ratchet 0.4.0

  ok    git.present              git version 2.39.5
  ok    config.parse             ratchet.yaml
  warn  code.config              openai-compatible · gpt-4.1-mini · OPENAI_API_KEY not set
  ok    ledger.lint              0 entries · 3 shards · 0 errors
  ok    workflow.gate            .github/workflows/ratchet-gate.yml · pinned
  ok    workflow.reviewed_head   .github/workflows/ratchet-reviewed-head.yml
  ok    workflow.tick            .github/workflows/ratchet-tick.yml · pinned
  ok    template.reviewed_head   .github/pull_request_template.md · Reviewed-head + Ran / Broke manually / Not tried
  ok    token.present            gh auth token
  ok    token.scopes             repository + actions visible · you/repo
  ok    token.issues             issues:write implied by classic token scope
  warn  branch.required_checks   no required status checks on main
        Why it is expensive: Without required checks 1 non-green PR can still merge; the gate only refuses at tag time, after the work is already on main.
        Where to fix: branch protection or a ruleset for main
        What to write: Settings -> Branches -> Add ruleset, or copy the `gh api .../rulesets` command from docs/adopt.md (needs admin).
        How to verify: gh api repos/you/repo/rules/branches/main

0 errors · 2 warnings · 0 skipped
```

`doctor` is read-only. It checks:

| Check | What it answers |
| --- | --- |
| `git.present` | Is git on `PATH`? |
| `config.parse` | Does `ratchet.yaml` parse, and are its keys known? |
| `code.config` | Is the configured provider key visible and well-formed? A missing key is a warning; a malformed key is an error. |
| `ledger.lint` | Does the ledger satisfy the schema and the byte/line budget? |
| `workflow.gate` / `workflow.reviewed_head` / `workflow.tick` | Are all three workflows present, and is `RATCHET_REF` a full SHA? |
| `template.reviewed_head` | Does the PR template have the `Reviewed-head` slot and the three negative-space sections? |
| `token.present` | Is a token visible to this shell? (warning, not an error: local diagnosis works offline) |
| `token.scopes` | Can the token read the repository and its Actions runs? |
| `token.issues` | Can the token create candidate issues? Classic token scope headers are checked; fine-grained tokens cannot be proven without a write, so doctor warns if scopes are not exposed. |
| `review.writers` | How many collaborators have write access? 1 means approval mode cannot prove a second human reviewer; use `self-signed`, or explicitly choose `agent-pair` for a second thread (not a second person). |
| `branch.required_checks` | Does the current branch — or the default branch it inherits from — require the reviewed-head workflow's check? (Its `name:`, `ratchet-reviewed-head` unless you renamed it.) |

Exit codes:

- `0` — usable. Warnings are allowed; they describe work that needs admin rights or a token.
- `4` — an error, or any warning under `--strict`.
- `3` — `ratchet.yaml` or the ledger is unreadable, or a configured provider key is malformed; fix that first.
- `5` — the token was rejected or the network is unreachable. Run `--offline` to separate the two.
- `2` — usage error.

Useful flags: `--offline` (local checks only, no token probe, no API calls), `--strict` (warnings fail,
good for a CI job of your own), `--json` (one document with `data.checks[]`).

**The first run is expected to warn about `branch.required_checks`.** The remediation needs admin
permission and is worth doing: required checks stop a bad merge earlier than the tag-time refusal.
Settings → Branches → Add branch protection rule, or with admin permission:

#### Required checks match the job name

`required_status_checks` below is a different name space from `gate.required_workflows`. A status
check context is the **check run name**; for GitHub Actions that is the job's `name:` (or the job id
when `name:` is omitted), not the workflow's `name:`. The generated `ratchet-reviewed-head` workflow
names its job `ratchet-reviewed-head`, so that context exists. `ci` exists only when the test job is
named `ci`. List what a commit actually reported before you write the ruleset:

```bash
gh api "repos/$OWNER/$REPO/commits/main/check-runs" --jq '.check_runs[].name'
```

With one test job, name it explicitly so the workflow and the ruleset agree:

```yaml
name: ci          # workflow name: gate.required_workflows matches this
jobs:
  test:
    name: ci      # check context: required_status_checks matches this
```

If the contexts do not match, every PR stays blocked with "Expected — Waiting for status to be
reported" while the workflow itself is green. `ratchet doctor` reads the ruleset, not the check
runs, so it cannot catch this mismatch for you.

```bash
OWNER=your-org REPO=your-repo
gh api --method POST "repos/$OWNER/$REPO/rulesets" --input - <<'JSON'
{
  "name": "ratchet-main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "ci" },
          { "context": "ratchet-reviewed-head" }
        ]
      }
    }
  ]
}
JSON
```

Expected output: HTTP 201 and a JSON body with an `id` and `"enforcement": "active"`. If your
organization manages rulesets centrally, copy the two check names into that system instead. When the
ruleset is in place, `ratchet doctor --strict` exits 0 — that is the state worth putting in your own
CI.

In `approval` mode the reviewer approves the PR and writes `Reviewed-head: <40-hex head>` in the
review body or a PR comment; the author's PR body is not evidence. In `self-signed` mode the author
fills the PR body after the last push, and the workflow prints a warning that this does not prove a
second person. In `agent-pair` mode a different agent thread runs `ratchet review sign`, which writes
`Reviewed-head`, `Reviewed-by`, and the commands it ran; the workflow still warns that a second thread
is not a second human. A new push invalidates any signature; re-review or re-sign. That is the point.

---

## Optional — run the first tick

The tick needs a GitHub token. It reads commits, merged PRs, issues, check runs, and releases; the
first run also needs a starting point because there is no watermark yet.

```bash
export RATCHET_GITHUB_TOKEN="$(gh auth token)"
ratchet tick run --since 2026-11-20T00:00:00Z --dry-run
```

Expected shape:

```text
ratchet tick · you/repo · T-...

SOURCES
  checks    ok    ...
  commits   ok    ...
  issues    ok    ...
  prs       ok    ...
  releases  ok    ...

COVERAGE 100.0% (...)
FINDINGS 0 (0 new candidate, ...)
complete: ...
```

**A dry run writes nothing.** When the output looks sane, run it for real and commit the result:

```bash
ratchet tick run --since 2026-11-20T00:00:00Z --issues
git add docs/ledger docs/ticks
git commit -m "chore: record the first Ratchet tick"
git switch -c chore/first-tick && git push -u origin chore/first-tick
gh pr create --fill
```

If you already added the ruleset above, a direct `git push` to main is rejected with
`2 of 2 required status checks are expected`: required checks apply to branch updates, not only to
merges. Send the tick result through a PR: in `approval` mode the reviewer approves and signs the
current head; in `self-signed` mode the author fills `Reviewed-head:` after the last push; in
`agent-pair` mode a different thread runs `ratchet review sign` and then `ratchet merge <pr>`.

**The lag window is the first thing that will confuse you.** Each source subtracts a lag before
reading (5 minutes for commits and PRs, 10 for issues and releases, 15 for checks). Events in the
last few minutes are deliberately excluded to avoid classifying a half-finished push. If the tick
finds 0 right after a busy merge, wait 5–15 minutes and rerun. The watermark makes the rerun
idempotent.

The 30-day limit includes the per-source overlap (48 hours for commits and PRs), so do not ask for
more than about 28 days at once. For older history, split the range:

```bash
ratchet tick run --since 2026-10-01T00:00:00Z --until 2026-10-20T00:00:00Z
ratchet tick run --since 2026-10-21T00:00:00Z --until 2026-11-09T00:00:00Z
ratchet tick run --since 2026-11-10T00:00:00Z
```

### Turn on the schedule

`ratchet-tick.yml` already has a daily cron (`17 3 * * *`). By default it is **report-only**: it
prints the tick JSON and uploads an artifact. To let it open a candidate PR, add a repository secret
named `RATCHET_BOT_TOKEN` with a fine-grained PAT that has `contents: write`,
`pull-requests: write`, and `issues: write`. The scheduled `--issues` step also needs `issues: read`.

Why a separate token: a PR created with the built-in `GITHUB_TOKEN` does not trigger further
workflows, so the required checks never run on the tick's PR. A PAT (or a GitHub App) fixes that.
The tick never promotes a rule or merges its own PR.

Without a bot token, the workflow also checks whether this repository lets `GITHUB_TOKEN` open pull
requests at all; when it does not, it keeps the branch and the artifact and stops with a warning
that names the setting (see Known issues).

---

## Optional — verify the gate once, in both directions

A gate you have not seen fail is not a gate. Pick a commit that is on the default branch but has no
completed green `ci` push run. The root commit is a good first try because CI often arrives later:

```bash
ROOT="$(git rev-list --max-parents=0 HEAD)"
ratchet gate verify --sha "$ROOT" --tag v0.4.0
```

Expected: exit 4, and a four-part message:

```text
release-green FAILED  you/repo@<root-sha>
  ci         MISSING  no workflow run exists for this SHA
[ratchet:gate.not_green] no release-green ci run for <short-sha>

Why it is expensive: ...
Where to fix: ...
What to write: ...
How to verify: ratchet gate verify --sha <root-sha>
```

If the root commit happens to have a green run, pick another commit without one.

Now pick the current head of the default branch after its `ci` push run is green:

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --tag v0.4.0
```

Expected: exit 0, with the successful run's URL, `ancestor ok`, and `tag v0.4.0 absent`.

If the first command exits 5 instead of 4, the token is missing or cannot read Actions; read the
four-part message. Exit 5 is not a pass.

The same verification runs in `ratchet-gate.yml` on `workflow_dispatch`. Use a dry run first:

```bash
gh workflow run ratchet-gate.yml \
  -f sha="$(git rev-parse HEAD)" -f tag=v0.4.0 -f dry_run=true
gh run watch
```

Only use `dry_run=false` from the default branch when you actually intend to create the tag.

---

## Appendix A — the manual route

For people who want to read every byte before the generator writes it. The CLI embeds exactly the
files in `docs/adopt/`, so both routes produce the same content.

```bash
cd /path/to/your/repo
mkdir -p .github/workflows
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-gate.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-reviewed-head.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-tick.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/pull_request_template.md" .github/
ratchet init --owner-handle <your-github-login> --shards release,verification,process
git add .github ratchet.yaml docs/ledger
git commit -m "chore: adopt Ratchet"
git push
ratchet doctor
```

The manual route exists for review, not for maintenance: on upgrade, `ratchet init --github --dry-run`
shows the same diff the generator would apply, and `--force` applies it.

## Upgrading the pinned Ratchet build

`RATCHET_REF` in `ratchet-gate.yml` and `ratchet-tick.yml` is a full 40-character SHA, never a branch:
a release gate that changes without a commit is not a gate. To move it to a newer release:

```bash
# 1. See what this CLI would write. If you customized the workflows, edit the two
#    RATCHET_REF lines by hand instead of overwriting them with --force.
ratchet init --github --dry-run

# 2. Apply and review: only the pin should change.
ratchet init --github --force
git diff -- .github/workflows/ratchet-gate.yml .github/workflows/ratchet-tick.yml

# 3. Commit, push, and confirm the files still pin a full SHA.
git commit -am "ci: bump RATCHET_REF to vX.Y.Z" && git push
ratchet doctor
```

`doctor` verifies that both files carry a full 40-hex pin; it cannot tell whether the pin is newer than
your binary, because that would require a network call and would make the answer depend on GitHub's
current state. Bump the pin in its own PR.

---

## Known issues

- **S4 aborted on semver tags in v0.1.0; fixed in v0.1.1.** If two releases landed within 24 hours,
  the v0.1.0 fix-release scanner built a class key from the tag names, for example
  `hotfix-v0.1.0-v0.1.1`. The ledger schema only allows `[a-z0-9-]`, so the tick exited 4 with
  `schema.invalid` and wrote nothing, including the valid S1 and S2 findings in the same run.
  v0.1.1 fixes the scanner in `src/tick/scan.ts` (dots are stripped from the tag slug). Upgrade the
  binary, then rerun the tick:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh -s -- --version v0.1.1
  ```

  Windows:

  ```powershell
  $env:RATCHET_VERSION = "v0.1.1"; irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
  ```

  If you must stay on v0.1.0, either disable S4 (`tick.signals: [S1, S2, S3]`) or add the hotfix
  entry by hand with a dot-free class key, as the
  [example repository](https://github.com/2982136527/ratchet-example) did. This history is kept on
  purpose: v0.1.0 shipped with this defect.
- **`RATCHET_REF` is pinned to the release that generated the workflow.** That is deliberate; it
  means a newer binary does not silently change the gate. When you upgrade, run
  `ratchet init --github --dry-run`, review the diff, then `--force` (or edit the `RATCHET_REF`
  lines) in its own PR. A pinned binary older than `ratchet.yaml` exits 3 with `ledger.config`
  and the unknown key; bump the pin (for example to v0.4.0) instead of deleting the key.
- **`GitHub Actions is not permitted to create or approve pull requests`.** The built-in
  `GITHUB_TOKEN` cannot open the tick PR unless the repository allows it. Either enable
  **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve
  pull requests**, or add a `RATCHET_BOT_TOKEN` secret (fine-grained PAT with `contents: write`,
  `pull-requests: write`, and `issues: write`). With neither, `ratchet-tick` commits the products to
  `ratchet/tick-<date>`, uploads the report, then exits with a `::warning::` that names the setting —
  the raw failure is `GraphQL: GitHub Actions is not permitted to create or approve pull requests`.
- **Tick PRs created with `GITHUB_TOKEN` do not trigger CI.** Add `RATCHET_BOT_TOKEN` for write mode.
- **`--issues` fails closed without `issues: write`.** A fine-grained `RATCHET_BOT_TOKEN` must grant
  `issues: read` and `issues: write`; a classic token needs `repo`/`public_repo`. Missing labels are
  only a warning; a missing token exits 5 before the ledger is written, and a rejected write exits 5 after the candidate is written (rerun with `--issues` to backfill).
- **No npm package.** Use the release binary or build from source, and keep the full SHA pin.

## This repository is not a stock adopter

`ratchet doctor --offline` reports `doctor.workflow_missing` errors when it runs against
`2982136527/ratchet` itself. They are expected: the `doctor` CI job deliberately turns that exit 4
into a warning, and the three generated files were never the plan here.

| Generated file | What this repository actually runs | Why it is not a fault |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `.github/workflows/ci.yml` (lint, ledger lint, build, `bun test`, pack, npm smoke) | This repository *is* the tool, and it has run its own ci since before `init --github` existed. [ADR-0003](decisions/0003-check-names.md) keeps the check names `ci` / `reviewed-head` / `readme-pair`. |
| `.github/workflows/ratchet-reviewed-head.yml` | `.github/workflows/reviewed-head.yml` — same predicate, older name | Renaming a required check is its own migration, not a side effect of adding a workflow file. |
| `.github/workflows/ratchet-tick.yml` | `.github/workflows/ratchet-tick.yml` — exists, but builds this checkout instead of pinning `RATCHET_REF` | Ticking with a pinned clone of ourselves would run a binary we already replaced. Doctor reports the missing pin as `workflow.tick` **warn**, not an error. |
| `.github/workflows/ratchet-budget.yml` | `.github/workflows/ratchet-budget.yml` — exists, but builds this checkout instead of pinning `RATCHET_REF` | The budget check must read the same `ratchet.yaml` it guards. A pinned older CLI rejects newer config keys (for example `code:` in v0.4.0) and turns a config addition into a false red on main. |

So on this repository `doctor.workflow_missing` means "not generated here", not "broken".
Do **not** copy `docs/adopt/workflows/*.yml` over the hand-maintained files to silence it: that
would replace the release gate and the reviewed-head check with pinned adopter copies. A clean
`doctor` needs the generated names, which is a migration under ADR-0003, in its own PR.

Every other repository, `ratchet-example` included, should treat all three as real errors.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `[ratchet:gate.bad_sha]` exit 2 | Short SHA, branch name, or `HEAD` | Pass `$(git rev-parse HEAD)`; the gate accepts exactly 40 hex characters. |
| `[ratchet:gate.not_green]` exit 4, but CI looks green | The green belongs to a PR run or a different SHA | The gate needs a `completed/success` **push** run on the default branch for that exact SHA. A merge commit has a different SHA from the PR head. |
| exit 5 `gate.token_missing` / API error | No token, wrong scopes, network | Export `RATCHET_GITHUB_TOKEN` or `GH_TOKEN` with Actions/Checks read. Exit 5 is fail-closed, not a pass. |
| `[ratchet:init.conflict]` exit 6 | A generated workflow differs from the template | Diff it against `docs/adopt/`, then rerun with `--force`; the output lists what it overwrote. |
| `ratchet doctor` warns `token.present` | No token in this shell | `export RATCHET_GITHUB_TOKEN="$(gh auth token)"`, or use `--offline` if you only want local checks. |
| `ratchet doctor` exits 4 `workflow.*` | A generated workflow is missing | `ratchet init --github` and commit the file. |
| `ratchet doctor` exits 4 `template.reviewed_head` | The PR template lost a section | `ratchet init --github` appends only the missing sections. |
| `[ratchet:tick.watermark_missing]` exit 3 | First tick without `--since` | Run once with `--since <ISO8601>` to establish the watermark. |
| `[ratchet:tick.dirty_ledger]` exit 6 | The ledger has uncommitted changes | Commit them, or pass `--allow-dirty` for a deliberate rerun. |
| `tick.window_too_wide` exit 4 | The window plus the per-source overlap is more than 30 days | Split the backfill into windows of 20 days or less. Do not raise `max_window_days`. |
| Tick finds 0 right after merging | The events are inside the per-source lag window | Wait 5–15 minutes and rerun; the watermark makes this safe. |
| The tick PR has no CI | It was created with `GITHUB_TOKEN` | Add `RATCHET_BOT_TOKEN` (fine-grained PAT with contents, pull requests, and issues write) and rerun the tick. |

Exit codes are the contract: `0` OK, `2` usage, `3` data/config, `4` policy not met, `5` external
evidence unavailable, `6` conflict. Scripts should branch on the code, not on the English text.

---

## What "done" looks like

- `ratchet doctor` exits 0 (warnings allowed; `--strict` exits 0 once the ruleset requires the check).
- `ratchet ledger lint` exits 0 on `main`.
- `ratchet gate verify --sha <bad>` exits 4; `--sha <green-head>` exits 0.
- `docs/ticks/` contains a report whose coverage is 100% and whose findings have evidence links.
- A PR with a stale `Reviewed-head:` is red; a push invalidates the old value.
- The tick runs on a schedule and opens a PR only when it has new evidence.

The full file map and the ledger policy are in
[`docs/ledger/README.md`](ledger/README.md). The gate's evaluation order and residual gaps are in
[`docs/gates.md`](gates.md).
