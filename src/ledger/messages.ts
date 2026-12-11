export type Level = "error" | "warning";

export interface LedgerFailure {
  code: string;
  message: string;
  why: string;
  where: string;
  what: string;
  how: string;
}

export interface Violation extends LedgerFailure {
  severity: Level;
  entry_id: string | null;
  path: string;
  line: number | null;
}

interface Remedy {
  why: string;
  what: string;
  how: string;
}

interface ViolationInput {
  path: string;
  line?: number | null;
  entryId?: string | null;
  where?: string;
  why?: string;
  what?: string;
  how?: string;
  severity?: Level;
}

const REMEDIES: Record<string, Remedy> = {
  "schema.invalid": {
    why: "1 unknown or mistyped field parses into the wrong type and silently disables the check it was meant to add; the ledger then looks healthy while enforcing nothing.",
    what: "Rewrite the field with the documented type and spelling from docs/data-model.md §4; do not add fields the schema does not define.",
    how: "ratchet ledger lint",
  },
  "schema.version_unsupported": {
    why: "An older binary reading a newer schema drops fields it does not know; 1 silent downgrade breaks the audit trail for every entry in the file.",
    what: "Upgrade the ratchet binary to a version that supports this schema_version; do not hand-edit schema_version.",
    how: "ratchet version",
  },
  "index.repo_mismatch": {
    why: "Evidence links are bound to one repository; a mismatch makes every owner/repo#123 reference ambiguous between 2 projects.",
    what: "Make index.yaml repo equal ratchet.yaml repo, or re-run init in the intended repository.",
    how: "ratchet ledger lint",
  },
  "forbidden.field": {
    why: "assignee, due_date, priority, and comments turn the ledger into a work queue; 1 such field invites status updates that no longer match the evidence.",
    what: "Delete the field; the ledger records what happened, not who is doing what next.",
    how: "ratchet ledger lint",
  },
  "id.invalid": {
    why: "The ID is the join key across entries, rules, guards, and archives; 1 malformed ID breaks every reference to it and cannot be repaired silently.",
    what: "Use L-<shard first segment>-<4 digits>, for example L-runtime-0042.",
    how: "ratchet ledger lint",
  },
  "id.duplicate": {
    why: "Two entries with the same ID make every evidence lookup ambiguous; the 2nd entry is invisible to tools that index by ID.",
    what: "Give one entry the next unused number; IDs are never reused, including after retirement.",
    how: "ratchet ledger list --json",
  },
  "id.reused": {
    why: "Reusing an archived ID merges a new incident with an old tombstone; 2 different histories then share 1 identifier.",
    what: "Pick the next unused number for the shard; archives keep retired IDs forever.",
    how: "ratchet ledger list --state retired",
  },
  "class.duplicate": {
    why: "One class_key must have exactly 1 active entry; a 2nd entry splits the evidence and can make 3 dates look like 2.",
    what: "Append the new evidence and its date to the existing entry in the shard YAML, then rerun lint; do not create a second entry.",
    how: "ratchet ledger list --class-key <slug>",
  },
  "evidence.empty": {
    why: "An entry with 0 incident links is an opinion: promotion, sunset, and review all depend on a commit, PR, issue, release, or check that can be opened by the next reader.",
    what: "Add at least 1 evidence item: --evidence commit:<owner/repo>@<40-hex>, --evidence pr:<owner/repo>#<n>, or --from <file> with a non-empty evidence[] (file evidence needs path + line; command evidence needs command + exit_code and must be paired with pinned evidence).",
    how: "ratchet ledger lint",
  },
  "evidence.sha_short": {
    why: "A short or uppercase SHA is not a stable identity; after 1 rebase or force-push it can name a different tree, so the cited incident becomes unverifiable.",
    what: "Paste the full 40-character lowercase commit SHA; run `git rev-parse <ref>` to get it.",
    how: "ratchet ledger lint",
  },
  "evidence.ref_missing": {
    why: "Evidence without its type-specific ref cannot be opened or deduplicated; 1 broken ref makes the whole entry unauditable.",
    what: "Use commit:owner/repo@<40-hex>, pr:owner/repo#<n>, issue:owner/repo#<n>, release:owner/repo@<tag>, check:owner/repo@<run id>, or --from YAML with file {path,line} / command {command,exit_code}.",
    how: "ratchet ledger lint",
  },
  "evidence.unpinned": {
    why: "A command is only the agent's word that it ran; 1 self-reported command can carry a rule that no commit, file, check, or PR backs, and reviewers cannot reproduce it.",
    what: "Add commit, file, check_run, or pr evidence that pins the same claim; command evidence only supplements a pinned event.",
    how: "ratchet ledger lint",
  },
  "source.invalid": {
    why: "A session source that does not name a real session cannot be traced back; 1 invented session id makes the note's origin unauditable.",
    what: "Use source: session:<session-id> with 1-64 lowercase letters, digits, or hyphens; omit source for human-written entries.",
    how: "ratchet ledger lint",
  },
  "evidence.date_without_evidence": {
    why: "A Seen date without matching evidence inflates the count; 3 distinct dates is the promotion threshold, so 1 invented date can promote an unproven rule.",
    what: "Add evidence with observed_at on that UTC date, or remove the date from dates[].",
    how: "ratchet ledger lint",
  },
  "evidence.too_many": {
    why: "Every evidence item is loaded into each session; the 24KB session budget is shared by the whole shard, and the oldest items are the least read.",
    what: "Remove the oldest evidence item in the shard YAML, or merge duplicate entries for the same class_key; the newest 5 are the ones reviewed.",
    how: "ratchet ledger lint",
  },
  "evidence.future": {
    why: "An observed_at after today is impossible evidence; 1 future date makes the sunset calculation and the Seen count lie.",
    what: "Use the UTC event time, not the time you wrote the entry.",
    how: "git log -1 --format=%cI",
  },
  "evidence.duplicate": {
    why: "The same commit, PR, issue, release, or check counted twice fakes recurrence; 2 references to 1 incident are still 1 event.",
    what: "Remove the duplicate evidence item; add a genuinely different event instead.",
    how: "ratchet ledger lint",
  },
  "evidence.url_invalid": {
    why: "A link that does not parse is worse than no link: it looks verified to a reviewer but opens nothing, so 1 dead URL hides 1 unaudited claim.",
    what: "Use the canonical https://github.com/<owner>/<repo>/... URL for the same evidence type and ref.",
    how: "ratchet ledger lint",
  },
  "evidence.url_mismatch": {
    why: "A URL that points at a different object than the typed ref means 2 sources disagree; a reviewer will open the wrong incident and approve the wrong rule.",
    what: "Make url, repo, and the type-specific ref name the same GitHub object.",
    how: "ratchet ledger lint",
  },
  "evidence.last_mismatch": {
    why: "last_evidence_at drives the 180-day sunset; 1 stale value either retires a live rule early or keeps a dead rule for another 180 days.",
    what: "Set last_evidence_at to the maximum evidence[].observed_at, in UTC ISO 8601.",
    how: "ratchet ledger lint",
  },
  "kind.seen_without_dates": {
    why: "Seen without dates is not a count; promotion needs 3 distinct dates, so 1 empty dates[] can never be promoted and hides the missing evidence.",
    what: "Add a date for every independent event, or change kind to open_since if the defect never got fixed.",
    how: "ratchet ledger lint",
  },
  "kind.seen_with_open_fields": {
    why: "Seen counts recurrence and open_since measures persistence; mixing them lets 90 days look like 90 incidents and fakes the 3-date promotion threshold.",
    what: "Delete since and last_verified from a seen entry; set both to null.",
    how: "ratchet ledger lint",
  },
  "kind.dates_on_open_since": {
    why: "An open defect is not a recurrence; dates[] on open_since turns 90 days of persistence into a promotion argument it did not earn.",
    what: "Set dates: [], keep since and last_verified, and update last_verified when the defect is still present.",
    how: "ratchet ledger lint",
  },
  "kind.open_since_without_since": {
    why: "Without since there is no age and no sunset; the entry can sit forever with 1 evidence item and no one knows when it started.",
    what: "Write the first observed UTC date in since.",
    how: "ratchet ledger lint",
  },
  "kind.open_since_without_verification": {
    why: "Without last_verified nobody knows whether the defect still exists; 1 stale entry keeps loading into every session while proving nothing.",
    what: "Set last_verified to the UTC date the defect was last seen; update it when the defect is still present.",
    how: "ratchet ledger lint",
  },
  "kind.verified_before_since": {
    why: "A verification before the start date is time travel: 1 bad date makes both the age and the sunset derivation wrong.",
    what: "Set last_verified to a UTC date on or after since.",
    how: "ratchet ledger lint",
  },
  "kind.verified_future": {
    why: "A last_verified after today claims a check that has not happened; 1 future date keeps an entry alive past its sunset without evidence.",
    what: "Use today or an earlier UTC date, the day the check actually ran.",
    how: "git log -1 --format=%cs",
  },
  "kind.dates_unsorted": {
    why: "Duplicate or unsorted dates make counts ambiguous and diffs noisy; 1 repeated date inflates Seen without adding an event.",
    what: "Sort dates ascending and remove duplicates; one date per independent event.",
    how: "ratchet ledger lint",
  },
  "why.no_cost_marker": {
    why: "A why with no number, link, or cost word cannot be argued about; 1 vague rule outlives the incident it came from and reviewers approve it on taste.",
    what: "Write the concrete cost: a number with a unit, an owner/repo#n link, a commit SHA, or a named object such as users, release, data, rollback, crash.",
    how: "ratchet ledger lint",
  },
  "statement.too_long": {
    why: "A statement over 200 characters is 2 rules in 1 line; it cannot be checked mechanically and hides which action is mandatory.",
    what: "Split it into separate entries, or delete qualifiers until one imperative action remains.",
    how: "ratchet ledger lint",
  },
  "shard.unknown": {
    why: "An entry outside the index is invisible to routing, owner lookup, and the session budget; 1 orphan shard escapes every check.",
    what: "Add the shard to index.yaml with name, path, and owner, or move the entries into an indexed shard.",
    how: "ratchet ledger lint",
  },
  "shard.mismatch": {
    why: "An entry filed under the wrong shard is loaded by the wrong owner and counted in the wrong budget; 1 mismatch means nobody reviews it.",
    what: "Move the entry to the shard named by entry.shard, or fix entry.shard to the file's shard.",
    how: "ratchet ledger lint",
  },
  "shard.over_budget": {
    why: "The shard budget is a hard context limit: 150 lines, 40 entries, 8KB. Every line over it is paid by every session that loads this subsystem, and the oldest evidence is the least read.",
    what: "Merge entries with the same class_key, retire entries with no evidence in 180 days, or split by subsystem; do not raise the budget.",
    how: "ratchet ledger lint",
  },
  "shard.retired_entry": {
    why: "A retired entry in an active shard is still loaded and still looks current; 1 tombstone in the wrong place costs context and misleads readers.",
    what: "Move the entry to archive/<id>.yaml with `ratchet ledger retire`; never delete it.",
    how: "ratchet ledger list --state retired",
  },
  "session.over_budget": {
    why: "The worst-case session budget is 24KB / 450 lines; over it, an agent must either truncate the ledger or drop a shard, and both make the rules unreachable exactly when they matter.",
    what: "Retire or merge the largest shard until AGENTS.md + index + largest shard + its rules is under budget; do not raise session_max_bytes.",
    how: "ratchet ledger lint",
  },
  "owner.unknown": {
    why: "An owner that is not in index.yaml has no handle and no backup; 1 unknown role means the review request goes nowhere.",
    what: "Add the role and handle to index.yaml owners[], or use an existing role ID.",
    how: "ratchet ledger lint",
  },
  "owner.not_role": {
    why: "Owners are roles, not people; naming a person makes handover and backup impossible and 1 departure orphans the shard.",
    what: "Use a role:<name> ID that exists in index.yaml owners[].",
    how: "ratchet ledger lint",
  },
  "promotion.pr_required": {
    why: "A promotion with no review PR cannot be traced to a real review; 1 free-text handle is indistinguishable from self-approval.",
    what: "Pass --pr owner/repo#n for the PR that contains the independent review; the promotion summary and rule store the same link.",
    how: "gh pr view <n> --json number",
  },
  "promotion.pr_repo": {
    why: "The review must happen in the repository that owns the rule; 1 link to another repo cannot be checked against this ledger's permissions.",
    what: "Pass --pr with the ledger repository's owner/name and the PR number.",
    how: "git remote get-url origin",
  },
  "promotion.online_auth": {
    why: "Online verification needs a token with checks/repo read access; without it the API cannot prove who authored or approved the PR, so the check must fail closed.",
    what: "Set RATCHET_GITHUB_TOKEN (or GH_TOKEN/GITHUB_TOKEN) with repo read, or rerun without --online to record review_basis: self; an offline human reviewer cannot be proven.",
    how: "gh auth status",
  },
  "promotion.online_error": {
    why: "GitHub could not answer the identity question (network, rate limit, malformed response); 1 guessed answer would let an unverified reviewer through.",
    what: "Retry after the network or rate limit recovers; do not bypass with a fake handle. If this is a token scope problem, fix the token.",
    how: "gh api rate_limit",
  },
  "promotion.pr_missing": {
    why: "The named review PR does not exist; 1 dead link makes the promotion look reviewed while there is nothing to open.",
    what: "Pass the number of an existing PR in this repository, or create the review PR first.",
    how: "gh pr list --json number,title",
  },
  "promotion.reviewer_unprivileged": {
    why: "A reviewer with only read permission and no approval cannot authorize a rule; 1 such promotion lets a passer-by change enforcement for everyone.",
    what: "Ask a collaborator with write/admin/maintain permission to approve the PR, or name that person as --reviewed-by.",
    how: "gh api repos/<owner>/<repo>/collaborators/<handle>/permission",
  },
  "retire.review_required": {
    why: "Rejecting or deduplicating a rule needs an independent reviewer; 1 one-person retirement can delete an inconvenient guard with a 20-character note.",
    what: "Pass --reviewed-by <handle> that is registered as a backup in docs/ledger/index.yaml.",
    how: "ratchet ledger lint",
  },
  "retire.review_self": {
    why: "Self-retirement is the same as self-promotion: 1 author can remove the check that constrains them, and the tombstone looks reviewed.",
    what: "Name a human handle that differs from --by and the owning role's handle.",
    how: "ratchet ledger list --state retired",
  },
  "retire.reviewer_unverified": {
    why: "An unregistered handle cannot be checked against the ledger's owners; 1 free-text name makes the retirement review unauditable.",
    what: "Add `backup: <handle>` under the owning role in docs/ledger/index.yaml, then rerun.",
    how: "ratchet ledger lint",
  },
  "promotion.already_promoted": {
    why: "Promoting twice creates a second rule for one incident or overwrites the first promotion; 1 duplicate rule doubles the guard surface and splits the evidence.",
    what: "Read the existing promoted block and rule; to change the rule, retire it first and promote a new entry.",
    how: "ratchet ledger list --state promoted",
  },
  "promotion.incomplete": {
    why: "A promoted entry without rule_id, at, by, and review_basis has no mechanical link to the rule and no review record; 1 missing field makes the promotion unauditable.",
    what: "Re-run promotion through `ratchet ledger promote`; do not hand-edit the state.",
    how: "ratchet ledger lint",
  },
  "promotion.review_basis_legacy": {
    why: "A ledger written before review_basis existed cannot prove who reviewed the promotion; guessing a second party would repeat the bug this field fixes.",
    what: "Treating it as self is safe. Write review_basis: self on the record, or re-promote with a proven second-party or agent review.",
    how: "ratchet ledger lint",
  },
  "promotion.self_recorded": {
    why: "A self-recorded rule is still a rule one person wrote and approved; calling it reviewed would make the ledger claim a second party that does not exist.",
    what: "Keep the rule if it is useful, but record it as self. Add a second-party review later only when a different GitHub login approves the promotion PR.",
    how: "ratchet ledger lint",
  },
  "promotion.review_basis_invalid": {
    why: "review_basis is the field that says who actually checked the promotion; an unknown value makes the record unauditable.",
    what: "Set review_basis to exactly second-party, agent, or self.",
    how: "ratchet ledger lint",
  },
  "promotion.reviewer_invalid": {
    why: "A reviewer that is not a GitHub handle cannot be checked against the PR author, so the independence claim cannot be verified.",
    what: "Pass a GitHub login such as bob, or a bot account written as name[bot].",
    how: "ratchet ledger lint",
  },
  "promotion.online_reviewer_required": {
    why: "Online verification answers one question: is this reviewer different from the PR author? Without a reviewer there is nothing to verify.",
    what: "Pass --reviewed-by with --online, or omit --online to record a self promotion.",
    how: "ratchet ledger lint",
  },
  "promotion.second_party_unproven": {
    why: "Offline promotion, or a repository with review.mode: self-signed, cannot prove a second person; 1 unverifiable handle is exactly the self-review the field exists to prevent.",
    what: "Omit --reviewed-by to record review_basis self. In review.mode: approval, rerun with --online so GitHub proves the reviewer is not the PR author; in self-signed mode, set review.mode: approval first if you want a second party.",
    how: "ratchet ledger lint",
  },
  "verify.token_missing": {
    why: "Without a token verify cannot read evidence or attestation commits; assuming they exist would turn the one online check into a silent pass.",
    what: "Set RATCHET_GITHUB_TOKEN (or GH_TOKEN/GITHUB_TOKEN) with public repository read access, then rerun.",
    how: "RATCHET_GITHUB_TOKEN=... ratchet ledger verify --strict",
  },
  "verify.api_error": {
    why: "An unreadable GitHub response cannot prove evidence exists; treating 401/403/5xx as success would hide deleted runs and rewritten commits.",
    what: "Check the token scope and rate limit, then rerun; verify fails closed on network and permission errors.",
    how: "ratchet ledger verify --strict",
  },
  "verify.evidence_missing": {
    why: "A promoted rule rests on evidence a reviewer can open; a deleted run, PR, or tag leaves the rule supported only by memory.",
    what: "Restore the referenced object, or add new evidence and a superseding entry rather than editing history.",
    how: "ratchet ledger verify --strict",
  },
  "verify.evidence_incomplete": {
    why: "Evidence without its type-specific ref names no object; verify cannot prove a run, PR, tag, or commit exists.",
    what: "Fill sha/number/tag/run_id for that evidence item, or remove it.",
    how: "ratchet ledger verify --strict",
  },
  "verify.attestation_missing": {
    why: "Without a commit pointer the entry cannot be tied to the bytes and author that wrote it; a deleted commit proves nothing either.",
    what: "Set attested_at_commit to the full 40-character commit SHA that contains the ledger write.",
    how: "ratchet ledger verify --strict",
  },
  "verify.attestation_invalid": {
    why: "A short or malformed pointer makes verify read the wrong object or nothing at all.",
    what: "Write the full 40-character lowercase commit SHA.",
    how: "ratchet ledger verify --strict",
  },
  "verify.attestation_not_ancestor": {
    why: "A commit outside the default branch is not part of the reviewed history; the write can disappear with a force-push.",
    what: "Point attested_at_commit at a commit that is on the default branch.",
    how: "ratchet ledger verify --strict",
  },
  "verify.author_mismatch": {
    why: "If the commit author differs from the entry author, the pointer does not prove who wrote the entry.",
    what: "Use the commit that actually contains the write, or correct author_agent/created_by.",
    how: "ratchet ledger verify --strict",
  },
  "verify.author_unknown": {
    why: "A commit with no author login or name cannot be matched to the entry author.",
    what: "Ensure the attestation commit carries an author login or name.",
    how: "ratchet ledger verify --strict",
  },
  "agent.invalid": {
    why: "A malformed agent key, owner, scope, or timestamp makes the registry unreadable at exactly the moment someone needs to know who wrote an entry.",
    what: "Use a lowercase key of 2-64 characters, kind: agent, a GitHub handle owner, at least 1 scope glob, and an ISO-8601 added_at.",
    how: "ratchet ledger lint",
  },
  "agent.unregistered": {
    why: "An entry whose author_agent is not in agents.yaml names an identity nobody can look up; the write looks attributed but proves nothing.",
    what: "Add the agent key, owner, scopes, and added_at to docs/ledger/agents.yaml in the same PR, or correct author_agent on the entry.",
    how: "ratchet ledger lint",
  },
  "agent.duplicate": {
    why: "Two registry rows for one key disagree about owner and scope; 1 key then resolves to 2 different automation identities.",
    what: "Keep exactly 1 row per key; merge the scopes into that row and delete the duplicate.",
    how: "ratchet ledger lint",
  },
  "agent.handle_duplicate": {
    why: "One GitHub login under two agents, or twice under one, makes an agent review ambiguous; the same approval would count for 2 identities.",
    what: "Give each login exactly 1 registry row: delete the repeat, or split the shared login per agent.",
    how: "ratchet ledger lint",
  },
  "agent.self_review": {
    why: "An agent that signed verified_by for its own entry checked its own work; that is review_basis: self, and calling it agent review makes the independence claim false.",
    what: "Record review_basis: self, or name a different agent or human in verified_by who re-read the evidence.",
    how: "ratchet ledger lint",
  },
  "agent.dual_role": {
    why: "An agent listed as both author_agent and reviewed_by claims to be the second human; no automation can be the independent reviewer of its own write.",
    what: "Remove reviewed_by or name a different GitHub login; a second-party review still needs a different human handle proven online.",
    how: "ratchet ledger lint",
  },
  "config.agent_handles_deprecated": {
    why: "ledger.promotion.agent_handles is a second copy of agent identity. promote now reads only docs/ledger/agents.yaml, so a login left here silently stops counting as an agent and an agent review can be recorded as second-party.",
    what: "Move each login into github_handles on its docs/ledger/agents.yaml row (add the row if the agent is missing), then delete ledger.promotion.agent_handles. v0.3 removes the key.",
    how: "ratchet ledger lint",
  },
  "attestation.invalid": {
    why: "A short or malformed attested_at_commit cannot pin the exact bytes and author; 1 typo makes ledger verify check the wrong object or nothing at all.",
    what: "Write the full 40-character lowercase commit SHA that contains the ledger write.",
    how: "ratchet ledger verify --strict",
  },
  "promotion.self_review": {
    why: "Self-review defeats the only independence check in the promotion gate; 1 self-approved rule is indistinguishable from an opinion.",
    what: "Name a second human handle that differs from by, created_by, and the PR author, and pass --online so GitHub proves it; otherwise record review_basis: self.",
    how: "ratchet ledger lint",
  },
  "promotion.not_eligible": {
    why: "Promotion needs 3 independent dates or 1 S1 event; promoting on 1 or 2 events turns 1 incident into a permanent rule and the ledger stops meaning recurrence.",
    what: "Append evidence from a genuinely independent event (new observed_at and date) in the shard YAML, or change the entry to open_since and wait for an S1 exit.",
    how: "ratchet ledger list --class-key <slug>",
  },
  "promotion.no_scope": {
    why: "A rule without a path scope applies everywhere and cannot be reviewed against the code it protects; 1 empty scope turns a guard into a slogan.",
    what: "Pass --scope with at least one repository-relative glob, for example --scope 'src/ledger/**'.",
    how: "ratchet ledger promote <id> --reviewed-by <handle> --scope 'src/**'",
  },
  "promotion.rules_over_budget": {
    why: "rules.yaml is loaded on every session; over 200 lines the rule list displaces the code it is supposed to check.",
    what: "Retire rules with no hits in 180 days, or merge rules with identical scope; do not raise rules_max_lines.",
    how: "ratchet ledger lint",
  },
  "promoted.no_pr": {
    why: "A promotion older than 7 days with no PR link cannot be audited against a review; 1 unlinked rule bypasses the second-person evidence.",
    what: "Add the promotion PR as owner/repo#n in promoted.pr, or record why none exists.",
    how: "ratchet ledger lint",
  },
  "rule.no_guard": {
    why: "A mechanizable rule with no guard and no waiver is enforced by memory only; after 1 reorganisation the check disappears and nobody notices.",
    what: "Register an active guard in guards.yaml, or record guard_waiver with reason, expires_at, and approved_by; the waiver must expire within 90 days.",
    how: "ratchet ledger lint",
  },
  "rule.waiver_expired": {
    why: "An expired waiver means the rule has been unmechanized past its own deadline; 1 expired waiver is a known hole with no owner.",
    what: "Mechanize the rule now (register the guard), or retire it with a reason and date.",
    how: "ratchet ledger lint",
  },
  "rule.orphan_guard": {
    why: "A guard pointing at a retired or missing rule runs tests nobody can justify; 1 orphan guard fails builds for a rule that no longer exists.",
    what: "Repoint guard.rule_ids at an active rule, or retire the guard with version and updated_at.",
    how: "ratchet ledger lint",
  },
  "rule.multi_entry_unsupported": {
    why: "v0.1 supports exactly 1 entry per rule; merging 2 entries silently drops the second entry's evidence and inflates the rule's support.",
    what: "Split into one rule per entry, or wait for v0.2 rule merging.",
    how: "ratchet ledger lint",
  },
  "rule.no_manual_check": {
    why: "A non-mechanizable rule with no manual check is unenforceable; 1 missing question means every reviewer answers a different one.",
    what: "Add manual_check with reason_code, question, and where (file:line or entry point).",
    how: "ratchet ledger lint",
  },
  "rule.sunset_stale": {
    why: "sunset_at is derived from the source entry; a stale copy either retires an active rule early or keeps dead weight for another 180 days.",
    what: "Recompute sunset_at from the entry (last_evidence_at + sunset_days) and write the derived date.",
    how: "ratchet ledger lint",
  },
  "rule.unknown_entry": {
    why: "A rule whose entry_id does not point at a promoted entry has no incident and no evidence; 1 dangling rule is an opinion with a test.",
    what: "Promote the entry through `ratchet ledger promote`, or fix rule.entry_ids to the promoted entry ID.",
    how: "ratchet ledger lint",
  },
  "rule.duplicate_scope": {
    why: "Two active rules with identical scope overlap on every changed file; 1 change then trips 2 checks and reviewers start ignoring both.",
    what: "Merge the rules or narrow one scope; identical scope needs a single owner.",
    how: "ratchet ledger lint",
  },
  "guard.path_missing": {
    why: "A guard whose path does not exist cannot run; 1 deleted test file turns the rule back into a suggestion without changing its status.",
    what: "Restore the guard file, point path at the moved file, or retire the guard and its rule.",
    how: "ratchet ledger lint",
  },
  "guard.command_missing": {
    why: "A guard must be a single reproducible command; chained commands or an empty value cannot be rerun by the next person after 1 failed CI run.",
    what: "Write one command that works from the repository root, for example `bun test test/ledger.test.ts`.",
    how: "ratchet ledger lint",
  },
  "guard.contract_incomplete": {
    why: "A guard failure that does not say why it is expensive, where to fix, what to write, and how to verify becomes 1 more red X that people retry blindly.",
    what: "Set all five failure_contract fields to true and make the failure output follow docs/cli.md §1.4.",
    how: "ratchet ledger lint",
  },
  "guard.red_proof_missing": {
    why: "An active guard without a red proof may have never failed on the old code; 1 untested guard passes on both sides and proves nothing.",
    what: "Run the guard on the parent commit, record base_sha, at, and log_url in red_proof.",
    how: "ratchet ledger lint",
  },
  "guard.duplicate": {
    why: "The same path and command registered twice doubles CI time and makes 1 failure look like 2 independent findings.",
    what: "Merge the guards and list both rule_ids under one guard.",
    how: "ratchet ledger lint",
  },
  "guard.quarantine_stale": {
    why: "A guard quarantined for more than 30 days is a disabled check; 1 stale quarantine silently removes the rule from enforcement.",
    what: "Fix the flake and rerun the red proof, or retire the guard and its rule.",
    how: "ratchet ledger lint",
  },
  "sunset.due": {
    why: "The entry reaches its 180-day sunset within 30 days; without a decision it either blocks the shard budget or gets extended by default.",
    what: "Decide in the next quarterly review: add new evidence, merge it, or `ratchet ledger retire --reason sunset`.",
    how: "ratchet ledger list --sort age",
  },
  "sunset.overdue": {
    why: "The entry is past sunset plus 30 days; 1 undecided entry keeps loading into every session while no one is accountable for it.",
    what: "Retire it with a reason and date, or add evidence that resets the sunset clock.",
    how: "ratchet ledger retire <id> --reason sunset --by <handle>",
  },
  "retire.incomplete": {
    why: "A tombstone without reason, date, or author cannot be audited; 1 unexplained retirement lets an inconvenient rule disappear without a trace.",
    what: "Record reason (sunset|merged|superseded|rejected|duplicate), at (UTC date), and by (human handle) through `ratchet ledger retire`.",
    how: "ratchet ledger list --state retired",
  },
  "retire.not_due": {
    why: "Retiring before sunset hides a live rule; 1 early sunset drops the guard while the incidents that created it are still possible.",
    what: "Use reason merged, superseded, rejected, or duplicate with evidence, or wait until sunset_at.",
    how: "ratchet ledger list --state promoted",
  },
  "retire.replaced_by": {
    why: "Merged or superseded without a replacement loses the rule's coverage; 1 dangling tombstone means the new rule may not exist.",
    what: "Pass --replaced-by R-<...> naming an existing rule.",
    how: "ratchet ledger list --state retired",
  },
  "retire.note": {
    why: "Rejected and duplicate retirements need a reason a second person can check; 1 empty note cannot be distinguished from deleting an inconvenient rule.",
    what: "Pass --note with at least 20 characters naming the evidence or duplicate rule.",
    how: "ratchet ledger lint",
  },
  "retire.already_retired": {
    why: "Retiring twice overwrites the first tombstone; 2 different reasons for the same rule make the archive unreliable.",
    what: "Read the existing archive/<id>.yaml; if the reason changed, use supersedes on a new entry instead.",
    how: "ratchet ledger list --state retired",
  },
  "watermark.invalid": {
    why: "Watermarks define the tick window; 1 bad field makes the next run skip events or replay 30 days, and both look successful.",
    what: "Rebuild the file with `ratchet tick run`; do not hand-write watermark entries.",
    how: "ratchet ledger lint",
  },
  "watermark.untrusted": {
    why: "An untrusted watermark means events before it may be unclassified; 1 skipped source quietly under-counts recurrence.",
    what: "Run a full rescan for that source on the next tick and clear untrusted only after it completes.",
    how: "ratchet tick run --since <date>",
  },
  "watermark.regression": {
    why: "A regressed watermark replays or skips events; 1 backward move can double-count Seen or drop the events that would have justified promotion.",
    what: "Investigate the clock or force-push; rescan explicitly with --since instead of lowering the stored watermark.",
    how: "ratchet tick run --since <date>",
  },
  "audit.missing_event": {
    why: "A promoted or retired entry without an audit event has no actor and no reason on record; 1 missing event makes the state change indistinguishable from a hand edit.",
    what: "Redo the transition through `ratchet ledger promote` or `ratchet ledger retire`; do not hand-edit state.",
    how: "ratchet ledger lint",
  },
  "cross_ref.invalid": {
    why: "A cross_ref pointing at a missing or retired entry sends the reader to nothing; 1 broken reference hides the related incident.",
    what: "Point cross_refs at existing active entry IDs in other shards, or remove the ref.",
    how: "ratchet ledger list --json",
  },
  "supersede.invalid": {
    why: "supersedes may only name retired entries; 1 active ID there claims a merge that did not happen and hides live evidence.",
    what: "Name only archived retired IDs, or remove the supersedes entry.",
    how: "ratchet ledger list --state retired",
  },
  "breakglass.expired": {
    why: "An expired break-glass is an open exception with no owner; 1 expired record means the bypass outlived the reason it was granted for.",
    what: "Close it with a note, or open a new record with a fresh second approval and expiry.",
    how: "ratchet ledger lint",
  },
  "breakglass.self_approval": {
    why: "A self-approved exception has no second person; 1 self-approval makes break-glass a permission switch instead of an audit record.",
    what: "Name an approved_by handle that differs from requested_by.",
    how: "ratchet ledger lint",
  },
  "breakglass.expiry_too_long": {
    why: "An exception longer than 30 days covers more than one release cycle; 1 long-lived bypass is indistinguishable from a removed gate.",
    what: "Shorten expires_at to at most created_at + 30 days.",
    how: "ratchet ledger lint",
  },
  "dirty.tree": {
    why: "Writing into an uncommitted ledger can overwrite a teammate's edit; 1 lost hunk is evidence that cannot be reconstructed.",
    what: "Commit or stash the ledger changes, then rerun; use --allow-dirty only for local experiments.",
    how: "git status --short -- docs/ledger",
  },
  "dirty.version_mismatch": {
    why: "The file changed since it was read; writing the old version drops the other change. 1 overwrite loses evidence permanently.",
    what: "Re-read the ledger, rebase your change, and rerun the command.",
    how: "ratchet ledger lint",
  },
  "ledger.missing": {
    why: "Without index.yaml there is no shard registry, no owners, and no budget; 1 missing file means every check silently passes.",
    what: "Run `ratchet init` in the repository root, or pass --path to the correct ledger directory.",
    how: "ratchet init --dry-run",
  },
  "ledger.config": {
    why: "The ledger budgets, sunset window, and promotion thresholds come from ratchet.yaml; guessing them would make 1 repo's 24KB cap differ from another's.",
    what: "Create ratchet.yaml with `ratchet init`, or pass --config <path>.",
    how: "ratchet init --dry-run",
  },
  "ledger.online_unavailable": {
    why: "Online evidence verification needs a GitHub token and network; pretending to check while offline would mark links as verified when 0 requests were made.",
    what: "Run without --online for structural checks; use gate verify for exact-SHA CI evidence.",
    how: "ratchet ledger lint",
  },
};

