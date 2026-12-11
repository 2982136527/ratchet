# Changelog

All notable changes to Ratchet are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2026-12-11

Ratchet 0.5.0 adds the crew execution layer, tick candidate issues, and agent-pair review. Local git leases and worktrees isolate parallel task runs under `ratchet crew`, and `ratchet tick run --issues` syncs ledger candidates to GitHub issues. The `ratchet review sign` and `ratchet merge` commands verify exact-head review across two agent threads.

### Compatibility

- `ratchet.yaml` adds no required key, and existing configuration files load unchanged.
- `review.mode` accepts `agent-pair`. Existing configs that omit `review.mode` still load as `self-signed`; `init --github` still chooses `approval` or `self-signed` from the collaborator count and never selects `agent-pair`, so it must be set explicitly. Binaries older than 0.5.0 reject `agent-pair` as a config error, so CI must bump `RATCHET_REF` to 0.5.0 when adopting it.
- `--issues` is an optional flag that is off by default, needs `issues:write`, and never calls the issue API with `--dry-run`.
- Review verdicts come from check-run `conclusion`. A `ratchet merge` run blocked by a stale `status: in_progress` on a successful check can now pass; this is a bug fix, not a weaker gate. A check set made only of `skipped` conclusions still fails because at least one non-skipped `success` is required.
- The global exit-code table is unchanged, including `1` for uncaught internal errors. `ratchet crew` returns 0, 2, 3, 4, or 6 for its own outcomes; tick issue sync failures use 5; `ratchet review sign` and `ratchet merge` use 4 for policy failures and 5 for GitHub errors.

### Added

- `ratchet crew plan <id>` writes `docs/crew/tasks/<id>.yaml` in the current checkout with `--title`, repeatable `--done` and `--scope`, `--out-of-scope`, `--depends-on`, `--issue <n>`, `--force`, and `--dry-run`; it records an issue number without creating an issue.
- `ratchet crew claim <id> --owner <thread-code>` takes local git lease refs at `refs/ratchet/lease/<sha256(scope) first 16 hex>` via `git update-ref` compare-and-swap, allows `generation + 1` takeover of expired leases, rejects overlapping literal path prefixes, creates branch `crew/<id>` and a sibling worktree (`../<repo>-<id>` by default, configurable with `--base` and `--worktree`; `--ttl` defaults to 120 minutes), and writes `docs/crew/runs/<id>.yaml` inside that worktree. Leases stay local and are not pushed or fetched.
- `ratchet crew verify <id>` replays every `done_when` command with `bash -lc` in the worktree (defaulting to the claim record, with `--timeout` defaulting to 600 seconds per command), writes each command, exit code, duration, the last 2000 characters of stdout and stderr, and exact head into the run file, and exits 4 on failure; `--no-run` requires an existing run at the current head whose commands all exited 0 and marks it `evidence-only`.
- `ratchet crew release <id> --owner <thread-code>` clears all leases for the task and removes the claim record while leaving the worktree and `crew/<id>` branch in place.
- `ratchet crew status` takes no arguments and lists tasks under `docs/crew/tasks`, their leases, and the run recorded for the claimed worktree without network calls.
- `ratchet tick run --issues` opens one GitHub issue per new ledger candidate with marker `<!-- ratchet:candidate:<entry-id> -->`, statement title (truncated to 256 characters), stored evidence, scanner (`S1`-`S4`), class key, severity, and rationale. It applies `ratchet:candidate` plus `P0` for S1, `P1` for S2, and `P2` for S3 (recording missing labels as warnings in `data.issues.skipped_labels` without failing), comments and closes issues when entries are promoted, retired, or removed from the ledger, and exits 5 with `tick.issues_*` codes on token or API errors.
- `ratchet doctor` adds a `token.issues` check that inspects classic token scope headers, warns on fine-grained tokens without exposed scopes, and exits 5 on 401 or network errors.
- `ratchet review sign` (`--pr <n> --head <40-hex> --by <thread> --ran "<commands>"`, plus `--broke` and `--not-tried`) checks that the head is green excluding the reviewed-head check and writes `Reviewed-head`, `Reviewed-by`, and `## Ran` into the PR body; `ratchet merge <pr>` (and `--dry-run`) checks that the PR is open against the default branch, that its body names an author thread, that checks are green, `Reviewed-head` matches the current head, `Reviewed-by` differs from the author thread, and `## Ran` is non-empty before merging with `gh pr merge --squash --match-head-commit <head>`.
- `review.mode: agent-pair` enables two-thread review checks in the reviewed-head workflow and adopt template, which print a warning that the check verifies a second agent thread and does not verify a second human.
- Documentation adds crew sections (`### Crew runs` in `README.md`, `### Crew 执行层` in `README.zh-CN.md`) and `--issues` details to both READMEs, new `docs/crew.md`, `docs/crew.zh-CN.md`, `docs/tick.md`, and `docs/tick.zh-CN.md`, chapter 11 `ratchet crew` in `docs/cli.md` (renumbering later chapters), and updated `docs/adopt.md` and `docs/adopt.zh-CN.md`.

