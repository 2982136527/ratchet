# Adopting Ratchet in an existing repository

> Written against `ratchet 0.1.0` (commit `63712f28693ea801214f85ec631ffdec9c806e25`).
> Scope: one GitHub repository that already uses GitHub Actions. Private repositories work with a token.
> Time: 20–30 minutes for the first pass. You can stop after any step; nothing is destructive.

**What you get when you finish**

- `ratchet gate verify` refuses to release a tag on an exact SHA that has no completed, successful
  `ci` push run on the default branch.
- `docs/ledger/` holds candidate lessons with evidence and a hard budget; `ratchet ledger lint`
  makes an over-budget ledger a red check, not a warning.
- `ratchet tick run` reviews merged work by watermark, writes candidates, and never promotes them.

**Prerequisites**

- A GitHub repository with Actions enabled.
- Admin permission if you want to make the new checks required. The workflows still run without it.
- [Bun](https://bun.sh) ≥ 1.4 locally and in CI.
- A token that can read Actions, checks, issues, and pull requests (`GH_TOKEN`,
  `GITHUB_TOKEN`, or `RATCHET_GITHUB_TOKEN`). A local `gh auth token` is enough for the first run.

If you want to see the finished state before touching your own repository, read
[`2982136527/ratchet-example`](https://github.com/2982136527/ratchet-example): it has the ledger,
the tick report, and a real gate run that exits 4 on an untested SHA.

---

## Step 1 — Install the CLI

v0.1 is not published to npm. Build the binary from source and keep it on your `PATH`.

```bash
git clone https://github.com/2982136527/ratchet.git "$HOME/src/ratchet"
cd "$HOME/src/ratchet"
bun install
bun run build
export PATH="$HOME/src/ratchet/dist:$PATH"
```

Expected output:

```text
$ ratchet version
0.1.0
$ ratchet --help | head -3
ratchet 0.1.0 — process-native guardrails for agent-written code
```

If you prefer not to modify `PATH`, call the binary by absolute path in every command below:
`"$HOME/src/ratchet/dist/ratchet"`.

**In CI**, do not copy a `node_modules` folder. Each Ratchet workflow builds the same pinned commit
inside the job (about 30–60 seconds). See Step 2.

---

## Step 2 — Add three workflows and the PR template

Ratchet 0.1 has three moving parts in CI:

| File | Trigger | What it does |
| --- | --- | --- |
| `.github/workflows/ratchet-gate.yml` | `push: tags: v*`, `workflow_dispatch` | Verifies the exact SHA, then creates the tag (dispatch) or deletes a bad tag (human push). |
| `.github/workflows/ratchet-reviewed-head.yml` | `pull_request` | Fails unless the PR body's `Reviewed-head:` equals the current head SHA and the negative-space sections are non-empty. |
| `.github/workflows/ratchet-tick.yml` | `schedule`, `workflow_dispatch` | Runs `ratchet tick run` on a clock. Report-only until you add a bot token. |

Copy the templates and the PR template from the Ratchet checkout:

```bash
cd /path/to/your/repo
mkdir -p .github/workflows
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-gate.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-reviewed-head.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/workflows/ratchet-tick.yml" .github/workflows/
cp "$HOME/src/ratchet/docs/adopt/pull_request_template.md" .github/
```

Expected output:

```text
$ ls .github/workflows
ci.yml  ratchet-gate.yml  ratchet-reviewed-head.yml  ratchet-tick.yml
```

**Pin the implementation.** Each copied workflow contains:

```yaml
env:
  RATCHET_REF: 63712f28693ea801214f85ec631ffdec9c806e25
```

Replace it with the full 40-character SHA you built and tested in Step 1. Do not use `main` here:
a release gate that changes without a commit is not a gate. Bump the pin in its own PR.

Change the `ci` references if your test workflow has a different name. The name is the workflow's
`name:`, not the filename:

```yaml
# ratchet.yaml
gate:
  required_workflows: [ci]
```

Commit and push:

```bash
git add .github
git commit -m "ci: add Ratchet gate, reviewed-head, and tick"
git push
```

### Make the checks required (recommended)

The gate refuses at release time even without branch protection. Required checks stop the bad merge
earlier. `ratchet-reviewed-head` and your test workflow are the two checks to require; the gate
workflow runs on tags, not on PRs.

Settings → Branches → Add branch protection rule, or with admin permission:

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
organization manages rulesets centrally, copy the two check names into that system instead.

The PR template asks for `Reviewed-head:`. After the last push, the reviewer fills the full 40-hex
head SHA. A new push invalidates it; re-review or re-fill. That is the point.

---

## Step 3 — Initialize the ledger

From the repository root:

```bash
ratchet init --owner-handle <your-github-login> --shards release,verification,process
```

Expected output (the exact file list is stable in 0.1):

```text
Ratchet init · you/repo · preset=minimal

PLAN
  create ratchet.yaml
  create docs/ledger/index.yaml
  create docs/ledger/shards/release.yaml
  create docs/ledger/shards/verification.yaml
  create docs/ledger/shards/process.yaml
  create docs/ledger/rules.yaml
  create docs/ledger/guards.yaml
  create docs/ledger/state/watermarks.yaml
  create docs/ledger/state/seen-events.jsonl
  create docs/ledger/state/audit.jsonl
  create docs/ledger/state/rule-hits.jsonl
  create docs/ledger/state/break-glass.yaml
  create docs/ledger/README.md

Created 13 file(s), skipped 0.
```

Run it again and it skips everything (idempotent):

```text
$ ratchet init --owner-handle you --shards release,verification,process --dry-run
Would create 0 file(s), skip 13.
```

Validate the schema and the budget:

```bash
ratchet ledger lint
```

Expected output:

```text
docs/ledger · 0 entries · 3 shards · 0 rules · 0 guards

0 errors · 0 warnings · exit 0
```

Commit it:

```bash
git add ratchet.yaml docs/ledger
git commit -m "chore: initialize the Ratchet ledger"
git push
```

**v0.1 note:** `ratchet init` creates the ledger, not the workflows. The three files in Step 2 are
the current way to wire CI. The CLI help says `--preset minimal|standard`; both presets currently
produce the ledger skeleton.

---

## Step 4 — Run the first tick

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
ratchet tick run --since 2026-11-20T00:00:00Z
git add docs/ledger docs/ticks
git commit -m "chore: record the first Ratchet tick"
git push
```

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
named `RATCHET_BOT_TOKEN` with a fine-grained PAT that has `contents: write` and
`pull-requests: write`.

Why a separate token: a PR created with the built-in `GITHUB_TOKEN` does not trigger further
workflows, so the required checks never run on the tick's PR. A PAT (or a GitHub App) fixes that.
The tick never promotes a rule or merges its own PR.

---

## Step 5 — Verify the gate once, in both directions

A gate you have not seen fail is not a gate. Pick a commit that is on the default branch but has no
completed green `ci` push run. The root commit is a good first try because CI often arrives later:

```bash
ROOT="$(git rev-list --max-parents=0 HEAD)"
ratchet gate verify --sha "$ROOT" --tag v0.2.0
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
ratchet gate verify --sha "$(git rev-parse HEAD)" --tag v0.2.0
```

Expected: exit 0, with the successful run's URL, `ancestor ok`, and `tag v0.2.0 absent`.

If the first command exits 5 instead of 4, the token is missing or cannot read Actions; read the
four-part message. Exit 5 is not a pass.

The same verification runs in `ratchet-gate.yml` on `workflow_dispatch`. Use a dry run first:

```bash
gh workflow run ratchet-gate.yml \
  -f sha="$(git rev-parse HEAD)" -f tag=v0.2.0 -f dry_run=true
gh run watch
```

Only use `dry_run=false` from the default branch when you actually intend to create the tag.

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
- **`init` does not generate workflows yet.** Copy the three templates from Step 2.
- **Tick PRs created with `GITHUB_TOKEN` do not trigger CI.** Add `RATCHET_BOT_TOKEN` for write mode.
- **No npm package.** Build from source and pin the full SHA in your workflows.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `[ratchet:gate.bad_sha]` exit 2 | Short SHA, branch name, or `HEAD` | Pass `$(git rev-parse HEAD)`; the gate accepts exactly 40 hex characters. |
| `[ratchet:gate.not_green]` exit 4, but CI looks green | The green belongs to a PR run or a different SHA | The gate needs a `completed/success` **push** run on the default branch for that exact SHA. A merge commit has a different SHA from the PR head. |
| exit 5 `gate.token_missing` / API error | No token, wrong scopes, network | Export `RATCHET_GITHUB_TOKEN` or `GH_TOKEN` with Actions/Checks read. Exit 5 is fail-closed, not a pass. |
| `[ratchet:tick.watermark_missing]` exit 3 | First tick without `--since` | Run once with `--since <ISO8601>` to establish the watermark. |
| `[ratchet:tick.dirty_ledger]` exit 6 | The ledger has uncommitted changes | Commit them, or pass `--allow-dirty` for a deliberate rerun. |
| `tick.window_too_wide` exit 4 | The window plus the per-source overlap is more than 30 days | Split the backfill into windows of 20 days or less. Do not raise `max_window_days`. |
| Tick finds 0 right after merging | The events are inside the per-source lag window | Wait 5–15 minutes and rerun; the watermark makes this safe. |
| The tick PR has no CI | It was created with `GITHUB_TOKEN` | Add `RATCHET_BOT_TOKEN` (fine-grained PAT) and rerun the tick. |
| `ratchet init` did not create workflows | v0.1 creates the ledger only | Copy the three templates from Step 2. |

Exit codes are the contract: `0` OK, `2` usage, `3` data/config, `4` policy not met, `5` external
evidence unavailable, `6` conflict. Scripts should branch on the code, not on the English text.

---

## What "done" looks like

- `ratchet ledger lint` exits 0 on `main`.
- `ratchet gate verify --sha <bad>` exits 4; `--sha <green-head>` exits 0.
- `docs/ticks/` contains a report whose coverage is 100% and whose findings have evidence links.
- A PR with a stale `Reviewed-head:` is red; a push invalidates the old value.
- The tick runs on a schedule and opens a PR only when it has new evidence.

The full file map and the ledger policy are in
[`docs/ledger/README.md`](ledger/README.md). The gate's evaluation order and residual gaps are in
[`docs/gates.md`](gates.md).
