import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, loadConfig, type RatchetConfig } from "../../config";
import { currentBranch, locateGitRoot, runGit } from "../../config/git";
import { GITHUB_API_BASE, GITHUB_API_VERSION, resolveGitHubToken } from "../../gate/github";
import { providerCredentialStatus } from "../../code/providers";
import { VERSION } from "../../version";
import { loadContext } from "./ledger";
import { parseYaml } from "../../config/yaml";
import {
  CODEOWNERS_PATH,
  CREW_BUDGET_WORKFLOW,
  MANAGED_FILES,
  NEGATIVE_SPACE_SECTIONS,
  PR_TEMPLATE_PATH,
  missingTemplateParts,
} from "../templates";
import type { CliError, CommandResult, ExitCode, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";

type DoctorCommand = Extract<Command, { kind: "doctor" }>;
type Status = "ok" | "warn" | "error" | "skip";

interface Check {
  id: string;
  status: Status;
  detail: string;
  issue: CliError | null;
  exitHint: 3 | 4 | 5 | null;
}

type ApiResult =
  | { kind: "response"; status: number; headers: Record<string, string>; body: unknown }
  | { kind: "network"; message: string };

const REQUIRED_CHECK = "ratchet-reviewed-head";
const REVIEWED_HEAD_WORKFLOW = ".github/workflows/ratchet-reviewed-head.yml";

export async function runDoctor(
  command: DoctorCommand,
  global: GlobalOptions,
): Promise<CommandResult> {
  const cwd = process.cwd();
  const lookup = locateGitRoot(cwd);
  const root = lookup.root ?? cwd;
  const checks: Check[] = [];

  checks.push(checkGit(lookup.missing));
  const gitAvailable = !lookup.missing;

  let config: RatchetConfig | null = null;
  const configFile = global.config ?? "ratchet.yaml";
  try {
    config = loadConfig(root, global.config ?? undefined);
    checks.push(ok("config.parse", configFile));
  } catch (caught) {
    if (!(caught instanceof ConfigError)) throw caught;
    checks.push({
      id: "config.parse",
      status: "error",
      detail: caught.message,
      issue: error(
        "doctor.config",
        caught.message,
        "Every check after this one reads repository, ledger, and workflow names from 1 file; without ratchet.yaml doctor would guess.",
        configFile,
        "Run `ratchet init` to create ratchet.yaml, or fix the reported key; unknown keys are rejected on purpose.",
        "ratchet init --dry-run",
      ),
      exitHint: 3,
    });
  }

  const repo = global.repo ?? config?.repo ?? null;
  const defaultBranch = config?.default_branch ?? "main";

  checks.push(checkCode(config));
  checks.push(checkLedger(global, config, gitAvailable, cwd));
  checks.push(...checkCrew(root, config));
  checks.push(...checkWorkflows(root));
  checks.push(checkTemplate(root));

  const token = resolveDoctorToken(command);
  if (token.kind === "invalid") {
    checks.push({
      id: "token.present",
      status: "error",
      detail: token.message,
      issue: error(
        "doctor.token_invalid",
        token.message,
        "1 token with control characters cannot be sent in an HTTP header; every API call fails in a way that looks like an outage.",
        "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN",
        "Export a token produced by `gh auth token`, without quotes or newlines.",
        "gh auth token",
      ),
      exitHint: 5,
    });
  } else if (token.kind === "found") {
    checks.push(ok("token.present", token.source));
  } else {
    checks.push({
      id: "token.present",
      status: "warn",
      detail: command.offline
        ? "no RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN"
        : "no token in the environment and `gh auth token` returned nothing",
      issue: error(
        "doctor.token_missing",
        "no GitHub token is visible to this shell",
        "gate verify and tick exit 5 without one, and doctor cannot check token scopes or required checks; offline diagnosis still works.",
        "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN, or a logged-in gh CLI",
        "Export a token with contents:read and actions:read, or run `gh auth login`. CI should set RATCHET_NO_KEYRING=1 so a missing token cannot fall back implicitly.",
        "gh auth status",
      ),
      exitHint: null,
    });
  }

  const usableToken = token.kind === "found" ? token.token : null;
  checks.push(await checkTokenScopes(command, usableToken, repo));
  checks.push(await checkIssueScopes(command, usableToken, repo));
  checks.push(await checkReviewWriters(command, usableToken, repo, config));
  checks.push(await checkRequiredChecks(command, usableToken, repo, root, gitAvailable, defaultBranch, requiredCheckName(root)));

  const errors = checks.filter((check) => check.status === "error");
  const warnings = checks.filter((check) => check.status === "warn");
  const skipped = checks.filter((check) => check.status === "skip");
  const exitCode = doctorExit(errors, warnings, command.strict);

  const human: string[] = [
    `Ratchet doctor · ${repo ?? "no repository"} · ratchet ${VERSION}${command.offline ? " · offline" : ""}`,
    "",
  ];
  for (const check of checks) {
    human.push(`  ${check.status.padEnd(5)} ${check.id.padEnd(24)} ${clip(check.detail, 110)}`);
    if (check.status !== "warn" || check.issue === null) continue;
    human.push(
      `        Why it is expensive: ${check.issue.why}`,
      `        Where to fix: ${check.issue.where}`,
      `        What to write: ${check.issue.what}`,
      `        How to verify: ${check.issue.how}`,
    );
  }
  human.push("");

  return result(
    "doctor",
    exitCode,
    `${plural(errors.length, "error")} · ${plural(warnings.length, "warning")} · ${skipped.length} skipped`,
    {
      repo,
      default_branch: defaultBranch,
      offline: command.offline,
      strict: command.strict,
      checks: checks.map((check) => ({
        id: check.id,
        status: check.status,
        detail: check.detail,
        error: check.issue === null ? null : { code: check.issue.code, message: check.issue.message },
      })),
      summary: { errors: errors.length, warnings: warnings.length, skipped: skipped.length },
    },
    errors.map((check) => check.issue).filter((issue): issue is CliError => issue !== null),
    exitCode === 0
      ? ["ratchet gate verify --sha <full 40-character SHA on the default branch>"]
      : ["ratchet init --github --dry-run", "ratchet ledger lint", "ratchet doctor"],
    human,
  );
}

function checkCode(config: RatchetConfig | null): Check {
  if (config === null) {
    return skip("code.config", "skipped: ratchet.yaml is unreadable (see config.parse)");
  }
  const status = providerCredentialStatus(config.code);
  const label = `${config.code.provider} · ${config.code.model}`;
  if (status.ok) {
    return ok("code.config", `${label} · ${status.envVar} present`);
  }
  const missing = status.reason === "missing";
  return {
    id: "code.config",
    status: missing ? "warn" : "error",
    detail: `${label} · ${status.envVar} ${missing ? "not set" : "is malformed"}`,
    issue: error(
      missing ? "doctor.code_key_missing" : "doctor.code_key_invalid",
      status.message.split("\n")[0] ?? status.message,
      "Without a usable key, `ratchet code` exits before its first model request; gating and ledger checks are unaffected.",
      status.envVar,
      `Export a valid key before starting a session: ${status.message.split("\n")[1]?.trim() ?? `export ${status.envVar}=<your-key>`}`,
      "ratchet doctor --offline",
    ),
    exitHint: missing ? null : 3,
  };
}

function checkGit(missing: boolean): Check {
  if (missing) {
    return {
      id: "git.present",
      status: "error",
      detail: "git executable not found on PATH",
      issue: error(
        "doctor.git_missing",
        "git is not installed or not on PATH",
        "The gate compares commits and ancestry and the ledger lives in a repository; without git 3 checks degrade to guesswork.",
        "PATH",
        "Install git (https://git-scm.com/downloads) and confirm `git --version` works in this shell.",
        "git --version",
      ),
      exitHint: 4,
    };
  }
  const version = runGit(process.cwd(), ["--version"]);
  return ok("git.present", version.ok ? version.stdout : "git present");
}

function checkLedger(
  global: GlobalOptions,
  config: RatchetConfig | null,
  gitAvailable: boolean,
  cwd: string,
): Check {
  if (config === null) {
    return skip("ledger.lint", "skipped: ratchet.yaml is unreadable (see config.parse)");
  }
  if (!gitAvailable) {
    return skip("ledger.lint", "skipped: git is required to locate the repository root");
  }
  const loaded = loadContext(global, null, cwd);
  if (!loaded.ok) {
    const issue = loaded.failure.errors[0] ?? null;
    return {
      id: "ledger.lint",
      status: "error",
      detail: loaded.failure.summary,
      issue:
        issue ??
        error(
          "doctor.ledger",
          loaded.failure.summary,
          "An unreadable ledger makes every later tick and lint result untrustworthy.",
          `${config.ledger.dir}/`,
          "Run `ratchet ledger lint` for the full violation list, then fix the reported file.",
          "ratchet ledger lint",
        ),
      exitHint: loaded.failure.exitCode === 3 ? 3 : 4,
    };
  }
  const analysis = loaded.context.analysis;
  const errors = analysis.violations.filter((item) => item.severity === "error");
  const warnings = analysis.violations.filter((item) => item.severity === "warning");
  if (errors.length > 0) {
    const first = errors[0];
    return {
      id: "ledger.lint",
      status: "error",
      detail: `${plural(errors.length, "error")}: ${first?.entry_id ?? first?.path} ${first?.code ?? ""}`.trim(),
      issue: error(
        "doctor.ledger",
        first?.message ?? `${errors.length} ledger violations`,
        first?.why ?? "An over-budget or schema-invalid ledger is a red check by design; ignoring it makes the ledger decorative.",
        first?.where ?? analysis.ledgerDir,
        first?.what ?? "Run `ratchet ledger lint` for the full list, then fix the reported entry.",
        first?.how ?? "ratchet ledger lint",
      ),
      exitHint: 4,
    };
  }
  if (warnings.length > 0) {
    const first = warnings[0];
    return {
      id: "ledger.lint",
      status: "warn",
      detail: `${plural(warnings.length, "warning")}: ${first?.code ?? ""}`.trim(),
      issue: error(
        "doctor.ledger_warning",
        first?.message ?? `${warnings.length} ledger warnings`,
        first?.why ?? "Warnings become failures under --strict and tend to become stale entries.",
        first?.where ?? analysis.ledgerDir,
        first?.what ?? "Resolve or retire the reported entry.",
        first?.how ?? "ratchet ledger lint --strict",
      ),
      exitHint: null,
    };
  }
  return ok(
    "ledger.lint",
    `${analysis.counts.entries} entries · ${analysis.counts.shards} shards · 0 errors`,
  );
}

interface CrewIndex {
  shards: Array<{ name: string; path: string; owner: string | null }>;
  owners: Map<string, string>;
}

function readCrewIndex(root: string, ledger: string): CrewIndex | null {
  const absolute = join(root, ledger, "index.yaml");
  if (!existsSync(absolute)) return null;
  try {
    const document = parseYaml(readFileSync(absolute, "utf8")) as {
      shards?: Array<{ name?: unknown; path?: unknown; owner?: unknown }>;
      owners?: Array<{ role?: unknown; handle?: unknown }>;
    };
    const owners = new Map<string, string>();
    for (const owner of document.owners ?? []) {
      if (typeof owner.role === "string" && typeof owner.handle === "string") owners.set(owner.role, owner.handle);
    }
    const shards = (document.shards ?? [])
      .filter((shard) => typeof shard.name === "string")
      .map((shard) => {
        const name = shard.name as string;
        return {
          name,
          path: typeof shard.path === "string" ? shard.path : `shards/${name}.yaml`,
          owner: typeof shard.owner === "string" ? shard.owner : `role:${name}-owner`,
        };
      });
    return { shards, owners };
  } catch {
    return null;
  }
}

function codeownersRules(text: string): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const [path, ...owners] = line.split(/\s+/);
    if (path === undefined) continue;
    rules.set(path, owners);
  }
  return rules;
}

