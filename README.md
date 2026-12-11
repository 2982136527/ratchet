# Ratchet

A TypeScript and Bun CLI that blocks a release unless GitHub Actions passed on that exact commit, and keeps the lessons behind each rule in git.

English | [简体中文](README.zh-CN.md)

[![ci](https://github.com/2982136527/ratchet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/2982136527/ratchet/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Why Ratchet

An agent can open a pull request in minutes. Proving that the exact commit passed CI takes discipline, and so does keeping track of why a rule exists. Under pressure, CI runs get cancelled and tags land on commits nobody verified.

Ratchet moves those checks out of memory and into the repository. The checks live in git and run in CI. When evidence for the exact commit is missing, the gate refuses the release.

## Install in 30 seconds

Pick one install route. The install scripts, release binaries, `bunx`, and `npx` need no sudo. A global npm install may need a writable npm prefix.

**Install script (macOS and Linux).** Downloads the release binary for your platform, verifies `SHA256SUMS`, and installs to `~/.local/bin`:

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
```

If `~/.local/bin` is not on your `PATH`, add it with `export PATH="$HOME/.local/bin:$PATH"`.

**Windows (PowerShell).** Installs under `%LOCALAPPDATA%\Programs\ratchet\bin` and adds it to your user `PATH`:

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**Bun (no global install).** With Bun >= 1.4, `@ratchet-dev/cli` is on npm, so `bunx` runs it without a global install:

```bash
bunx @ratchet-dev/cli --version
```

Prepend `bunx @ratchet-dev/cli` to any command, for example `bunx @ratchet-dev/cli doctor --offline`.

**Or download a binary.** Each release ships `ratchet-darwin-arm64`, `ratchet-darwin-x64`, `ratchet-linux-arm64`, `ratchet-linux-x64`, `ratchet-windows-x64.exe`, and `SHA256SUMS` on the [releases page](https://github.com/2982136527/ratchet/releases). Verify before running with `sha256sum -c SHA256SUMS` (Linux) or `shasum -a 256 -c SHA256SUMS` (macOS).

**npm (Node >= 20).** Install `@ratchet-dev/cli` globally, or prefix each command with `npx @ratchet-dev/cli` (for example `npx @ratchet-dev/cli doctor --offline`):

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

Next, wire the gate in a repository and inspect what is missing:

```bash
mkdir -p /tmp/ratchet-demo && cd /tmp/ratchet-demo
git init -q -b main
git commit --allow-empty -q -m init
ratchet init --github --repo acme/demo
git add -A && git commit -q -m "chore: adopt Ratchet"
ratchet doctor --offline
```

Replace `acme/demo` with your own `owner/name` before running `init`. An existing `ratchet.yaml` is reused, so any placeholder written now stays. `init --github` writes `.github/workflows/ratchet-gate.yml`, `ratchet-reviewed-head.yml`, `ratchet-tick.yml`, the PR template, `ratchet.yaml`, and `docs/ledger/`. It is idempotent: it reuses an existing `ratchet.yaml` and appends to an existing PR template. If a workflow was customized, it exits 6 until you rerun with `--force`.

When there is no `ratchet.yaml`, `init --github` reads the collaborator list to pick `review.mode`. More than 1 writer sets `approval`. Under `approval`, `reviewed-head` requires an `APPROVED` review from another account, with the current head named in the review body or a PR comment. Exactly 1 writer sets `self-signed`, with a note that no second pair of eyes exists. If the collaborator list cannot be read, it defaults to `approval`.

`doctor` checks git, the token, all three workflows, the template, the ledger, and the branch's required checks. Errors exit non-zero. Warnings for admin rights, a missing token, or a single-writer repository exit 0 unless you pass `--strict`. Without `--offline`, `doctor` also calls GitHub and checks the token's scopes.

Test the gate on a short SHA first:

```bash
ratchet gate verify --sha "$(git rev-parse --short HEAD)"
```

You get a refusal:

```text
[ratchet:gate.bad_sha] --sha must be a full 40-character commit SHA (got 7 characters)
```

Now pass the full SHA:

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

Pass a token (`GH_TOKEN` or `GITHUB_TOKEN`) with `contents:read` and `actions:read` scopes. The gate exits 0 only when that exact SHA is an ancestor of `main` and has a completed, successful `ci` **push** run on `main`. Without a token, it exits 5 (`EXTERNAL`) instead of guessing. Here `ci` is the workflow `name:`, which you can change in `gate.required_workflows` inside `ratchet.yaml`. If a required workflow is missing, the gate exits 3 (`workflow_unknown`) and prints the exact fix.

All commands resolve credentials in the same order: `RATCHET_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN` first, then `gh auth token`. Set `RATCHET_NO_KEYRING=1` in CI so a missing token cannot fall back to a developer keyring.

## What it does

### Gate

The release gate accepts a full 40-character SHA, never a branch name or a short SHA. The commit must be on the default branch and have a completed, successful CI run for that exact commit. When evidence is missing or ambiguous, the gate fails closed. `release-gate` runs the same check before it creates a tag, then verifies the uploaded release assets.

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

### Agent-pair review

In `ratchet.yaml`, `review.mode: agent-pair` allows another agent thread to review the exact head. The PR body must include an `Agent: ... thread CODE` line.

The reviewing thread runs `ratchet review sign --pr <n> --head <sha> --by <thread> --ran "<commands>"`, which writes `Reviewed-head`, `Reviewed-by`, and `## Ran`.

`ratchet merge <pr>` squash-merges only when the PR is open with the default branch as base, all checks on the current head are green, `Reviewed-head` equals the current head, `Reviewed-by` is a thread code not equal to the author thread, and `## Ran` is non-empty.

It proves a second thread participated, not a second human; Studio displays this review as amber.

### Ledger

The ledger keeps lessons in YAML files right next to your code, so changes show up in pull request diffs. Each entry carries evidence, an owner, a review date, and a check.

`ratchet ledger lint` checks the schema and keeps file sizes within budget. If a shard exceeds 150 lines or the worst-case session exceeds 24KB, it fails the pull request and prints how to fix it.

Before a lesson can be promoted to an active rule, it needs independent incidents behind it. Promotion also records who checked the evidence. `second-party` means another human proven via GitHub with `--online`. `agent` means a trusted agent re-read the evidence and wrote down what it checked. `self` means the author checked it themselves, and the linter flags it while the rule is active.

```bash
ratchet init
ratchet ledger add --from entry.yaml     # evidence[] is mandatory; no incident link, no entry
ratchet ledger lint                      # exit 4, not a warning, on schema or budget violations
ratchet ledger promote L-release-0001 --reviewed-by bob --online --pr acme/app#1201 \
  --scope 'src/**' --mechanizable false \
  --reason-code JUDGMENT --manual-question '<question>' --manual-where '<file:line>'
ratchet ledger retire L-release-0001 --reason sunset --by alice
ratchet ledger list --shard release --json
```

### Crew

When multiple people or agents write to the same repository, `init --crew` sets up the ownership rules. It registers agent identities in `docs/ledger/agents.yaml` and maps each ledger shard to an owner in `.github/CODEOWNERS`. It also adds a post-merge workflow to enforce the size budget.

Entries written by an agent must set `author_agent`. The linter rejects unknown keys, self-signing agents, and any agent listed as both author and independent reviewer. If a reviewer's login appears under `github_handles` in the registry, promotion records `review_basis: agent`. The older `ledger.promotion.agent_handles` key in `ratchet.yaml` is deprecated and prints a warning when non-empty.

Entries can also pin `attested_at_commit`. Then `ratchet ledger verify` re-reads GitHub to confirm the evidence exists, the commit is an ancestor of the default branch, and the author matches. See [docs/crew-mode.md](docs/crew-mode.md) for the registry format and failure codes.

### Crew runs

`ratchet crew` is the v0.5 execution layer on top of crew mode: local git only, no server and no scheduler.

`ratchet crew plan` writes a task with `done_when` commands, and a worker runs `ratchet crew claim` to take local leases at `refs/ratchet/lease/<scope-hash>` and work in an isolated worktree on branch `crew/<id>`; the lease records who holds which path scope, and Ratchet does not hand out tasks.

`ratchet crew verify` replays each `done_when` command with `bash -lc` in that worktree and writes the exit code, duration, output tail, and exact head to `docs/crew/runs/<id>.yaml`.

After verification the worker opens a PR; a reviewer checks the recorded evidence and the diff, the normal review and merge rules apply, and `ratchet crew release` clears the leases ([docs/crew.md](docs/crew.md)).

### Tick

A scheduled tick scans changes merged since each source's `(at, id)` watermark. It writes candidate lessons along with a report at `docs/ticks/<tick_id>.md`.

Four deterministic scanners look for reverts, repeat fixes, red runs on `main`, and fix releases. They make zero model calls and produce byte-identical output if you rerun the same window. If any source is unreadable, the tick fails closed.

Each source starts `overlap_hours` before its watermark so nothing falls between runs. The report's `window` line and `tick_id` record the scanned interval, while `--since` during a backfill sets an event lower bound. The tick runs in CI to add evidence and open candidate pull requests, and rebuilds the Studio page in the same PR. With `--issues`, every candidate also gets a GitHub issue carrying the same evidence and scanner, deduplicated by a ledger marker and closed when the candidate is promoted or retired. It cannot promote rules, edit workflows, or merge its own pull requests. See [docs/tick.md](docs/tick.md).

```bash
ratchet tick run --since 2026-12-01T00:00:00Z
```

### Audit

`ratchet audit` reads the ledger and GitHub to report the audit metrics. Those cover release satisfaction, red-on-main stock and half-life, tick coverage and lag p95, promotion rate and review basis, ledger size, and guard-test coverage. Missing data reports `unknown` instead of 0. A missed target is a warning until you pass `--strict`, which turns it into exit 4.

```bash
ratchet audit --period 2026-Q4 --json
```

### Studio

`ratchet studio build` renders state, entries, candidates, ticks, and the audit numbers into one offline HTML page. It calls the same functions as `ratchet ledger lint` and `ratchet audit --offline`. Green marks a second-party proof. Amber marks a self-recorded or agent-reviewed entry, so the page counts entries without a second party instead of calling them approved. View the live snapshot for this repository at [2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/), or build your own with `ratchet studio build`.

### Code

`ratchet code` is a coding agent that runs in your terminal. It streams from an OpenAI-compatible endpoint or Anthropic, and it has eight tools: `read`, `grep`, `glob`, `write`, `edit` (replace one exact string), `bash`, `ask_user`, and `note`. `write`, `edit`, and `bash` ask before they act. `note` records a ledger candidate, never a rule.

Every message and tool result is appended to `.ratchet/local/sessions/<id>.jsonl`, so a session can be resumed with `--resume <id>` or `--last`. When the transcript passes `code.compact_at` estimated tokens (characters / 4), older tool results are replaced by their first and last lines plus a pointer to that file. Compaction never calls the model.

Before a `bash` command runs, the harness matches it against `code.gated_commands` (default `git tag`, `git push --tags`, `npm publish`, `gh release create`, `cargo publish`, `docker push`). A match runs `ratchet gate verify` on the current full SHA in the same session. If the gate does not exit 0, the command does not run and the model receives the gate's own refusal. Permissions cannot override this list.

```bash
ratchet code                                    # interactive session
ratchet code --print "fix the failing test"     # one prompt in, assistant transcript on stdout
ratchet code --brief                            # print the 2 KB process brief and exit
```

Exit codes follow the global table: `0` completed, `1` provider or runtime error (including `max_turns`), `2` usage or config error, `7` a gated command was refused by the gate, `130` interrupted by the user. Provider keys are read only from `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`; they never go into `ratchet.yaml`, session files, logs, or error messages. For tests and CI, `RATCHET_CODE_PROVIDER=fake` with `RATCHET_FAKE_SCRIPT` replays a scripted session without a key. Configuration and the privacy boundary are in [docs/code.md](docs/code.md).

## Use it inside OpenCode

`plugins/opencode-ratchet` brings three slash commands and a publish guard straight into your OpenCode session. The guard calls the `ratchet` CLI, so `ratchet.yaml` stays your single source of release policy. The plugin only checks that `ratchet.yaml` exists and never writes to the repository.

### Commands

| Command | What it does |
| --- | --- |
| `/ratchet-gate [<sha\|ref>] [--tag <tag>]` | Runs `ratchet gate verify` on `HEAD` or the given ref and puts the verdict — including the four-part failure — into the session. |
| `/ratchet-doctor [--offline]` | Runs the doctor: git, token, workflows, PR template, ledger, required checks. |
| `/ratchet-tick [--dry-run]` | Runs one deterministic tick, lists the candidates, and names every file it wrote. |

### Guard

Before OpenCode runs any `shell` command, the plugin reads the command text. If the command would create a tag, create a release, or publish a package, the guard checks the gate first. It blocks the call unless the gate exits 0 for the exact SHA becoming permanent:

| Command | What the guard verifies |
| --- | --- |
| `git tag <name> [ref]` | `gate verify --sha <ref or HEAD> --tag <name>` |
| `gh release create <tag> [--target <full sha>]` | the tag's commit; `--tag` is added when the release would create the tag |
| `npm publish` / `pnpm` / `yarn` / `bun publish` | `gate verify --sha HEAD` |
| `git push origin <tag>` | the tag's commit |
| `git push --tags` / `--mirror` | refused; push one tag at a time |

When the guard blocks a call, it tells you what stopped and why it is expensive. It also prints the exact gate command, where to fix it, what to write, and how to verify. If the gate itself cannot run, the guard still refuses the call instead of letting it through. That covers a missing binary, missing token, timeout, unreadable output, or a plugin exception.

Read-only or dry-run calls (`git tag -l`, `git tag -d`, `npm publish --dry-run`) and non-publish commands pass through. If a publish call uses command substitution (`$(...)`, backticks, or process substitution), the guard refuses it because it cannot read the target from text. A publish after `cd` is also refused, because the gate would inspect another repository.

### Install

```bash
npm install --save-dev @ratchet-dev/opencode-ratchet
```

The plugin declares `ratchet` 0.3.0 or newer as a peer dependency, and OpenCode installs npm plugins with Bun at startup. Enable it in `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@ratchet-dev/opencode-ratchet",
      "options": { "binary": "ratchet", "timeoutMs": 120000 }
    }
  ]
}
```

A local checkout works as well. Copy `plugins/opencode-ratchet` to `.opencode/plugins/opencode-ratchet` or point `"package"` at that directory. `binary` is optional, because the plugin tries `node_modules/.bin/ratchet`, `dist/ratchet`, and `ratchet` on `PATH` in that order. `timeoutMs` defaults to 120000, and the plugin activates only when the project root has `ratchet.yaml`.

### It is not a security boundary

The hook runs inside the agent process, and the operator controls both the process and its config. On OpenCode v2.5.1, the hook still blocks an ungated `git tag` when `--auto` is set. Even so, `--auto` skips permission prompts, so permission prompts cannot serve as a gate. Removing the plugin from `opencode.jsonc` or publishing from a terminal bypasses it. Wrapping commands (`make release`, `printf … | bash`, `xargs git tag`, `gh api -X POST …/releases`) bypasses it too. Real isolation requires a container or CI job without write credentials, where `release-gate` enforces `ratchet gate verify` before any tag exists.

Built against OpenCode v2 (`@opencode/plugin` 2.5.1) using `ctx.tool.hook("execute.before")` (throwing blocks the call), `ctx.command.transform`, and `ctx.session.prompt`. OpenCode 1.x is not supported.

## How it works

Ratchet runs the gate, the ledger, the tick, and the audit. Scheduling and task assignment belong to whatever sits above it, such as a human review queue, CI, or a captain/crew agent team. Ratchet does not schedule agents, assign work, or decide who reviews what.

```mermaid
flowchart LR
  subgraph M["Memory · git"]
    L["lessons + evidence + watermark"]
    S["rules + guard tests"]
  end
  subgraph C["Clock · CI"]
    G["exact-SHA release gate<br/>required checks"]
    T["scheduled tick<br/>watermark"]
  end
  subgraph J["Judgment · harness"]
    R["read diffs, classify,<br/>propose candidates"]
  end
  L <-->|"evidence is inspectable"| G
  T -->|"opens candidate PRs"| R
  R -->|"never edits rules"| L
  S -->|"mechanical checks"| G
```

Storing memory in git keeps lessons reviewable and portable. Running the clock in CI ensures scheduled ticks run without anyone remembering. Keeping judgment in the harness lets you swap models without rewriting rules or gates. If one part stops, the other two remain auditable instead of passing silently.

## How it compares

| | Ratchet | CI required checks | Review bots | Issue tracker |
| --- | --- | --- | --- | --- |
| What it proves | exact commit + reviewed head + evidence | checks passed on a PR | comments and findings | work status |
| Source of truth | git | platform config | bot service | SaaS database |
| Blocks a release | yes, by exact SHA | merge only | no | no |
| Learns from incidents | yes, with evidence and promotion | no | weakly | no |
| Survives a tool swap | yes | tied to the platform | tied to the bot | tied to the vendor |

Ratchet does not replace CI, code review, or an issue tracker. It connects them to an exact-SHA rule checked before release.

## Roadmap

- **v0.1.0 (released).** Includes `init` and GitHub-backed `gate verify` (exact-SHA push evidence, ancestry, tag/release absence). It also ships the YAML ledger schema, `ci`, `reviewed-head`, `release-gate`, and branch and tag rulesets. Releases include five platform binaries plus `SHA256SUMS`, `scripts/install.sh`, `scripts/install.ps1`, and the CLI surface (`gate`, `ledger`, deterministic `tick run` S1-S4, `audit`).
- **v0.2.0 — Crew mode (released).** Several writers share one ledger and one gate set, with content-addressed entry ids and post-merge budget enforcement. It adds the `docs/ledger/agents.yaml` registry, `author_agent` on agent-written entries, and `ledger verify` for evidence and attestation. Git is the only shared state; there is no scheduler or lease.
- **v0.3.0 — Studio (released).** Builds one offline HTML page with `ratchet studio build` and previews it locally with `ratchet studio serve`. It shows ledger state, entries, candidates, ticks, and audit numbers using the same functions as `ledger lint` and `audit --offline`.
- **v0.4.0 — Code kernel (released).** Interactive and `--print` sessions for OpenAI-compatible and Anthropic endpoints plus a fake provider, eight tools including `note`, per-tool permissions, session save/resume, deterministic compaction, a 2 KB process brief, and gated release commands. The npm package `@ratchet-dev/cli` `0.4.0` is published. The command and its configuration are in [docs/code.md](docs/code.md).
- **v0.5.0 — Crew runs (released).** Adds `ratchet crew` with five subcommands (`plan`, `claim`, `verify`, `release`, `status`): leases are local git refs updated with compare-and-swap, `claim` creates a `crew/<id>` branch and isolated worktree, and `verify` replays every `done_when` command and records the head, exit codes, durations, and output tails. Ratchet does not schedule agents or assign work.
- **v0.5.0 — Candidate issues (released).** `ratchet tick run --issues` opens one GitHub issue per ledger candidate, deduplicated by a ledger marker; the tick comments on and closes the issue when the candidate is promoted or retired.
- **v0.5.0 — Agent-pair review (released).** `review.mode: agent-pair`, `ratchet review sign`, and `ratchet merge <pr>` prove that a second agent thread reviewed the same head. This proves a second thread, not a second person.
- **1.0 — later.** Multi-repo ledgers, app-based tag creation, and an audit dashboard rebuilt from git.

## Contributing

Ratchet is pre-release and keeps a small command surface. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. The PR template asks for the exact reviewed head, what you ran, what you broke by hand, and what you did not try. Any change to user-visible behavior must update both `README.md` and `README.zh-CN.md` together, and CI checks for that.

## License

MIT. See [LICENSE](LICENSE).