function substitute(text: string, input: ViolationInput): string {
  return text
    .replaceAll("{path}", input.path)
    .replaceAll("{line}", String(input.line ?? 1))
    .replaceAll("{entry}", input.entryId ?? "the entry");
}

export function violation(code: string, message: string, input: ViolationInput): Violation {
  const remedy = REMEDIES[code];
  if (remedy === undefined) {
    throw new Error(`no remedy for lint code ${code}`);
  }
  const rawWhere = input.where ?? substitute(`${input.path}:${input.line ?? 1}`, input);
  const where = /[/.]|^(?:ratchet|bun|git|gh|make) /.test(rawWhere) ? rawWhere : `${rawWhere} (docs/cli.md)`;
  return {
    code,
    severity: input.severity ?? "error",
    entry_id: input.entryId ?? null,
    path: input.path,
    line: input.line ?? null,
    message,
    why: input.why ?? substitute(remedy.why, input),
    where,
    what: input.what ?? substitute(remedy.what, input),
    how: input.how ?? substitute(remedy.how, input),
  };
}

export function ledgerFailure(
  code: string,
  message: string,
  input: Omit<ViolationInput, "severity">,
): LedgerFailure {
  const value = violation(code, message, { ...input, severity: "error" });
  return {
    code: value.code,
    message: value.message,
    why: value.why,
    where: value.where,
    what: value.what,
    how: value.how,
  };
}

