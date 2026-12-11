import { VERSION } from "../version";

export type HelpTopic = "init" | "doctor" | "gate verify" | "ledger" | "tick run" | "audit" | "studio" | "code" | "review sign" | "merge" | "crew";

const HEADER = `ratchet ${VERSION} — process-native guardrails for agent-written code`;

const USAGE = `USAGE
  ratchet [global options] <command> [options]`;

const COMMANDS = `COMMANDS
  init                 Create ratchet.yaml and the ledger skeleton (--github adds CI; --crew adds crew files)
  doctor               Diagnose git, token, workflows, template, ledger, required checks
  gate verify          Check whether an exact SHA is release-green
  ledger lint          Validate schema, evidence, and the 24KB budget (exit 4 on failure)
  ledger add           Create a candidate entry; evidence is mandatory
  ledger promote       Promote a candidate to a rule; needs a second reviewer
  ledger retire        Move an entry to archive/ with a reason and date
  ledger list          Filter entries by shard, state, or owner (--json)
  tick run             Scan merged work by watermark; write candidates, never promote
  audit                Recompute release, red-on-main, tick, ledger, and guard metrics
  studio build|serve   Render the ledger as one offline HTML page (or serve it locally)
  code [prompt]        Start a coding session that cannot ship what it cannot prove
  review sign          Record a second thread's review on the exact PR head
  merge <pr>           Squash-merge a PR only after every review condition holds
  crew plan|claim|verify|release|status  Split tasks, lease scopes, replay evidence
  version              Print the version
  help                 Show this help`;

const GLOBAL_OPTIONS = `GLOBAL OPTIONS
  --config <path>      Config file (default: ./ratchet.yaml; env: RATCHET_CONFIG)
  --repo <owner/name>  Override the repository in config
  --json               Print exactly one JSON document on stdout
  --quiet              Only print errors
  --no-color           Disable color (color is not used in this bootstrap)
  -h, --help           Show help
  -V, --version        Print the version`;

const INIT_OPTIONS = `INIT OPTIONS
  --dir <path>         Repository to initialize (default: .)
  --ledger-dir <path>  Ledger root (default: docs/ledger)
  --shards <a,b,c>     Initial shard names (default: core; --github: release,verification,process)
  --owner-handle <h>   Human GitHub handle for index.yaml (default: gh api user)
  --github             Also write the gate/reviewed-head/tick workflows and the PR template
  --crew               --github plus agents.yaml, CODEOWNERS, and the post-merge budget workflow
  --force              Overwrite generated workflows or the PR template when they differ
  --preset minimal|standard  Accepted for compatibility; only --github generates workflows
  --dry-run            Print the plan without writing`;

const DOCTOR_OPTIONS = `DOCTOR OPTIONS
  --offline            Local checks only; no token probe and no GitHub API calls
  --online             Force API checks (default when a token is available)
  --strict             Treat warnings as failures (exit 4)
  --json               JSON envelope with data.checks[]`;

const GATE_OPTIONS = `GATE VERIFY OPTIONS
  --sha <40 hex>       Required. Full commit SHA; short SHAs exit 2.
  --workflow <name>    Required workflow name; repeatable (default: gate.required_workflows)
  --event <event>      push (default), pull_request, or merge_group
  --pr <number>        Required when --event=pull_request
  --branch <name>      Branch to match for event=push (default: default_branch)
  --tag <tag>          Also check tag format and whether the tag already exists
  --require-ancestor / --no-require-ancestor
  --json               JSON envelope (also available globally)`;

const LEDGER_OPTIONS = `LEDGER OPTIONS
  lint:    --path <dir>  --budget  --strict  --online (not wired in v0.1; exits 5)
  add:     --from <file|-> | --statement --why --kind seen|open_since --class-key
           --evidence <spec> --observed-at <ISO8601>  --severity S1|S2|S3
           --shard <name> --owner role:<name> --id L-... --by <handle>
           --author-agent <key>  (must be registered in agents.yaml)
           --dry-run --allow-dirty
  promote: <entry-id> --pr <owner/repo#n> [--reviewed-by <handle>] --scope <glob>
           --mechanizable true|false
           [--waiver-days 1..90 --waiver-reason <text>]
           [--reason-code <code> --manual-question <text> --manual-where <path>]
           [--online]  (GitHub-verify the PR author/reviewer; needs RATCHET_GITHUB_TOKEN)
  verify:  --path <dir>  --strict  (re-check promoted evidence and attestation on GitHub)
  retire:  <entry-id|rule-id> --reason sunset|merged|superseded|rejected|duplicate
           [--replaced-by R-...] [--reviewed-by <backup-handle>] [--note <text>]
           [--date YYYY-MM-DD] --by <handle>
  list:    --shard --state --kind --owner --class-key --sha --ref
           --since --until --sort severity|age|last-evidence --limit --short`;

