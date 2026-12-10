export const HELP = `ratchet 0.1.0 — process-native guardrails for agent-written code

USAGE
  ratchet [global options] <command> [options]

COMMANDS
  init                 Create ratchet.yaml and the ledger skeleton
  gate verify          Check whether an exact SHA is release-green
  ledger lint          Validate schema, evidence, and the 24KB budget (exit 4 on failure)
  ledger add           Create a candidate entry; evidence is mandatory
  ledger promote       Promote a candidate to a rule; needs a second reviewer
  ledger retire        Move an entry to archive/ with a reason and date
  ledger list          Filter entries by shard, state, or owner (--json)
  version              Print the version
  help                 Show this help

GLOBAL OPTIONS
  --config <path>      Config file (default: ./ratchet.yaml; env: RATCHET_CONFIG)
  --repo <owner/name>  Override the repository in config
  --json               Print exactly one JSON document on stdout
  --quiet              Only print errors
  --no-color           Disable color (color is not used in this bootstrap)
  -h, --help           Show help
  -V, --version        Print the version

INIT OPTIONS
  --dir <path>         Repository to initialize (default: .)
  --ledger-dir <path>  Ledger root (default: docs/ledger)
  --shards <a,b,c>     Initial shard names (default: core)
  --owner-handle <h>   Human GitHub handle for index.yaml (default: gh api user)
  --preset minimal|standard  Ledger-only skeleton; workflows are not generated yet
  --dry-run            Print the plan without writing

GATE VERIFY OPTIONS
  --sha <40 hex>       Required. Full commit SHA; short SHAs exit 2.
  --workflow <name>    Required workflow name; repeatable (default: gate.required_workflows)
  --event <event>      push (default), pull_request, or merge_group
  --pr <number>        Required when --event=pull_request
  --branch <name>      Branch to match for event=push (default: default_branch)
  --tag <tag>          Also check tag format and whether the tag already exists
  --require-ancestor / --no-require-ancestor
  --json               JSON envelope (also available globally)

LEDGER OPTIONS
  lint:    --path <dir>  --strict  --online (not wired in v0.1; exits 5)
  add:     --from <file|-> | --statement --why --kind seen|open_since --class-key
           --evidence <spec> --observed-at <ISO8601>  --severity S1|S2|S3
           --shard <name> --owner role:<name> --id L-... --by <handle>
           --dry-run --allow-dirty
  promote: <entry-id> --reviewed-by <handle> --pr <owner/repo#n> --scope <glob>
           --mechanizable true|false
           [--waiver-days 1..90 --waiver-reason <text>]
           [--reason-code <code> --manual-question <text> --manual-where <path>]
           [--online]  (GitHub-verify the PR author/reviewer; needs RATCHET_GITHUB_TOKEN)
  retire:  <entry-id|rule-id> --reason sunset|merged|superseded|rejected|duplicate
           [--replaced-by R-...] [--reviewed-by <backup-handle>] [--note <text>]
           [--date YYYY-MM-DD] --by <handle>
  list:    --shard --state --kind --owner --class-key --sha --ref
           --since --until --sort severity|age|last-evidence --limit --short

EXIT CODES
  0  OK            1  INTERNAL       2  USAGE        3  DATA
  4  POLICY        5  EXTERNAL       6  CONFLICT

v0.1 bootstrap: init and gate verify are skeletons. gate verify performs local
checks and then exits 5 because the GitHub Actions evidence adapter is not wired
up yet. That is deliberate fail-closed behavior, not a pass.

Docs: README.md · docs/prd-v0.1.md · docs/cli.md · docs/data-model.md`;