### Changed

- `.github/workflows/ratchet-tick.yml` and the adopt template `docs/adopt/workflows/ratchet-tick.yml` request `issues: write`. The repository workflow passes `--issues`; the adopt template does so only when `RATCHET_BOT_TOKEN` is set, and otherwise stays `--dry-run`.
- The reviewed-head workflow and adopt template add the `Reviewed-by` and non-empty `## Ran` checks for `agent-pair`.
- Studio and `ledger lint` accept `review.mode: agent-pair` for type checking and validation without changing behavior for existing modes.
- The `init --github` PR template now includes `Reviewed-by`.

### Fixed

- Accept `skipped` check-run conclusions only when at least one non-skipped `success` (or `pass`) exists in the check set.
- Read verdicts from check-run `conclusion` so a stale `status: in_progress` no longer blocks a check whose conclusion is `success`.
- Fetch checks from the check-runs API (`repos/{repo}/commits/{head}/check-runs?filter=latest`) instead of `gh pr checks` buckets, which copied `status` into the verdict.

## [0.4.0] - 2026-12-11

`ratchet code`: a terminal coding agent that cannot ship what it cannot prove. It streams from your
provider, uses a deliberately short tool list, checks every release action against the exact-SHA gate
in the same run, and records what it learns as ledger candidates instead of rules.

### Compatibility

- `ratchet.yaml` gains a `code:` block. A binary older than this release rejects that key with
  `ledger.config`; in CI, bump `RATCHET_REF` to the release that generated the config (this one)
  instead of deleting the key. This repository's own `ratchet-budget` workflow now builds the
  checkout, so its config and its checker cannot drift.
- Ledger changes are additive: `Entry.source`, `file`/`command` evidence, `evidence.unpinned`, and
  `source.invalid` are new; existing entries and shards keep working.
- `ratchet code` uses the global exit-code table: `7` means a gated command was refused by the gate,
  `130` means user interrupt. Scripts that parsed the old private `3` must switch.

### Added

- `ratchet code [prompt]`: interactive terminal session plus `--print` for CI and pipes, `--brief`,
  `--resume <id>`, `--last`, and `--no-color`.
- Eight tools (`read`, `grep`, `glob`, `write`, `edit`, `bash`, `ask_user`, `note`) with per-tool
  `code.permissions` (`allow` / `ask` / `deny`). `--print` fails closed on every `ask`.
- Gated-command interception: `bash` commands matching `code.gated_commands` run
  `ratchet gate verify --sha <full HEAD> --require-ancestor` fresh in the same run. A refusal prints
  the gate's own output in a `BLOCKED` / `MATCHED` / `REASON` / `MISSING EVIDENCE` / `FIX COMMAND`
  box and never offers a `y/s` override.
- Sessions appended to `.ratchet/local/sessions/<id>.jsonl`, resumable by id, with deterministic
  compaction (first/last 20 lines plus a session pointer) at `code.compact_at`; no model call.
