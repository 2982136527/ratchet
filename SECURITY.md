# Security policy

Ratchet is pre-release. There is no bug bounty, but reports are taken seriously.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x (pre-release) | yes, best effort |
| < 0.1 | no |

## Report a vulnerability

Use GitHub's private vulnerability reporting:

<https://github.com/2982136527/ratchet/security/advisories/new>

Do **not** open a public issue, discussion, or pull request for a vulnerability. If private reporting
is unavailable, contact the maintainer through their GitHub profile and ask for a private channel
without including exploit details in the first message.

Please include:

- affected version or commit SHA;
- the smallest reproduction you can share;
- what an attacker gains, and what access they need;
- whether the issue is already public.

## What to expect

- Acknowledgement within 72 hours, best effort.
- Initial triage within 7 days.
- A fix or a mitigation plan before public disclosure, coordinated with you.
- Credit in the advisory if you want it.

## Scope

In scope:

- the CLI (`src/cli`, `src/gate`, `src/ledger`, `src/tick`, `src/config`);
- the workflows in `.github/workflows/`, especially `release-gate` and `reviewed-head`;
- the exact-SHA gate logic and its failure modes;
- secrets handling, token permissions, and supply-chain issues in this repository.

Out of scope for this repository:

- vulnerabilities in Bun, git, GitHub Actions, or GitHub itself (report them upstream);
- findings that require a compromised maintainer account or admin access;
- missing hardening that does not cross a trust boundary (we still want to hear about it, but it may
  be handled as a normal issue).

## Security model and non-goals

- The gate is a guard against mistakes and unverified releases, not a sandbox against a malicious
  repository administrator. Anyone who can edit workflows and merge can change the gate itself; that
  is why workflow changes are high-risk and need a named human (R12).
- CI tokens are read-only by default. The release workflow receives `contents: write` only because it
  must create or revoke a tag.
- No secrets belong in the repository, logs, prompts, PRs, or test fixtures. If you find one, treat it
  as compromised: rotate it first, then report.
- Pre-release builds are not published to npm. Installing from source runs a `postinstall` script
  that only creates `node_modules/.bin/ratchet`; review it before running if that matters to you.

## Safe harbor

Good-faith research that follows this policy will not be pursued or reported. Do not access data that
is not yours, do not degrade service for others, and give us a reasonable window to fix the issue
before disclosure.