function checkCrew(root: string, config: RatchetConfig | null): Check[] {
  if (config === null) return [];
  const ledger = config.ledger.dir;
  const checks: Check[] = [];
  const deprecatedHandles = config.ledger.promotion.agent_handles;
  if (deprecatedHandles.length > 0) {
    checks.push({
      id: "crew.promotion_handles",
      status: "warn" as Status,
      detail: `ledger.promotion.agent_handles · ${plural(deprecatedHandles.length, "handle")} · move to the registry`.slice(0, 110),
      issue: error(
        "doctor.crew_promotion_handles_deprecated",
        "ledger.promotion.agent_handles is a second copy of agent identity",
        "promote reads only docs/ledger/agents.yaml now, so a login left in ratchet.yaml stops counting as an agent and an agent review can be recorded as second-party.",
        "ratchet.yaml",
        "Move each login into github_handles on its docs/ledger/agents.yaml row, then delete the list; v0.3 removes the key.",
        "ratchet doctor",
      ),
      exitHint: null,
    });
  }
  if (!existsSync(join(root, ledger, "agents.yaml"))) return checks;
  let registered = 0;
  try {
    const document = parseYaml(readFileSync(join(root, ledger, "agents.yaml"), "utf8")) as { agents?: unknown[] };
    registered = Array.isArray(document.agents) ? document.agents.length : 0;
  } catch {
    registered = 0;
  }
  checks.push(ok("crew.agents", `${ledger}/agents.yaml · ${plural(registered, "agent")}`));

  const index = readCrewIndex(root, ledger);
  if (index === null) {
    checks.push(skip("crew.codeowners", "index.yaml is unreadable; ledger.lint reports it"));
  } else if (!existsSync(join(root, CODEOWNERS_PATH))) {
    checks.push({
      id: "crew.codeowners",
      status: "error",
      detail: `${CODEOWNERS_PATH} is missing`.slice(0, 110),
      issue: error(
        "doctor.crew_codeowners_missing",
        `${CODEOWNERS_PATH} is missing while ${ledger}/agents.yaml exists`,
        "Without shard owner lines, GitHub does not require the shard owner's review; two agents can rewrite the same shard without a human seeing it.",
        CODEOWNERS_PATH,
        "Run `ratchet init --crew`; it creates the file or appends only the missing shard lines.",
        "ratchet init --crew --dry-run",
      ),
      exitHint: 4,
    });
  } else {
    const rules = codeownersRules(readFileSync(join(root, CODEOWNERS_PATH), "utf8"));
    const missing: string[] = [];
    for (const shard of index.shards) {
      const handle = shard.owner === null ? null : index.owners.get(shard.owner) ?? null;
      const path = `${ledger}/${shard.path}`;
      const owners = rules.get(path) ?? [];
      if (handle === null || !owners.some((owner) => owner === `@${handle}`)) {
        missing.push(handle === null ? `${path} (no owner handle for ${shard.owner ?? "the shard"})` : `${path} @${handle}`);
      }
    }
    if (missing.length > 0) {
      checks.push({
        id: "crew.codeowners",
        status: "error",
        detail: `${missing.length} shard(s) without their owner`.slice(0, 110),
        issue: error(
          "doctor.crew_codeowners_mismatch",
          `${CODEOWNERS_PATH} does not map ${plural(missing.length, "ledger shard")} to its index owner`,
          "CODEOWNERS and index.yaml name different owners; the shard's review gate and the ledger's owner disagree, so neither can be trusted.",
          CODEOWNERS_PATH,
          `Add or fix these lines, or run \`ratchet init --crew\`: ${missing.slice(0, 3).join("; ")}`,
          "ratchet init --crew --dry-run",
        ),
        exitHint: 4,
      });
    } else {
      checks.push(ok("crew.codeowners", `${CODEOWNERS_PATH} · ${plural(index.shards.length, "shard")} mapped`));
    }
  }

  const budget = join(root, CREW_BUDGET_WORKFLOW);
  if (!existsSync(budget)) {
    checks.push({
      id: "crew.budget_workflow",
      status: "error",
      detail: `${CREW_BUDGET_WORKFLOW} is missing`.slice(0, 110),
      issue: error(
        "doctor.crew_budget_missing",
        `${CREW_BUDGET_WORKFLOW} is missing while ${ledger}/agents.yaml exists`,
        "Crew merges can push a shard over budget even when each PR was green locally; without the post-merge job nobody notices until the ledger becomes unreadable.",
        CREW_BUDGET_WORKFLOW,
        "Run `ratchet init --crew` and commit the generated workflow.",
        "ratchet init --crew --dry-run",
      ),
      exitHint: 4,
    });
  } else {
    const text = readFileSync(budget, "utf8");
    const pinned = /^\s*RATCHET_REF:\s*[0-9a-f]{40}\s*$/m.test(text);
    const enforces = /ledger lint(?: --budget)? --strict/.test(text);
    checks.push(
      pinned && enforces
        ? ok("crew.budget_workflow", `${CREW_BUDGET_WORKFLOW} · pinned · strict lint`)
        : {
            id: "crew.budget_workflow",
            status: "warn" as Status,
            detail: `${CREW_BUDGET_WORKFLOW} ${pinned ? "is unpinned" : "does not run ledger lint --strict"}`.slice(0, 110),
            issue: error(
              "doctor.crew_budget_unpinned",
              `${CREW_BUDGET_WORKFLOW} does not pin RATCHET_REF and enforce a strict budget lint`,
              "A floating ref or a missing strict flag lets the budget verdict change without a commit, which is the drift crew mode exists to stop.",
              CREW_BUDGET_WORKFLOW,
              "Restore the template from docs/adopt/workflows/ratchet-budget.yml or rerun `ratchet init --crew --force`.",
              "ratchet init --crew --dry-run",
            ),
            exitHint: 4 as const,
          },
    );
  }
  return checks;
}