const TICK_OPTIONS = `TICK RUN OPTIONS
  --since <ISO8601|T-id|sha>  Backfill start; omit to resume from the watermark
  --until <ISO8601>    Window upper bound (default: now - lag)
  --source <name>      commits|prs|issues|releases|checks; repeatable
  --report-dir <path>  Human report directory (default: docs/ticks)
  --dry-run            Compute and print; write nothing
  --strict             Partial source failure or low coverage exits 4
  --max-api-calls <n>  Budget for this run (default: tick.max_api_calls)
  --allow-dirty        Allow an uncommitted ledger (deliberate rerun)
  --issues             Open/close GitHub issues for candidates (needs issues:write)
  --json               Full tick report as one JSON document`;

const AUDIT_OPTIONS = `AUDIT OPTIONS
  --period <YYYY-Qn>   Quarter (default: current quarter to today)
  --since/--until      Custom window; must be paired
  --offline            File metrics only; API metrics are unknown, not 0
  --strict             Any warn/unknown metric or expired break-glass exits 4
  --out <path.md|json> Write the report
  --releases <n>       Recent releases to check (default: 10)
  --json               JSON envelope`;

const STUDIO_OPTIONS = `STUDIO OPTIONS
  build --out <dir>    Where to write index.html and ledger.json (default: docs/studio)
  serve --port <n>     Port on 127.0.0.1 (default: 4173; 0 picks a free port)
  --lang en|zh         Page chrome language (default: en); numbers are language-free
  --json               JSON envelope (serve prints it once, then keeps serving)

Studio reads ratchet.yaml, docs/ledger/**, and docs/ticks/*.json; it never writes them.
Every number is computed by the same functions as \`ratchet audit\` and \`ratchet ledger lint\`.`;

const CODE_OPTIONS = `CODE OPTIONS
  --print              Non-interactive: final text on stdout, diagnostics on stderr, asks fail closed
  --brief              Print the deterministic <=2 KB process brief and exit
  --resume <id>        Resume a session by id
  --last               Resume the newest session
  --no-color           Disable ANSI colors
  Provider: code.provider (openai-compatible | anthropic), code.model; fake provider: RATCHET_CODE_PROVIDER=fake RATCHET_FAKE_SCRIPT=<file>
  Keys: OPENAI_API_KEY (+ optional OPENAI_BASE_URL) or ANTHROPIC_API_KEY; keys never enter the repository.`;

const REVIEW_OPTIONS = `REVIEW SIGN OPTIONS
  --pr <n>             Pull request number (required)
  --head <40 hex>      Exact head SHA the reviewer checked (required)
  --by <thread>        Reviewing thread code, e.g. MAGP-22 (required; must differ from the author)
  --ran "<commands>"   Commands the reviewer actually ran (required; newlines allowed)
  --broke "<text>"     What the reviewer changed or deleted to exercise a failure path
  --not-tried "<text>" What the reviewer did not run, and why
  --json               JSON envelope

The command checks the head is green (excluding the reviewed-head check itself), then writes
Reviewed-head, Reviewed-by, and ## Ran into the PR body. A push changes the head and voids the signature.`;

const MERGE_OPTIONS = `MERGE OPTIONS
  --dry-run            Check every condition; print mergeable without merging
  --json               JSON envelope

merge refuses unless: the PR is open against the default branch; every check is green;
Reviewed-head equals the current head; Reviewed-by exists and differs from the author thread;
and ## Ran is non-empty. It merges with gh pr merge --squash --match-head-commit <head>.`;