- Deterministic process brief (≤2 KB) injected at session start and printable with
  `ratchet code --brief`: review mode, matching active rules, shard headroom, last tick warnings,
  and the exact gate command.
- Provider layer: `openai-compatible` and `anthropic` streaming providers, credential checks, base
  URL validation, and redaction of keys from provider errors; a scripted `fake` provider for
  key-free CI (`RATCHET_CODE_PROVIDER=fake`, `RATCHET_FAKE_SCRIPT`).
- Ledger evidence: `source: session:<id>` on candidates written by `note`; `file` evidence
  (`path`, `line`, must exist) and self-reported `command` evidence (`command`, `exit_code`).
  `evidence.unpinned` requires a command to be paired with commit/file/check/PR evidence, and
  `ledger verify` reports command evidence separately as `self_reported`, never as verified.
- Bilingual `docs/code.md` plus the README Code section and v0.4 roadmap entry in both languages.

### Changed

- `ratchet ledger verify` JSON now includes `self_reported` alongside `checked`.
- Studio renders file/command evidence without inventing links.

### Fixed

- `ask_user` no longer swallows `Esc` or `Ctrl-C`: both return `user_denied` to the model instead of
  hanging the turn.
- The repository's `ratchet-budget` workflow built a pinned v0.2.0 CLI, which rejected the new
  `code:` key and turned main red; it now builds the checkout it is checking.

## [0.3.0] - 2026-12-11

Studio: the ledger as one page a person opens. Every number on it comes from the same functions
`ledger audit` and `ledger lint` already run, the page is a single offline file, and CI keeps the
committed copy equal to a fresh build.

### Compatibility

- `ratchet studio` is a new command; a v0.2 binary rejects it. Ledgers, `ratchet.yaml`, workflows,
  and adopt templates keep working unchanged.