function checkWorkflows(root: string): Check[] {
  return MANAGED_FILES.map((file) => {
    const absolute = join(root, file.path);
    if (!existsSync(absolute)) {
      return {
        id: workflowId(file.path),
        status: "error" as Status,
        detail: `${file.path} is missing`.slice(0, 110),
        issue: error(
          "doctor.workflow_missing",
          `${file.path} is missing`,
          "Without it 1 of the 3 checks never runs: a stale Reviewed-head or an unreviewed merge is not caught by anything.",
          file.path,
          "Run `ratchet init --github` and commit the generated file.",
          "ratchet init --github --dry-run",
        ),
        exitHint: 4 as const,
      };
    }
    const text = readFileSync(absolute, "utf8");
    const needsPin = !file.path.includes("reviewed-head");
    const pinned = /^\s*RATCHET_REF:\s*[0-9a-f]{40}\s*$/m.test(text);
    if (needsPin && !pinned) {
      return {
        id: workflowId(file.path),
        status: "warn" as Status,
        detail: `${file.path} has no RATCHET_REF pin`.slice(0, 110),
        issue: error(
          "doctor.workflow_unpinned",
          `${file.path} does not pin RATCHET_REF to a full 40-character SHA`,
          "A workflow that builds whatever `main` is today can change its verdict without a commit; 1 unpinned file makes the gate move under you.",
          file.path,
          "Restore the `RATCHET_REF: <40-hex>` line from docs/adopt/workflows/ and bump it deliberately in its own PR.",
          "git grep -n RATCHET_REF -- " + file.path,
        ),
        exitHint: null,
      };
    }
    return {
      id: workflowId(file.path),
      status: "ok" as Status,
      detail: needsPin ? `${file.path} · pinned` : file.path,
      issue: null,
      exitHint: null,
    };
  });
}

