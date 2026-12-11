# Studio — the ledger as one offline page

Studio is a renderer, not an application server. It reads `ratchet.yaml`, `docs/ledger/**`, and
`docs/ticks/*.json`, then writes one self-contained `index.html` plus the JSON snapshot that produced
it. It never writes the ledger and never calls the network.

The published page for this repository is
[2982136527.github.io/ratchet/studio/](https://2982136527.github.io/ratchet/studio/). The site entry
links to it with a relative path, so a fork or a local preview works without a hard-coded domain.

## Build

```bash
bun install
bun src/cli/index.ts studio build                 # docs/studio/index.html + ledger.json
bun src/cli/index.ts studio build --out /tmp/studio --lang zh
```

- Default output is `docs/studio/`. `--out <dir>` writes both files elsewhere; `--lang en|zh` changes
  only the page chrome, never the numbers.
- `bun run build` first, then `./dist/ratchet studio build`, is the packaged-binary route.
- Build exits `0` when the ledger has no lint errors. It still renders the page and exits `4` when the
  ledger has errors; a malformed ledger is shown as a list of findings, not a blank page. A missing or
  malformed `ratchet.yaml` exits `3`.

## Serve

```bash
bun src/cli/index.ts studio serve --port 4173
```

`serve` binds `127.0.0.1` only, serves `/` (HTML) and `/ledger.json`, and rebuilds on every request.
It writes nothing; edit the ledger in another terminal and refresh. `--port 0` picks a free port.
Ctrl-C stops it. This is for local reading, not a hosting product: there are no accounts, no database,
and no writes.

## What the five sections answer

| Section | Question it answers |
| --- | --- |
| **State** | Which repository and review mode am I looking at? Is there a second writer? What schema and last tick? How full is each shard and the whole session against the budget? What lint findings exist? |
| **Entries** | For every entry: what is the statement, state, shard, class key, severity, review basis, and who signed it? What evidence links out? What is the sunset date, and does a guard cover it? |
| **Candidates** | Which entries are still candidates, how many distinct dates do they have, what is missing to promote (`3 dates` or an S1 event), and which tick last saw them? |
| **Ticks** | What did the last six tick reports actually scan, how many findings and candidates did they produce, what was skipped and why, what coverage did they reach, and how far did consecutive windows drift? |
| **Audit** | What are the seven audit metrics, with numerator/denominator and sources, and what exact command recomputes each one? Which metrics are gaps? |

The State section also renders lint findings; a red finding is not hidden behind the audit table.

## Why the numbers agree with the CLI

Studio does not reimplement metrics:

- It calls the same `analyzeLedger` as `ratchet ledger lint`.
- It calls the same `runAudit` as `ratchet audit`, with `offline: true`.
- Counts, review totals, shard budgets, and candidates are projections of those two results; the page
  prints `ratchet audit --offline --json` and `ratchet ledger lint --json` in its footer.

`test/studio.test.ts` proves this on a fixture ledger: the page's audit metrics must equal
`ledger audit --offline --json`, and its counts/violations must equal `ledger lint --json`. If a Studio
number disagrees with either command, Studio is wrong.

The page uses `--offline` deliberately: metrics that would need a network call render as `—`/`unknown`
with a gap reason, never as a fabricated zero. An online `ratchet audit` may therefore show a value
where the page shows a gap; the footer names the exact command that produced the page.

Determinism is part of the contract: the build derives "now" from the latest timestamp in the ledger
files, not from the wall clock, so two builds of the same tree are byte-identical. CI's `studio-drift`
job rebuilds `docs/studio` and fails if the committed files differ.

## What green, amber, and red mean

- **Green** — a review basis of `second-party` (two distinct GitHub logins, proven online), a shard
  within budget, or an audit metric with `ok` status.
- **Amber** — `self-recorded` or `agent review — not a second person`. It is an honest label, not a
  failure. In a `self-signed` repository with one writer, promoted entries will usually be amber: the
  page is saying "no second human proved this", which is exactly true. The headline counts the entries
  that lack a second party. It never calls them approved.
- **Red** — a lint error, an over-budget shard, or a violated audit threshold. Red means the ledger is
  broken, not merely unproven.

A self-signed repository is not a bug in Studio. It is a repository where the author's own signature is
the only review the workflow can verify; amber tells the reader not to mistake that for independent
review.

## Size

The committed snapshot is intentionally small: `docs/studio/index.html` is about 30 KB and
`docs/studio/ledger.json` about 33 KB (62,903 bytes total), well under the 300 KB budget. CSS and the
filter script are inline; there is no CDN, font, image, or compression dependency. `test/studio.test.ts`
also keeps the pair under the budget so a future renderer change cannot silently grow the page.

## Snapshot used in this document

The example numbers below are from
`47ee992719faa3b178e11e11ccb4aa58bb38d0f6` (main after the first Studio phase):

- **16 entries**, **3 promoted**, 13 candidates, 3 rules, 0 guards, 7 shards.
- **3 agent-reviewed**, 0 self-recorded, 0 second-party.
- `review.mode: self-signed`, one owner handle, no tick report yet.

The page's honesty line for this snapshot reads
`3 of 16 entries have no second-party review (0 self-recorded, 3 agent-reviewed)`.
These are a snapshot, not constants: rebuild and update this section when the ledger changes.

## Not in scope

Studio is not a hosted dashboard, not an editor, and not a second source of truth. It does not promote
rules, edit entries, open PRs, or merge anything. The site link is an entry point; the offline page is
the product.
