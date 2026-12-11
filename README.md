# Ratchet

**Make the right thing happen without anyone remembering it.**
**让正确的事不需要被记住。**

English | [简体中文](README.zh-CN.md)

[![ci](https://github.com/2982136527/ratchet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/2982136527/ratchet/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Why Ratchet

An agent can open a pull request in minutes. The expensive part is everything after: proving that
the exact commit was tested, remembering why a rule exists, and noticing the same class of bug
three weeks later. At high throughput, discipline loses to throughput. CI runs get cancelled, tags
land on commits nobody verified, and "I tested it" quietly means the happy path.

Ratchet moves those checks out of memory and into the repository. Progress can ratchet up, but it
cannot quietly slide back.

## What it does

### Gate — release only an exact, verified commit

A release gate that accepts a full 40-character SHA, never a branch name or a short SHA. The commit
must be on the default branch and have a completed, successful CI run for that exact commit. If the
evidence is missing or ambiguous, the gate fails closed instead of guessing. It runs before a tag is
created and verifies the tag again after it is pushed.

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

### Ledger — lessons that live in git

A lesson ledger next to the code: every entry has evidence, an owner, a review date, and a check.
Lessons are reviewable diffs, not a wiki. A linter enforces the schema and a strict shard budget, so
the ledger cannot grow into a second knowledge base nobody reads. Promotion from lesson to hard rule
requires independent incidents, not a strong opinion. The budget is a hard failure: over 150 lines per
shard or 24KB for the worst-case session, the pull request goes red with a fix instruction, because an
over-budget ledger is loaded into every future session. Promotion also records who actually checked
it: `second-party` (a different human, proven by GitHub with `--online`), `agent` (a trusted agent
re-read the evidence and wrote down what it checked), or `self` (the author's own record, which the
linter flags while the rule is active).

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

### Crew — several writers, one ledger

`init --crew` registers automation identities in `docs/ledger/agents.yaml`, maps each shard to its
owner in `.github/CODEOWNERS`, and adds a post-merge budget workflow. Every agent-written entry
records `author_agent`, and the linter rejects an unregistered key, an agent that signed off on its
own entry, and an agent named as both author and independent reviewer. The registry also decides
whether a reviewer is an agent: a login listed in a row's `github_handles` records
`review_basis: agent`, while the older `ledger.promotion.agent_handles` list in `ratchet.yaml` is
deprecated and warns when non-empty. Entries can pin
`attested_at_commit`; `ratchet ledger verify` re-reads GitHub to check that the evidence still
exists, the commit is an ancestor of the default branch, and its author matches the entry. The
registry format and failure codes are in [docs/crew-mode.md](docs/crew-mode.md).

### Tick — review the merged work on a clock

A scheduled review that reads everything merged since a watermark and writes candidate lessons plus
`docs/ticks/<tick_id>.md`. Four deterministic scanners (revert, repeat fix, red on main, fix release)
run with zero model calls. Each source has its own `(at, id)` watermark, rerunning the same window is
byte-identical, and an unreadable source fails closed instead of pretending the window was empty. The
`window` line and `tick_id` in the report name the interval actually scanned — each source starts its
`overlap_hours` before the watermark — so a backfill's `--since` is an event lower bound, not the
scan's first instant. The tick can add evidence and propose rules; it cannot promote rules, edit
workflows, or merge its own work. The clock lives in CI, so nobody has to remember to run it.

```bash
ratchet tick run --since 2026-12-01T00:00:00Z
```

### Audit — recompute the six numbers

`ratchet audit` reads the ledger and GitHub to report release satisfaction, red-on-main stock and
half-life, tick coverage and lag p95, promotion rate, ledger size, and guard-test coverage. Missing
data is `unknown`, never 0. Thresholds are observation-first: a missed target is shown as `warn`;
`--strict` turns it into exit 4.

```bash
ratchet audit --period 2026-Q4 --json
```

### Studio — see the ledger without opening YAML

`ratchet studio build` renders the ledger as one offline HTML page: state, entries, candidates, ticks,
and the six audit numbers, all from the same functions as `ratchet ledger lint` and
`ratchet audit --offline`. Green means a second party proved it; amber means self-recorded or
agent-reviewed, and the page counts what lacks a second party instead of calling it approved. Read the
live snapshot for this repository at
[2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/), or build your own
with `ratchet studio build`.

### Code — an agent that cannot ship what it cannot prove

`ratchet code` is the v0.4 terminal coding harness. It streams from an OpenAI-compatible endpoint or
Anthropic against a small tool set: `read`, `write`, `edit`, `grep`,
`glob`, `bash`, `ask_user`, and `note`. By default, `write`, `edit`, and `bash` print the diff or
exact command and ask for confirmation before running, while each completed message and tool result is
appended to a local resumable session file. Release commands matching `code.gated_commands` (by
default `git tag`, `git push --tags`, `npm publish`, `gh release create`, `cargo publish`, and
`docker push`) cannot be overridden by tool permissions and require `ratchet gate verify` to pass for
the exact current `HEAD` in the same run. Provider keys (`OPENAI_API_KEY` and `ANTHROPIC_API_KEY`)
are read only from environment variables and never written to `ratchet.yaml`, session files, logs,
or error messages; configuration, endpoint resolution, the process brief, and the privacy boundary
are documented in [docs/code.md](docs/code.md).

## Where Ratchet fits

Ratchet is an execution and verification plane, not an orchestrator. It owns exact-SHA gates, a
git-backed ledger, and the periodic tick that reviews merged work; any orchestrator — a human review
queue, CI, or a captain/crew-style agent team — sits above it and calls those operations, and Ratchet
itself does not schedule agents, assign work, or decide who reviews what. v0.1 is a CLI plus CI;
v0.2 adds crew-mode ledger semantics for several writers, but still no scheduler. v0.3 adds Studio,
an offline page that renders the ledger; a desktop client is later.

## 30-second quickstart

Pick one route. The install script, the release binary, and `bunx` need no sudo; a global npm install
may need a writable npm prefix.

**Install script — macOS and Linux.** Downloads the release binary for your platform, verifies
`SHA256SUMS`, and installs to `~/.local/bin`:

```bash
curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
```

**Windows — PowerShell.** Installs under `%LOCALAPPDATA%\Programs\ratchet\bin` and adds it to your
user `PATH`:

```powershell
irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
```

**Bun, no download.** With Bun >= 1.4, run the CLI straight from the repository:

```bash
bunx --bun github:2982136527/ratchet --version
```

**Or download a binary.** Every release ships `ratchet-darwin-arm64`, `ratchet-darwin-x64`,
`ratchet-linux-arm64`, `ratchet-linux-x64`, `ratchet-windows-x64.exe`, and `SHA256SUMS` on the
[releases page](https://github.com/2982136527/ratchet/releases). Verify before running:
`sha256sum -c SHA256SUMS` (Linux) or `shasum -a 256 -c SHA256SUMS` (macOS).

**npm — Node >= 20.** `@ratchet-dev/cli` is on the npm registry:

```bash
npm install -g @ratchet-dev/cli
ratchet version
```

Without a global install, prefix each command with `npx @ratchet-dev/cli`, for example
`npx @ratchet-dev/cli doctor --offline`.

Then, in any repository, two commands wire the gate and tell you what is still missing:

```bash
mkdir -p /tmp/ratchet-demo && cd /tmp/ratchet-demo
git init -q -b main
git commit --allow-empty -q -m init
ratchet init --github --repo acme/demo
git add -A && git commit -q -m "chore: adopt Ratchet"
ratchet doctor --offline
```

Replace `acme/demo` with your own `owner/name` before running `init`: an existing `ratchet.yaml` is
reused, so a placeholder written now stays.

`init --github` writes `.github/workflows/ratchet-gate.yml`, `ratchet-reviewed-head.yml`,
`ratchet-tick.yml`, the PR template, `ratchet.yaml`, and `docs/ledger/`. It is idempotent; an
existing `ratchet.yaml` is reused, an existing PR template is appended to, and a customized workflow
is a conflict (exit 6) until you rerun with `--force`. `doctor` checks git, the token, all three
workflows, the template, the ledger, and the branch's required checks. Errors exit non-zero; warnings
(admin rights, a missing token, a single-writer repository) exit 0 until you add `--strict`. Without `--offline` it also calls GitHub and checks the token's scopes.

`init --github` reads the collaborator list and writes `review.mode`: more than 1 writer → `approval`
(the reviewed-head check requires an APPROVED review from a different account whose review body or PR
comment names the current head); exactly 1 → `self-signed`, with an explanation that no second pair of
eyes exists; unreadable → `approval` as the safe default. An existing `ratchet.yaml` is never changed.

The gate itself is still one command. Ask it about a short SHA:

```bash
ratchet gate verify --sha "$(git rev-parse --short HEAD)"
```

You will get a refusal, and that is the product working:

```text
[ratchet:gate.bad_sha] --sha must be a full 40-character commit SHA (got 7 characters)
```

Now give it the full SHA:

```bash
ratchet gate verify --sha "$(git rev-parse HEAD)" --require-ancestor
```

With a token that can read Actions (`GH_TOKEN` or `GITHUB_TOKEN`, scopes `contents:read` and
`actions:read`), the gate queries GitHub and exits 0 only when that exact SHA has a completed,
successful `ci` **push** run on `main` and is an ancestor of `main`. Without a token it exits 5
(EXTERNAL) — it refuses to guess.

`ci` here is the workflow's `name:`, not the file name or the job name. If your test workflow is
called something else, change `gate.required_workflows` in `ratchet.yaml` before verifying; a
repository with no matching workflow exits 3 (`workflow_unknown`) with the exact fix, which is a
configuration error rather than a green run.

Every command resolves the token the same way: `RATCHET_GITHUB_TOKEN`, `GH_TOKEN`, or
`GITHUB_TOKEN` first, then `gh auth token` when the environment is empty. Set
`RATCHET_NO_KEYRING=1` in CI so a missing token cannot fall back to a developer's keyring.

If `~/.local/bin` is not on your `PATH`, add it (`export PATH="$HOME/.local/bin:$PATH"`). With the
`bunx` route, prefix every command with `bunx --bun github:2982136527/ratchet`, for example
`bunx --bun github:2982136527/ratchet gate verify --sha <40-hex>`.

## Use it inside OpenCode

`plugins/opencode-ratchet` puts Ratchet where the agent already works: three slash commands, and a
fail-closed guard in front of the commands that publish. The guard calls the same CLI, so
`ratchet.yaml` stays the only place release policy is configured; the plugin only checks that
`ratchet.yaml` exists and never writes the repository.

### Commands

| Command | What it does |
| --- | --- |
| `/ratchet-gate [<sha\|ref>] [--tag <tag>]` | Runs `ratchet gate verify` on `HEAD` or the given ref and puts the verdict — including the four-part failure — into the session. |
| `/ratchet-doctor [--offline]` | Runs the doctor: git, token, workflows, PR template, ledger, required checks. |
| `/ratchet-tick [--dry-run]` | Runs one deterministic tick, lists the candidates, and names every file it wrote. |

### Guard

Before a `shell` call runs, the plugin reads the command. If it would create a tag, create a
release, or publish a package, the call is refused unless the gate exits 0 for the exact SHA that
would become permanent:

| Command | What the guard verifies |
| --- | --- |
| `git tag <name> [ref]` | `gate verify --sha <ref or HEAD> --tag <name>` |
| `gh release create <tag> [--target <full sha>]` | the tag's commit; `--tag` is added when the release would create the tag |
| `npm publish` / `pnpm` / `yarn` / `bun publish` | `gate verify --sha HEAD` |
| `git push origin <tag>` | the tag's commit |
| `git push --tags` / `--mirror` | refused; push one tag at a time |

The refusal is an instruction: what was blocked, the exact gate command, why it is expensive,
where to fix it, what to write, and how to verify. If the gate cannot run — missing binary, missing
token, timeout, unreadable output, or a plugin exception — the call is refused; it never falls
through to allow.

`git tag -l`, `git tag -d`, `npm publish --dry-run`, and commands that do not publish are left
alone. A command that uses command substitution (`$(...)`, backticks, process substitution) and
mentions a publish command is refused, because the target cannot be read from the text; a publish
that runs after a `cd` is refused for the same reason, because the gate would check a different
repository.

### Install

```bash
npm install --save-dev @ratchet-dev/opencode-ratchet
```

It needs `ratchet` 0.3.0 or newer (declared as a peer dependency), and OpenCode installs npm plugins
with Bun at startup. Enable it in `opencode.jsonc`:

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

A local checkout works too: copy `plugins/opencode-ratchet` to `.opencode/plugins/opencode-ratchet`,
or point `"package"` at that directory.

`binary` is optional: without it the plugin looks for `node_modules/.bin/ratchet`, then
`dist/ratchet`, then `ratchet` on `PATH`. `timeoutMs` defaults to 120000. It is active only in a
project whose root has `ratchet.yaml`.

### It is not a security boundary

The hook runs in the same process as the agent, and the operator controls both the process and its
config. On OpenCode v2.5.1 the hook still blocks under `--auto` — an ungated `git tag` was refused
with `--auto` set — but `--auto` skips permission prompts, so permission prompts are not the gate.
Removing the plugin from `opencode.jsonc`, running the release in a terminal, or hiding it in a
wrapper (`make release`, `printf … | bash`, `xargs git tag`, `gh api -X POST …/releases`) all bypass
it. Real isolation is a container or CI job without write credentials, with `ratchet gate verify`
still enforced by `release-gate` before any tag exists.

Built against OpenCode v2 (`@opencode/plugin` 2.5.1): `ctx.tool.hook("execute.before")` (a thrown
error blocks the call), `ctx.command.transform`, and `ctx.session.prompt`. OpenCode 1.x is not
supported.

## How it works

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

Memory lives in git, so it is reviewable and portable. The clock lives in CI, so it fires without
anyone remembering. Judgment lives in the harness, so the model can change without rewriting the
rules or the gates. If any one plane stops, the other two remain auditable instead of silently
passing.

## How it compares

| | Ratchet | CI required checks | Review bots | Issue tracker |
| --- | --- | --- | --- | --- |
| What it proves | exact commit + reviewed head + evidence | checks passed on a PR | comments and findings | work status |
| Source of truth | git | platform config | bot service | SaaS database |
| Blocks a release | yes, by exact SHA | merge only | no | no |
| Learns from incidents | yes, with evidence and promotion | no | weakly | no |
| Survives a tool swap | yes | tied to the platform | tied to the bot | tied to the vendor |

Ratchet does not replace CI, review, or an issue tracker. It connects them to a rule that cannot be
argued with at release time.

## Roadmap

- **v0.1 — v0.1.0.** `init`, GitHub-backed `gate verify` (exact-SHA push evidence, ancestry,
  tag/release absence), the YAML ledger schema, `ci`, `reviewed-head`, `release-gate`, and
  branch/tag rulesets are in. Every release ships five platform binaries plus `SHA256SUMS`, with
  `scripts/install.sh` and `scripts/install.ps1` as the no-sudo installers. The v0.1 command
  surface (gate, ledger, deterministic `tick run` S1-S4, `audit`) is implemented; generated
  workflows and presets come next.
- **v0.2 — hardening.** Guard tests with red proofs, ledger query commands, merge-queue integration,
  and the first quarterly audit.
  - **Crew mode (v0.2, not released).** Several agents sharing one ledger and one gate set:
    content-addressed entry ids, post-merge budget enforcement, a registry of automation identities,
    `author_agent` on every agent-written entry, and `ledger verify` for evidence and attestation.
    There is no claim/lease and no scheduler; git stays the coordination primitive.
- **v0.3 — Studio (not released).** One offline page for people who do not write CI: read the ledger,
  its evidence, candidates, ticks, and audit numbers, and see which review claims are proven. It is a
  renderer, not a hosted dashboard; a desktop client is later.
- **v0.4 — Code kernel (not released).** Interactive and `--print` sessions around OpenAI-compatible
  and Anthropic providers, plus a scripted `fake` provider for CI: eight tools including `note`,
  per-tool permissions, session save/resume, deterministic compaction, a 2 KB process brief, and
  gated release commands that cannot be talked past.
- **1.0 — later.** Multi-repo ledgers, app-based tag creation, and an audit dashboard rebuilt from
  git.

## Contributing

Ratchet is pre-release and the command surface is intentionally small. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. The PR template asks for the exact
reviewed head and for what you ran, what you broke by hand, and what you did not try. If a change
affects user-visible behavior, update both `README.md` and `README.zh-CN.md`; CI checks that the pair
changes together.

## License

MIT. See [LICENSE](LICENSE).