function requiredCheckName(root: string): string {
  const file = join(root, REVIEWED_HEAD_WORKFLOW);
  if (!existsSync(file)) return REQUIRED_CHECK;
  const match = readFileSync(file, "utf8").match(/^name:\s*["']?([^"'\n#]+)["']?\s*$/m);
  const name = match?.[1]?.trim();
  return name !== undefined && name.length > 0 ? name : REQUIRED_CHECK;
}

function workflowId(path: string): string {
  if (path.includes("reviewed-head")) return "workflow.reviewed_head";
  if (path.includes("tick")) return "workflow.tick";
  return "workflow.gate";
}

function checkTemplate(root: string): Check {
  const absolute = join(root, PR_TEMPLATE_PATH);
  if (!existsSync(absolute)) {
    return {
      id: "template.reviewed_head",
      status: "error",
      detail: `${PR_TEMPLATE_PATH} is missing`,
      issue: error(
        "doctor.template_missing",
        `${PR_TEMPLATE_PATH} is missing`,
        "Without the template, authors never see the Reviewed-head slot or the 3 negative-space sections, and ratchet-reviewed-head stays red or is bypassed.",
        PR_TEMPLATE_PATH,
        "Run `ratchet init --github`; it creates the template, or appends only the missing sections when one already exists.",
        "ratchet init --github --dry-run",
      ),
      exitHint: 4,
    };
  }
  const text = readFileSync(absolute, "utf8");
  const missing = missingTemplateParts(text);
  if (missing.length > 0) {
    const headings = missing
      .map((part) => part.split("\n")[0]?.replace(/^##\s+/, "") ?? "")
      .filter((heading) => heading.length > 0);
    return {
      id: "template.reviewed_head",
      status: "error",
      detail: `missing: ${headings.join(", ")}`.slice(0, 110),
      issue: error(
        "doctor.template_sections",
        `${PR_TEMPLATE_PATH} is missing ${headings.join(", ")}`,
        "The reviewed-head check requires 1 Reviewed-head line and non-empty Ran / Broke manually / Not tried sections; a template without them makes every PR fail or tempts a bypass.",
        PR_TEMPLATE_PATH,
        "Run `ratchet init --github`; it appends only the missing sections and leaves the rest of your template alone.",
        "ratchet init --github --dry-run",
      ),
      exitHint: 4,
    };
  }
  return ok("template.reviewed_head", `${PR_TEMPLATE_PATH} · Reviewed-head + ${NEGATIVE_SPACE_SECTIONS.join(" / ")}`);
}

type TokenLookup =
  | { kind: "found"; token: string; source: string }
  | { kind: "missing" }
  | { kind: "invalid"; message: string };

function resolveDoctorToken(command: DoctorCommand): TokenLookup {
  try {
    const found = resolveGitHubToken({ allowKeyring: !command.offline });
    if (found !== null) return { kind: "found", token: found.token, source: found.source };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return { kind: "invalid", message };
  }
  return { kind: "missing" };
}

async function checkIssueScopes(
  command: DoctorCommand,
  token: string | null,
  repo: string | null,
): Promise<Check> {
  if (command.offline) return skip("token.issues", "skipped: --offline");
  if (token === null) return skip("token.issues", "skipped: no token");
  if (repo === null) return skip("token.issues", "skipped: no repository in ratchet.yaml");

  const result = await apiGet(token, `/repos/${repo}`);
  if (result.kind === "network") {
    return {
      id: "token.issues",
      status: "error",
      detail: "cannot reach api.github.com",
      issue: error(
        "doctor.network",
        "cannot reach api.github.com while checking issues:write",
        "tick --issues needs the issues API; a network failure must not be read as permission.",
        "network access to api.github.com",
        "Check connectivity or run `ratchet doctor --offline`.",
        "gh api repos/" + repo,
      ),
      exitHint: 5,
    };
  }
  if (result.status === 401) {
    return {
      id: "token.issues",
      status: "error",
      detail: "GitHub rejected the token (HTTP 401)",
      issue: error(
        "doctor.token_rejected",
        "GitHub rejected the token while checking issues:write (HTTP 401)",
        "tick --issues cannot create or close candidate issues without a valid token.",
        "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN",
        "Re-authenticate or issue a token with issues:write.",
        "gh auth status",
      ),
      exitHint: 5,
    };
  }
  if (result.status !== 200) {
    return {
      id: "token.issues",
      status: "warn",
      detail: `repository API returned HTTP ${result.status}`,
      issue: error(
        "doctor.issues_scope_unknown",
        `GET /repos/${repo} returned HTTP ${result.status} while checking issues:write`,
        "An unreadable repository response cannot prove issues:write; tick --issues will fail closed on a write.",
        "the token's repository and issues access",
        "Use a token that can read this repository, then grant issues:write.",
        "ratchet doctor",
      ),
      exitHint: null,
    };
  }

  const scopes = result.headers["x-oauth-scopes"];
  if (scopes !== undefined) {
    const names = scopes.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
    if (names.includes("repo") || names.includes("public_repo")) return ok("token.issues", "issues:write implied by classic token scope");
    return {
      id: "token.issues",
      status: "warn",
      detail: "classic token scopes do not include repo/public_repo",
      issue: error(
        "doctor.issues_scope",
        "the token scopes do not show issues:write",
        "tick --issues will fail closed when GitHub refuses the first issue write; the scan itself can still run.",
        "the token's scopes",
        "Add the repo scope (classic) or issues:write (fine-grained), then rerun `ratchet doctor`.",
        "gh auth status",
      ),
      exitHint: null,
    };
  }

  return {
    id: "token.issues",
    status: "warn",
    detail: "fine-grained token: issues:write cannot be proven from headers",
    issue: error(
      "doctor.issues_scope_unknown",
      "fine-grained tokens do not expose issued scopes in response headers",
      "tick --issues needs a real write; a wrong scope is only discovered when GitHub refuses it, so doctor cannot prove it without a write probe.",
      "the token's repository permissions",
      "Grant issues:write to this fine-grained token (and issues:read), then verify with `ratchet tick run --issues --dry-run` and one real run.",
      "gh api repos/" + repo + "/issues?per_page=1",
    ),
    exitHint: null,
  };
}

async function checkReviewWriters(
  command: DoctorCommand,
  token: string | null,
  repo: string | null,
  config: RatchetConfig | null,
): Promise<Check> {
  if (config === null) return skip("review.writers", "skipped: ratchet.yaml is unreadable");
  if (command.offline) return skip("review.writers", "skipped: --offline");
  if (token === null) return skip("review.writers", "skipped: no token");
  if (repo === null) return skip("review.writers", "skipped: no repository in ratchet.yaml");

  const result = await apiGet(token, `/repos/${repo}/collaborators?affiliation=all&per_page=100`);
  if (result.kind === "network") return skip("review.writers", "skipped: cannot reach api.github.com");
  if (result.status !== 200 || !Array.isArray(result.body)) {
    return skip("review.writers", `skipped: the collaborators API returned ${result.kind === "response" ? String(result.status) : "no response"}`);
  }
  const writers = result.body.filter((entry) => {
    const permissions = (entry as { permissions?: Record<string, boolean> }).permissions ?? {};
    return permissions.admin === true || permissions.maintain === true || permissions.push === true;
  });
  if (writers.length > 1) {
    return ok("review.writers", `${plural(writers.length, "collaborator")} with write access · review.mode ${config.review.mode}`);
  }
  if (config.review.mode === "agent-pair") {
    return {
      id: "review.writers",
      status: "warn",
      detail: `${plural(writers.length, "collaborator")} with write access · review.mode agent-pair uses a second agent thread, not a second human`,
      issue: error(
        "doctor.agent_pair",
        "agent-pair proves a different thread reviewed the head; it does not prove a second person did",
        "The Reviewed-by line lives in the PR body, which the author can edit. A second thread is a real second review only while its code differs and the audit trail is kept in the ledger.",
        "ratchet.yaml review.mode and the pull request's Reviewed-by line",
        "Keep review.mode: agent-pair only if a second agent thread actually reviews; otherwise use self-signed and say so. Add a human collaborator and switch to approval for human independence.",
        "ratchet doctor",
      ),
      exitHint: null,
    };
  }
  return {
    id: "review.writers",
    status: "warn",
    detail: `${plural(writers.length, "collaborator")} with write access · only self-signed is possible · no second pair of eyes`,
    issue: error(
      "doctor.single_writer",
      `only ${plural(writers.length, "collaborator")} with write access; you can only use review.mode: self-signed (no second pair of eyes)`,
      "GitHub does not let an author approve their own PR. With 1 writer every approval is self-signed, so reviewed-head can prove the head but not independence.",
      "ratchet.yaml review.mode and the repository's collaborator list",
      config.review.mode === "approval"
        ? "Set review.mode: self-signed so the workflow warns instead of pretending, or add a collaborator with write access and keep approval."
        : "review.mode self-signed is honest for this repository; add a collaborator with write access if you want approval mode.",
      "ratchet doctor",
    ),
    exitHint: null,
  };
}

async function checkTokenScopes(
  command: DoctorCommand,
  token: string | null,
  repo: string | null,
): Promise<Check> {
  if (command.offline) return skip("token.scopes", "skipped: --offline");
  if (token === null) return skip("token.scopes", "skipped: no token");
  if (repo === null) return skip("token.scopes", "skipped: no repository in ratchet.yaml");

  const repoResult = await apiGet(token, `/repos/${repo}`);
  const repoAccess = interpret(repoResult);
  if (repoAccess === "auth") {
    return {
      id: "token.scopes",
      status: "error",
      detail: "GitHub rejected the token (HTTP 401)",
      issue: error(
        "doctor.token_rejected",
        "GitHub rejected the token with HTTP 401",
        "Every gate and tick run will exit 5; a rejected token looks like an outage until someone checks it.",
        "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN",
        "Re-authenticate (`gh auth login`) or issue a new token with contents:read and actions:read.",
        "gh auth status",
      ),
      exitHint: 5,
    };
  }
  if (repoAccess === "network") {
    return {
      id: "token.scopes",
      status: "error",
      detail: "cannot reach api.github.com",
      issue: error(
        "doctor.network",
        "cannot reach api.github.com",
        "Offline diagnosis still works; gate verify and tick exit 5, and failing open would defeat the gate.",
        "network access to api.github.com",
        "Check connectivity or run `ratchet doctor --offline` for the local checks only.",
        "gh api rate_limit",
      ),
      exitHint: 5,
    };
  }
  if (repoAccess === "missing") {
    return {
      id: "token.scopes",
      status: "warn",
      detail: `token cannot see ${repo}`,
      issue: error(
        "doctor.repo_visibility",
        `the token cannot see ${repo}`,
        "A token scoped to another repository reads 0 runs and the gate reports not_green, not an access error.",
        "the token's repository access",
        "Use a fine-grained token that lists this repository with contents:read and actions:read.",
        "ratchet doctor",
      ),
      exitHint: null,
    };
  }
  if (repoAccess === "forbidden") {
    return {
      id: "token.scopes",
      status: "warn",
      detail: "GitHub returned 403 for the repository",
      issue: error(
        "doctor.token_forbidden",
        "GitHub returned 403 for the repository",
        "A 403 is either a rate limit or a scope problem; both make evidence unreadable.",
        "the token's scopes",
        "Wait if it is a rate limit; otherwise grant contents:read and actions:read.",
        "ratchet doctor",
      ),
      exitHint: null,
    };
  }

  if (repoAccess === "error") {
    return {
      id: "token.scopes",
      status: "warn",
      detail: "the repository API returned an unexpected status",
      issue: error(
        "doctor.repo_api",
        "GET /repos/{repo} returned an unexpected status",
        "1 unexpected status means the token or the network is lying about access; the gate will fail closed but the cause is unclear.",
        "the token's scopes",
        "Rerun with a fresh token; if it persists, check https://www.githubstatus.com.",
        "ratchet doctor",
      ),
      exitHint: null,
    };
  }

  const runs = interpret(await apiGet(token, `/repos/${repo}/actions/runs?per_page=1`));
  if (runs === "auth") {
    return {
      id: "token.scopes",
      status: "error",
      detail: "GitHub rejected the token on the Actions API (HTTP 401)",
      issue: error(
        "doctor.token_rejected",
        "GitHub rejected the token on the Actions API (HTTP 401)",
        "gate verify reads workflow runs from this endpoint; without it there is no release evidence.",
        "RATCHET_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN",
        "Re-authenticate or issue a new token with actions:read.",
        "ratchet doctor",
      ),
      exitHint: 5,
    };
  }
  if (runs === "network") {
    return {
      id: "token.scopes",
      status: "error",
      detail: "cannot reach the Actions API",
      issue: error(
        "doctor.network",
        "cannot reach the Actions API",
        "Without run evidence the gate fails closed with exit 5; doctor should say why.",
        "network access to api.github.com",
        "Check connectivity or run `ratchet doctor --offline`.",
        "ratchet doctor",
      ),
      exitHint: 5,
    };
  }
  if (runs === "error" || runs === "forbidden" || runs === "missing") {
    return {
      id: "token.scopes",
      status: "warn",
      detail: runs === "forbidden" ? "Actions API returned 403 (needs actions:read)" : runs === "error" ? "Actions API returned an unexpected status" : "Actions API returned 404",
      issue: error(
        "doctor.actions_scope",
        runs === "forbidden" ? "the token cannot read workflow runs (403)" : runs === "error" ? "the Actions API returned an unexpected status" : "the Actions API returned 404 for this repository",
        "gate verify needs 1 completed push run; without actions:read every SHA looks not_green and exits 5.",
        "the token's scopes",
        "Grant actions:read (fine-grained) or the repo scope (classic).",
        "gh api repos/" + repo + "/actions/runs?per_page=1",
      ),
      exitHint: null,
    };
  }
  return ok("token.scopes", `repository + actions visible · ${repo}`);
}

export function missingRequiredContexts(required: string[], observed: Iterable<string>): string[] {
  const seen = new Set(observed);
  return required.filter((context) => !seen.has(context));
}

type ObservedContexts = { kind: "ok"; names: string[] } | { kind: "unreadable" };

async function observedContexts(
  token: string,
  repo: string,
  branch: string,
  required: string[],
): Promise<ObservedContexts> {
  const names = new Set<string>();
  const head = await commitContexts(token, repo, branch);
  if (head === null) return { kind: "unreadable" };
  for (const name of head) names.add(name);
  if (missingRequiredContexts(required, names).length === 0) return { kind: "ok", names: [...names] };

  const pulls = await apiGet(token, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=3`);
  if (pulls.kind === "response" && pulls.status === 200 && Array.isArray(pulls.body)) {
    for (const raw of pulls.body as Array<{ head?: { sha?: unknown } }>) {
      const sha = raw?.head?.sha;
      if (typeof sha !== "string") continue;
      const contexts = await commitContexts(token, repo, sha);
      if (contexts === null) continue;
      for (const name of contexts) names.add(name);
      if (missingRequiredContexts(required, names).length === 0) break;
    }
  }
  return { kind: "ok", names: [...names] };
}

async function commitContexts(token: string, repo: string, ref: string): Promise<string[] | null> {
  const names: string[] = [];
  const runs = await apiGet(token, `/repos/${repo}/commits/${encodeURIComponent(ref)}/check-runs?per_page=100&filter=all`);
  if (runs.kind === "network") return null;
  if (runs.status === 401) return null;
  if (runs.status === 200) {
    const body = runs.body as { check_runs?: unknown } | null;
    if (Array.isArray(body?.check_runs)) {
      for (const raw of body.check_runs as Array<{ name?: unknown }>) {
        if (typeof raw?.name === "string" && raw.name.length > 0) names.push(raw.name);
      }
    }
  } else if (runs.status !== 404) {
    return null;
  }
  const statuses = await apiGet(token, `/repos/${repo}/commits/${encodeURIComponent(ref)}/status`);
  if (statuses.kind === "network") return null;
  if (statuses.status === 401) return null;
  if (statuses.status === 200) {
    const body = statuses.body as { statuses?: unknown } | null;
    if (Array.isArray(body?.statuses)) {
      for (const raw of body.statuses as Array<{ context?: unknown }>) {
        if (typeof raw?.context === "string" && raw.context.length > 0) names.push(raw.context);
      }
    }
  }
  return names;
}

async function checkRequiredChecks(
  command: DoctorCommand,
  token: string | null,
  repo: string | null,
  root: string,
  gitAvailable: boolean,
  defaultBranch: string,
  expectedCheck: string,
): Promise<Check> {
  if (command.offline) return skip("branch.required_checks", "skipped: --offline");
  if (token === null) return skip("branch.required_checks", "skipped: no token");
  if (repo === null) return skip("branch.required_checks", "skipped: no repository in ratchet.yaml");
  if (!gitAvailable) return skip("branch.required_checks", "skipped: git is required to read the current branch");

  const branch = currentBranch(root);
  if (branch === null) {
    return skip("branch.required_checks", "skipped: detached HEAD; switch to a branch to inspect its rules");
  }

  const current = await branchContexts(token, repo, branch);
  if (current.kind === "auth" || current.kind === "network") {
    return {
      id: "branch.required_checks",
      status: "error",
      detail: current.kind === "auth" ? "GitHub rejected the token while reading rules" : "cannot reach the branch rules API",
      issue: error(
        current.kind === "auth" ? "doctor.token_rejected" : "doctor.network",
        current.kind === "auth" ? "GitHub rejected the token while reading branch rules" : "cannot reach the branch rules API",
        "Required checks are the merge-time half of the gate; an unreadable ruleset is not the same as no ruleset.",
        `repos/${repo}/rules/branches/${branch}`,
        current.kind === "auth" ? "Re-authenticate or issue a token with contents:read." : "Check connectivity or run `ratchet doctor --offline`.",
        "ratchet doctor",
      ),
      exitHint: 5,
    };
  }
  if (current.kind === "unreadable") {
    return skip("branch.required_checks", `skipped: ${current.detail}`);
  }

  let contexts = current.contexts;
  let inspected = branch;
  if (contexts.length === 0 && branch !== defaultBranch) {
    const fallback = await branchContexts(token, repo, defaultBranch);
    if (fallback.kind === "ok" && fallback.contexts.length > 0) {
      contexts = fallback.contexts;
      inspected = defaultBranch;
    }
  }

  if (contexts.length === 0) {
    return {
      id: "branch.required_checks",
      status: "warn",
      detail: `no required status checks on ${inspected}`,
      issue: error(
        "doctor.required_checks",
        `no required status checks are configured on ${inspected}`,
        "Without required checks 1 non-green PR can still merge; the gate only refuses at tag time, after the work is already on main.",
        `branch protection or a ruleset for ${inspected}`,
        "Settings -> Branches -> Add ruleset, or copy the `gh api .../rulesets` command from docs/adopt.md (needs admin).",
        "gh api repos/" + repo + "/rules/branches/" + inspected,
      ),
      exitHint: null,
    };
  }
  if (!contexts.includes(expectedCheck)) {
    return {
      id: "branch.required_checks",
      status: "warn",
      detail: `required on ${inspected}: ${contexts.join(", ")} (missing ${expectedCheck})`,
      issue: error(
        "doctor.required_checks",
        `${inspected} requires ${contexts.join(", ")} but not ${expectedCheck}`,
        "A stale Reviewed-head is exactly what check #2 catches; without it the second half of the gate is decorative.",
        `branch protection or a ruleset for ${inspected}`,
        `Add the check named ${expectedCheck} to the required status checks (it is the "name:" of ${REVIEWED_HEAD_WORKFLOW}).`,
        `gh api repos/${repo}/rules/branches/${inspected}`,
      ),
      exitHint: null,
    };
  }
  const observed = await observedContexts(token, repo, inspected, contexts);
  if (observed.kind === "ok" && observed.names.length > 0) {
    const missing = missingRequiredContexts(contexts, observed.names);
    if (missing.length > 0) {
      const seenList = [...new Set(observed.names)].sort();
      const seen = seenList.length > 10 ? `${seenList.slice(0, 10).join(", ")}, …` : seenList.join(", ");
      const unknownList = missing.join(", ");
      return {
        id: "branch.required_checks",
        status: "error",
        detail: `required context(s) never reported: ${unknownList} (saw: ${seen})`,
        issue: error(
          "doctor.required_context_unknown",
          `${inspected} requires ${unknownList}, but recent check runs report ${seen}`,
          "A required context that no job reports leaves every PR blocked while CI is green; a ruleset that looks configured is not the same as a check that exists.",
          `the required status checks on ${inspected}`,
          "Use the exact check-run names GitHub reports. For GitHub Actions the context is the job's `name:` (or the job id), not the workflow's `name:`. Rename the job to match, or change the ruleset context.",
          `gh api "repos/${repo}/commits/${inspected}/check-runs" --jq '.check_runs[].name'`,
        ),
        exitHint: 4,
      };
    }
  }
  return ok("branch.required_checks", `${inspected}: ${contexts.join(", ")}`);
}

type BranchContexts =
  | { kind: "ok"; contexts: string[] }
  | { kind: "auth" }
  | { kind: "network" }
  | { kind: "unreadable"; detail: string };

async function branchContexts(token: string, repo: string, branch: string): Promise<BranchContexts> {
  const rules = await apiGet(token, `/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`);
  if (rules.kind === "network") return { kind: "network" };
  if (rules.status === 200) {
    const list = Array.isArray(rules.body) ? rules.body : [];
    const contexts = new Set<string>();
    for (const rule of list) {
      if (typeof rule !== "object" || rule === null) continue;
      const entry = rule as { type?: unknown; parameters?: { required_status_checks?: Array<{ context?: unknown }> } };
      if (entry.type !== "required_status_checks") continue;
      for (const check of entry.parameters?.required_status_checks ?? []) {
        if (typeof check.context === "string" && check.context.length > 0) contexts.add(check.context);
      }
    }
    return { kind: "ok", contexts: [...contexts] };
  }
  if (rules.status === 401) return { kind: "auth" };

  const protection = await apiGet(token, `/repos/${repo}/branches/${encodeURIComponent(branch)}/protection`);
  if (protection.kind === "network") return { kind: "network" };
  if (protection.status === 401) return { kind: "auth" };
  if (protection.status === 200) {
    const body = protection.body as { required_status_checks?: { contexts?: unknown } } | null;
    const raw = body?.required_status_checks?.contexts;
    return { kind: "ok", contexts: Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [] };
  }
  if (protection.status === 403) {
    return { kind: "unreadable", detail: "branch protection needs admin permission to read" };
  }
  if (protection.status === 404) {
    return { kind: "unreadable", detail: `${branch} or its protection rule is not on GitHub yet (push the branch first)` };
  }
  if (rules.status === 403) {
    return { kind: "unreadable", detail: "the rules API returned 403 for this token" };
  }
  return { kind: "unreadable", detail: `the rules API returned ${rules.status}` };
}

async function apiGet(token: string, path: string): Promise<ApiResult> {
  try {
    const response = await fetch(`${GITHUB_API_BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": `ratchet/${VERSION}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { kind: "response", status: response.status, headers: Object.fromEntries(response.headers.entries()), body };
  } catch (caught) {
    return { kind: "network", message: caught instanceof Error ? caught.message : String(caught) };
  }
}

function interpret(result: ApiResult): "ok" | "auth" | "forbidden" | "missing" | "network" | "error" {
  if (result.kind === "network") return "network";
  if (result.status === 200) return "ok";
  if (result.status === 401) return "auth";
  if (result.status === 403) return "forbidden";
  if (result.status === 404) return "missing";
  return "error";
}

function doctorExit(errors: Check[], warnings: Check[], strict: boolean): ExitCode {
  if (errors.length > 0) {
    if (errors.some((check) => check.exitHint === 3)) return 3;
    if (errors.some((check) => check.exitHint === 5)) return 5;
    return 4;
  }
  if (strict && warnings.length > 0) return 4;
  return 0;
}

function ok(id: string, detail: string): Check {
  return { id, status: "ok", detail, issue: null, exitHint: null };
}

function skip(id: string, detail: string): Check {
  return { id, status: "skip", detail, issue: null, exitHint: null };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