const CREW_OPTIONS = `CREW OPTIONS
  plan <id> --title <text> --done "<command>" [--done ...] --scope <glob> [--scope ...]
             [--issue <n>] [--out-of-scope <text>]... [--depends-on <id>]...
             [--force] [--dry-run]
  claim <id> --owner <thread> [--base <ref>] [--worktree <path>] [--ttl <minutes>]
  verify <id> [--worktree <path>] [--no-run] [--timeout <seconds>]
  release <id> --owner <thread> [--force]
  status

plan writes docs/crew/tasks/<id>.yaml. claim acquires path leases under refs/ratchet/lease/,
creates a worktree and crew/<id> branch, and writes docs/crew/runs/<id>.yaml in that worktree.
verify replays every done_when command by default and records command, exit code, time, and head.
--no-run only accepts an existing all-green run for the same head and marks it evidence-only.`;

const EXIT_CODES = `EXIT CODES
  0  OK            1  INTERNAL       2  USAGE        3  DATA
  4  POLICY        5  EXTERNAL       6  CONFLICT`;

const GATE_NOTE = `gate verify reads GitHub Actions evidence with RATCHET_GITHUB_TOKEN, GH_TOKEN, or
GITHUB_TOKEN; when none is set it falls back to "gh auth token" (RATCHET_NO_KEYRING=1
disables that fallback, for CI). Missing or ambiguous evidence exits 5: that is
deliberate fail-closed behavior, not a pass.`;

const DOCS = "Docs: README.md · docs/prd-v0.1.md · docs/cli.md · docs/data-model.md";

export const HELP = [
  HEADER,
  USAGE,
  COMMANDS,
  GLOBAL_OPTIONS,
  INIT_OPTIONS,
  DOCTOR_OPTIONS,
  GATE_OPTIONS,
  LEDGER_OPTIONS,
  TICK_OPTIONS,
  AUDIT_OPTIONS,
  STUDIO_OPTIONS,
  CODE_OPTIONS,
  REVIEW_OPTIONS,
  MERGE_OPTIONS,
  CREW_OPTIONS,
  EXIT_CODES,
  GATE_NOTE,
  DOCS,
].join("\n\n");

interface TopicHelp {
  summary: string;
  usage: string;
  options: string;
}

const TOPICS: Record<HelpTopic, TopicHelp> = {
  init: {
    summary: "Create ratchet.yaml and the ledger skeleton (--github adds CI; --crew adds crew files)",
    usage: "ratchet init [options]",
    options: INIT_OPTIONS,
  },
  doctor: {
    summary: "Diagnose git, token, workflows, template, ledger, required checks",
    usage: "ratchet doctor [options]",
    options: DOCTOR_OPTIONS,
  },
  "gate verify": {
    summary: "Check whether an exact SHA is release-green",
    usage: "ratchet gate verify [options]",
    options: GATE_OPTIONS,
  },
  ledger: {
    summary: "Validate, add, promote, retire, verify, or list ledger entries",
    usage: "ratchet ledger <lint|add|promote|retire|verify|list> [options]",
    options: LEDGER_OPTIONS,
  },
  "tick run": {
    summary: "Scan merged work by watermark; write candidates, never promote",
    usage: "ratchet tick run [options]",
    options: TICK_OPTIONS,
  },
  audit: {
    summary: "Recompute release, red-on-main, tick, ledger, and guard metrics",
    usage: "ratchet audit [options]",
    options: AUDIT_OPTIONS,
  },
  studio: {
    summary: "Render the ledger as one offline HTML page, or serve it locally",
    usage: "ratchet studio <build|serve> [options]",
    options: STUDIO_OPTIONS,
  },
  code: {
    summary: "Start a coding session that cannot ship what it cannot prove",
    usage: "ratchet code [prompt] [options]",
    options: CODE_OPTIONS,
  },
  "review sign": {
    summary: "Record a second thread's review on the exact PR head",
    usage: "ratchet review sign --pr <n> --head <sha> --by <thread> --ran \"<commands>\" [options]",
    options: REVIEW_OPTIONS,
  },
  merge: {
    summary: "Squash-merge a PR only after every review condition holds",
    usage: "ratchet merge <pr> [--dry-run]",
    options: MERGE_OPTIONS,
  },
  crew: {
    summary: "Split tasks, lease scopes, replay evidence, and verify a worker's head",
    usage: "ratchet crew <plan|claim|verify|release|status> [options]",
    options: CREW_OPTIONS,
  },
};

export function helpFor(topic: HelpTopic | null): string {
  if (topic === null) return HELP;
  const entry = TOPICS[topic];
  return [`ratchet ${topic} — ${entry.summary}`, `USAGE\n  ${entry.usage}`, GLOBAL_OPTIONS, entry.options, EXIT_CODES].join("\n\n");
}