- The committed page in this repository is rebuilt on release. `studio-drift` fails on a stale copy
  instead of publishing numbers that no longer match the tree, so the failure means "run `studio
  build`", not "the release broke".

### Added

- `ratchet studio build [--out docs/studio] [--lang en|zh]`: writes one self-contained `index.html`
  (inline CSS and JavaScript, no CDN, no fonts, no network calls) plus `ledger.json`, the exact
  snapshot it rendered, and prints the audit command it used. Rebuilding the same tree is
  byte-identical.
- `ratchet studio serve [--port 4173]`: serves the same renderer on 127.0.0.1 only, rebuilding on
  every request, read-only against `ratchet.yaml`, `docs/ledger/**`, and `docs/ticks/*.json`.
- Five sections: state (review mode, owner handles, schema version, last tick, per-shard budget),
  entries (all entries with review basis, evidence links, sunset, and guard coverage), candidates
  (distinct dates and what promotion still needs), ticks (window actually scanned, findings, skipped
  candidates with their codes, drift between windows), and audit (every metric with its recompute
  command).
- Honest colour: second-party reviews are green; `review_basis: agent` and `self` are amber, and the
  page summary counts how many entries have no second-party review. The page never calls a
  self-recorded entry approved.
- `studio-drift` CI job: rebuilds the page and fails when `docs/studio/` differs from the tree.
- Bilingual guides (`docs/studio.md`, `docs/studio.zh-CN.md`), a README section in both languages,
  and a site entry pointing at the published page.

### Changed

- Tick reports label each scanner with the running Ratchet version; a report now says which
  implementation produced it instead of a fixed string.

### Fixed

- Tick reports hard-coded the scanner version `0.2.0`, so a v0.2.0-era report field drifted from
  `ratchet version`. `SCANNER_VERSION` now follows `src/version.ts`.

## [0.2.0] - 2026-12-11

Crew mode: several agents and at least one human writing one ledger at once. Concurrent writes
converge instead of colliding, the budget verdict becomes authoritative after merge, and agent
identity gets a checked-in registry that `lint` and `doctor` check.

### Compatibility

- No migration. Existing ledgers keep working: counted `L-<shard>-<4 digits>` ids stay valid, `ledger
  lint` counts them in `legacy_ids` and never rewrites them, and `ratchet init` without `--crew`
  writes the same files as v0.1.5.
- `ratchet init --crew`, `ratchet ledger verify`, and `ledger lint --budget` are new commands and
  flags; a v0.1 binary rejects them, so move a workflow's pin to `v0.2.0` before adding `--budget`.
- The three agent lint findings only fire on entries (and rules) that set `author_agent`, so a
  repository without a registry gains no new errors until an agent writes.
- Agent review now needs a registry row. `ledger.promotion.agent_handles` is deprecated: `ledger
  promote` reads only `docs/ledger/agents.yaml`, so a login listed only in `ratchet.yaml` no longer
  records `review_basis: agent`. `ledger lint` and `ratchet doctor` warn while the old list is
  non-empty and name the migration; v0.3 removes the key.
- `ledger verify` changes meaning: v0.1's documented `open_since` verify subcommand was never wired,
  so no working command disappears; the name now re-checks every promoted entry.

### Added

- Content-addressed entry ids: `L-<shard>-<sha256(class_key + ":" + first_evidence_id)[0:12]>`, so the
  same event on two machines produces the same id and a duplicate write is a no-op. v0.1's counted
  `L-<shard>-<4 digits>` stays valid, and `ledger lint` reports `legacy_ids` in its data (ADR-0005 D1).
- `ratchet ledger lint --budget`: the budget-only verdict (`shard.over_budget`, `session.over_budget`,
  `promotion.rules_over_budget`). A `budget` job runs it with `--strict` on pushes to `main`, which is
  the authoritative check after a merge (ADR-0005 D2).
- `ratchet init --crew`: writes `docs/ledger/agents.yaml`, appends shard owner lines to
  `.github/CODEOWNERS`, and adds `.github/workflows/ratchet-budget.yml`, the post-merge budget job
  running `ledger lint --strict` on the same pin as the other adopt workflows (ADR-0005 D3/D4). The
  seeded row names the agent's GitHub login in `github_handles`, so a freshly initialized repository
  already classifies that agent's review correctly.
- `ledger add --author-agent <key>` records the automation identity next to `created_by`. Lint rejects
  an unregistered `author_agent` (`agent.unregistered`), an agent that signed its own `verified_by`
  (`agent.self_review`), and an agent used as both author and reviewer (`agent.dual_role`).
- `ratchet ledger verify`: re-reads every promoted entry's evidence and `attested_at_commit` from
  GitHub, checking existence, commit ancestry, and commit author. `--strict` turns a missing
  attestation warning into exit 4; unreadable evidence is exit 5, never a pass.
- Registry rows carry `github_handles`: the GitHub logins that count as that agent. `ledger promote`
  reads this list to classify an agent reviewer, so one registry answers both "who may write" and
  "who is not a second human". Lint rejects an empty list (`agent.invalid`) and a login claimed twice
  (`agent.handle_duplicate`).
- `ratchet doctor` checks `crew.agents`, `crew.codeowners`, and `crew.budget_workflow` when
  `agents.yaml` exists, names the exact missing or mismatched CODEOWNERS line, and warns
  (`crew.promotion_handles`) while the deprecated `ledger.promotion.agent_handles` is non-empty.

### Changed

- `ledger add` mints the content-addressed id when `--id` is omitted; adding the same event twice
  reports `unchanged` and writes nothing.
- `ledger promote` decides whether a reviewer is an agent from `docs/ledger/agents.yaml` only.
  `ledger.promotion.agent_handles` in `ratchet.yaml` is deprecated, warns in `ledger lint` and
  `ratchet doctor` while non-empty, and is removed in v0.3.
- `ledger verify` now names the promoted-entry evidence/attestation check; the v0.1 contract's
  `open_since` verify subcommand was never wired, so its old section moved to this new behavior.
- `ledger lint` names the overflow and the split (`shards/<name>-2.yaml` plus `index.yaml`) in
  `shard.over_budget` instead of only totals.
- Tick reports (`ticks/<tick_id>.json` and the markdown report) no longer carry
  `started_at` / `finished_at` / `duration`, so two machines ticking the same window write
  byte-identical files (ADR-0005 D5).

### Fixed

- Two writers could mint the same counted entry id for different events, so a merge produced
  `id.duplicate` for two entries that were both legitimate.
- `ledger promote` without `--rule-id` derived `R-<shard>-<12 hex>` from the entry id, then rejected it
  as `id.invalid` because rule ids only accepted four digits. Rule and guard ids now accept the same
  legacy and content forms as entry ids, so the derived id is legal and distinct per entry.

## [0.1.5] - 2026-12-11

### Added

- `review.mode: approval | self-signed`. In `approval`, `reviewed-head` needs an `APPROVED` review by an
  account other than the PR author whose review body or PR comment names the current head; the
  author-edited PR body is not evidence and fails with "You are signing your own PR". `self-signed`
  keeps the body check, prints a warning, and cannot record `promotion.review_basis: second-party`
  (#29).
- `ratchet doctor` reports `review.writers`: how many collaborators have write access, and with only
  one it says approval cannot prove a second person (#29).
- `ratchet init --github` picks `review.mode` from that count — more than one writer writes
  `approval`, exactly one writes `self-signed` with the reason, an unreadable list keeps `approval`
  as the safe default — and reports the decision as `review_mode` / `review_reason` in JSON. An
  existing `ratchet.yaml` is never rewritten (#30).
- Every subcommand has its own help page: `ratchet gate verify --help` lists the gate flags instead of
  the front page, `ratchet help <command>` prints the same page, and the top-level `--help` is
  unchanged (#31).

### Changed

- **Breaking for newly initialized repositories.** `ratchet init` now writes
  `review: {mode: approval}`, and `init --github` writes `self-signed` instead when the collaborator
  list shows a single writer. The PR body signature alone no longer satisfies `reviewed-head` in
  approval mode: a second account must approve the PR and name the head. Upgrading an existing repository is not a break: a `ratchet.yaml` without a `review`
  key still loads as `self-signed`, and `init` never rewrites an existing config, so approval is opt-in
  by writing `review.mode: approval` (#29, #30).
- `tick run` reports the interval it actually scanned. `window.from` / `window.to`, the human `window`
  line, and `tick_id` derive from each source's start (watermark or `--since`, minus `overlap_hours`)
  and end (`now` or `--until`, minus `lag_minutes`) instead of echoing `--since` / `--until`, so the
  tick id of a manual backfill changes once (#31).
- `docs/adopt/workflows/*` pins `RATCHET_REF` to the `v0.1.4` commit, and the adopt guides' version
  examples follow it (#27).
- The generated release notes install `@ratchet-dev/cli` from npm instead of calling the package
  "coming soon" (#28).

### Fixed

- `ratchet <command> --help` printed the global help, so each command's own flags were invisible
  (#31).
- `tick.window_too_wide` hardcoded 30 days in its instruction and suggested a `--since` that still
  exceeded the budget. It now uses `tick.max_window_days`, names the per-source overlap, and prints a
  `--since` / `--until` pair that fits (#31).

## [0.1.4] - 2026-12-11

### Added

- `CHANGELOG.md`, covering 0.1.0 → 0.1.4.
- `promotion.review_basis` on rules: `second-party`, `agent`, or `self`. `reviewed_by` is reserved for
  a proven second person and `verified_by` records an agent's check; a ledger without the field loads
  as `self` with a warning, and claiming `second-party` without evidence is an error (#25).
- `ratchet doctor` fails with exit 4 when a branch ruleset requires a check context that no job ever
  reported, and names the contexts it did see (#23).

### Changed

- `ratchet tick run` exits 4 whenever it skipped a candidate. The candidates that passed are still
  written; `data.warnings[]`, `errors[]`, the human `WARNINGS` block and the report header name each
  skipped candidate and its fix. A skipped candidate used to exit 0 and report `complete` (#24).
- Every command resolves GitHub credentials through one resolver: `RATCHET_GITHUB_TOKEN` > `GH_TOKEN`
  > `GITHUB_TOKEN` > `gh auth token`; `RATCHET_NO_KEYRING=1` (and `--offline`) disable the keyring
  fallback (#23).
- Ledger shards may be namespaced (`verification/ci`): the entry id prefix stays the first segment,
  the file path comes from `index.yaml`, and a red-check candidate routes to the shard that owns the
  failing pipeline (#24).
- Ledger writes omit empty optional fields, about seven lines per entry (#24).

### Fixed

- `tick` emitted `unverified` candidates whose `why` failed its own `why.no_cost_marker` rule, so the
  tick could produce entries its own lint rejects (#24).
- `doctor` reported `ok` for a required context that never existed (#23).
- Credential resolution disagreed between commands: `doctor` read the `gh` keyring while
  `gate`/`tick`/`audit` only read the environment (#23).

## [0.1.3] - 2026-12-10

### Added

- `publish-npm.yml` publishes `@ratchet-dev/cli` only for a tag that `gate verify` accepts: an
  exact-SHA green `ci` push run, an ancestor of `main`, and a package name and version that match the
  tag (#15).
- `npm-access-check.yml` diagnoses a published package that `npm i` cannot resolve, and flips a
  `restricted` package to public (#18).
- An OpenCode plugin (`plugins/opencode-ratchet`) that exposes `/ratchet-gate`, `/ratchet-doctor` and
  `/ratchet-tick` and refuses tag, release, or publish shell calls that `gate verify` would reject
  (#16). The plugin is not published to npm.

### Changed

- The npm package is `@ratchet-dev/cli`, renamed from `@ratchet/cli` (#14).

### Fixed

- A published-but-uninstallable 0.1.3: the packument root returned 404 because the package was
  `restricted`, not because of registry lag (#18).

## [0.1.2] - 2026-12-10

### Added

- `ratchet init --github` writes the three workflows, the PR template, `ratchet.yaml` and a
  three-shard ledger; `ratchet doctor` proves the wiring and names what is missing (#12).
- A Node bundle (`npm/dist/ratchet.js`) built from the same source, with a tarball assertion and a CI
  smoke that installs it globally under Node (#13).

## [0.1.1] - 2026-12-10

### Added

- `windows-smoke` builds the windows-x64 asset on a real Windows runner and runs `--version`,
  `init`, and `gate verify` (#11).
- `gate verify` reports a missing `git` as `gate.git_missing` (exit 5) and names the fix;
  `--no-require-ancestor` lets the command continue without ancestry (#11).
- The public surface: comparison page, adoption guide, and site (#9).

### Fixed

- The default download was the v0.1.0 binary, whose S4 scanner aborted on semver tags with dots
  (#11).
- One invalid candidate dropped the whole tick; the tick now skips it, writes the rest, and
  sanitizes S4 class keys (#10).

## [0.1.0] - 2026-12-10

### Added

- `ratchet init`, `gate verify` against exact-SHA GitHub Actions evidence with a fail-closed exit 5,
  the ledger CLI (`add` / `promote` / `retire` / `list` / `lint`) with hard budgets, the deterministic
  tick scanners S1–S4, and `audit` (#2, #5, #6, #7).
- Five prebuilt binaries (linux x64/arm64, darwin x64/arm64, windows x64) with `SHA256SUMS` and the
  no-sudo installers `install.sh` / `install.ps1` (#8).
- The v0.1 contract: PRD, CLI contract, data model, and code standards (#1, #3, #4).

[Unreleased]: https://github.com/2982136527/ratchet/compare/v0.1.5...HEAD
[0.1.5]: https://github.com/2982136527/ratchet/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/2982136527/ratchet/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/2982136527/ratchet/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/2982136527/ratchet/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/2982136527/ratchet/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/2982136527/ratchet/releases/tag/v0.1.0
