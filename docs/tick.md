# Tick — turn candidates into tracked work

`ratchet tick run` scans a window, writes candidate lessons to the ledger, and never promotes them.
`--issues` adds the missing tracking surface: every candidate gets a GitHub issue, and the issue is
closed with an outcome when the candidate is promoted or retired.

The scan itself remains deterministic. Issues are an external side effect, not part of the ledger
truth; the ledger entry and its audit event are written first.

## Run

```bash
ratchet tick run --since 2026-12-01T00:00:00Z --dry-run   # inspect; no files, no issues
ratchet tick run --since 2026-12-01T00:00:00Z --issues     # write candidates and sync issues
```

`--issues` is off by default for local/non-TTY use and on in the scheduled workflow
(`.github/workflows/ratchet-tick.yml`). `--dry-run` never calls the issue API, even with `--issues`.
The workflow uses the repository's `issues: write` permission when it runs with `GITHUB_TOKEN`, or the
`RATCHET_BOT_TOKEN` secret when that is configured. After a successful write, the scheduled
workflow rebuilds `docs/studio` and commits it with the ledger so `studio-drift` stays green. The
scheduled workflow writes `Agent: ratchet-tick workflow / thread TICK-1` as the first line of its PR.
`TICK-1` is the reserved author code for the timed tick, not an agent thread; it lets a reviewer's
`Reviewed-by` be proven different.

## What an issue contains

Each new candidate becomes an issue whose title is the candidate `statement`. The body contains:

- the deduplication marker `<!-- ratchet:candidate:<entry-id> -->`;
- the evidence lines the ledger stored: commit SHA, pull request, check run, release, file, or command;
- the scanner that found it (`S1`–`S4`), class key, severity, and why the candidate is worth fixing;
- the label decision, including any label that was skipped because the repository does not define it.

The ledger entry id is authoritative. If a candidate is re-observed, the tick does not open a second
issue. If a human closes a candidate issue while the ledger entry is still a candidate, the tick
leaves it closed; reopening a human decision is not automatic.

## Deduplication and closure

The marker is the deduplication key. The tick lists open and closed issues, parses the marker, and
only creates an issue when no marker exists for that entry id.

A marker issue is closed and receives a comment when the entry is no longer a candidate:

- `promoted`: the comment names the rule id;
- `retired`: the comment names the retirement reason;
- entry absent from the ledger: the comment says the entry is gone.

A rerun after a partial issue-sync failure is safe: existing markers are reused and missing ones are
created. The tick writes ledger candidates before it calls the issue API, so a failed sync can leave a
valid ledger candidate without an issue; rerun with `--issues` to backfill it.

## Labels

| Label | When |
| --- | --- |
| `ratchet:candidate` | every candidate issue |
| `P0` | ledger severity `S1` |
| `P1` | ledger severity `S2` |
| `P2` | ledger severity `S3` |

`S1`–`S3` are the ledger's promotion/ordering severity, not a promise about user impact. The `P0`–`P2`
labels are a triage convenience; the body always carries the original ledger severity.

If a label does not exist in the repository, the tick creates the issue without it and prints a
warning plus `data.issues.skipped_labels`. It does not create labels. Create them once with:

```bash
gh label create ratchet:candidate --color 1f6feb
gh label create P0 --color d1242f
gh label create P1 --color d29922
gh label create P2 --color 6e7781
```

## Token and permissions

The issue API needs `issues:write`; reading the issue list and labels needs `issues:read`. A
fine-grained token needs both. A classic token needs the `repo` scope (or `public_repo` on a public
repository).

`ratchet doctor` reports a `token.issues` check:

- `ok` when a classic token's `X-OAuth-Scopes` header includes `repo`/`public_repo`;
- `warn` when a classic token lacks that scope, or when a fine-grained token does not expose scopes in
  headers (the latter cannot be proven without a write probe);
- `error` on a rejected token or a network failure.

The runtime is the enforcement point: without a token, `--issues` exits **5** before writing anything.
If GitHub refuses the first write with 401/403, the command exits **5**, names the issue API, and gives
the repair command. A missing label is never a failure.

## Failure behavior

| Failure | Exit | Code |
| --- | --- | --- |
| missing token before a write | 5 | `tick.issues_token_missing` |
| malformed token | 5 | `tick.issues_token_invalid` |
| token rejected while syncing | 5 | `tick.issues_auth` |
| token cannot access/write issues | 5 | `tick.issues_forbidden` |
| issue API network failure | 5 | `tick.issues_network` |
| issue API budget exhausted | 5 | `tick.issues_budget` |
| repository/issue not found | 5 | `tick.issues_not_found` |
| unexpected issue API response | 5 | `tick.issues_api` |

The human summary adds `ISSUES N created, M closed`; the JSON result adds `data.issues` with
`status`, counts, skipped labels, warnings, and issue numbers for entries it created or closed. An issue-sync failure is also
in `data.issue_error` and `errors[]`.

## Tests

`test/tick.test.ts` proves that two candidates create two issues and a rerun does not duplicate them.
`test/tick-issues.test.ts` exercises the GitHub client against a fake HTTP GitHub, checks the marker,
evidence, labels, label-missing behavior, and auto-closes a promoted issue. No test calls a real
GitHub repo, and CI never needs a provider or issue-creation write outside the mock.
