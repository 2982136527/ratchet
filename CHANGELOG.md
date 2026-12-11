# Changelog

All notable changes to Ratchet are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/2982136527/ratchet/compare/v0.1.4...HEAD
[0.1.4]: https://github.com/2982136527/ratchet/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/2982136527/ratchet/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/2982136527/ratchet/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/2982136527/ratchet/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/2982136527/ratchet/releases/tag/v0.1.0