export function renderFailure(value: LedgerFailure): string {
  return [
    `[ratchet:${value.code}] ${value.message}`,
    "",
    `Why it is expensive: ${value.why}`,
    `Where to fix: ${value.where}`,
    `What to write: ${value.what}`,
    `How to verify: ${value.how}`,
  ].join("\n");
}

const ALLOWED_VERIFY = ["ratchet", "bun", "npm", "pnpm", "go", "cargo", "gh", "git", "make", "pytest"];
const BANNED_TEXT = ["TODO", "FIXME", "fix this", "something went wrong", "请检查配置"];

export function checkFailureContract(text: string): string[] {
  const problems: string[] = [];
  const lines = text.split("\n");
  const first = lines[0] ?? "";
  if (!/^\[(?:ratchet|rule):[A-Za-z0-9_.-]+\] .+/.test(first)) {
    problems.push("first line must start with [ratchet:<code>] or [rule:<id>]");
  }
  if (first.length > 120) problems.push(`first line is ${first.length} chars (max 120)`);

  const labels = ["Why it is expensive: ", "Where to fix: ", "What to write: ", "How to verify: "];
  const positions = labels.map((label) => {
    const index = text.indexOf(label);
    return index;
  });
  for (let index = 0; index < labels.length; index += 1) {
    if (positions[index] === -1) problems.push(`missing label ${labels[index]?.trim()}`);
    if (index > 0 && positions[index - 1] !== -1 && positions[index] !== -1 && positions[index]! < positions[index - 1]!) {
      problems.push(`label ${labels[index]?.trim()} is out of order`);
    }
  }
  for (const label of labels) {
    if (text.split(label).length !== 2) problems.push(`label ${label.trim()} must appear exactly once`);
  }

  const why = text.split("Why it is expensive: ")[1]?.split("\nWhere to fix: ")[0] ?? "";
  const where = text.split("Where to fix: ")[1]?.split("\nWhat to write: ")[0] ?? "";
  const how = text.split("How to verify: ")[1]?.split("\n")[0] ?? "";
  if (why.trim().length === 0) problems.push("Why is empty");
  if (!/(\d|#|https?:\/\/|[A-Za-z]+-[0-9]|用户|发布|数据|回滚|崩溃|资损)/.test(why)) {
    problems.push("Why has no number, link, ID, or cost word");
  }
  if (!(where.includes("/") || where.includes(".") || /^(?:ratchet|bun|git|gh|make) /.test(where))) {
    problems.push("Where has no path or command");
  }
  if (!ALLOWED_VERIFY.some((command) => how.startsWith(`${command} `))) {
    problems.push("How must start with an allowed command");
  }
  for (const word of BANNED_TEXT) {
    if (text.includes(word)) problems.push(`banned phrase: ${word}`);
  }
  if (text.length > 2000) problems.push(`message is ${text.length} chars (max 2000)`);
  return problems;
}
