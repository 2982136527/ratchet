import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  ConfigError,
  defaultConfig,
  loadConfig,
  serializeConfig,
  type RatchetConfig,
  type ReviewMode,
} from "../../config";
import { parseYaml } from "../../config/yaml";
import {
  defaultRemoteBranch,
  detectGitHubRepo,
  findGitRoot,
} from "../../config/git";
import {
  CREW_MANAGED_FILES,
  MANAGED_FILES,
  PR_TEMPLATE,
  PR_TEMPLATE_PATH,
  appendTemplateParts,
  missingTemplateParts,
} from "../templates";
import type { CommandResult, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";
import { spawnSync } from "../../runtime";
import { VERSION } from "../../version";
import { GITHUB_API_BASE, GITHUB_API_VERSION } from "../../gate/github";
import { resolveGitHubToken } from "../../github/token";

type InitCommand = Extract<Command, { kind: "init" }>;

type Action = "create" | "skip" | "append" | "overwrite" | "conflict";

interface PlanItem {
  path: string;
  action: Action;
  managed: "once" | "data" | "managed";
  content: string;
  note: string | null;
}

export async function runInit(
  command: InitCommand,
  global: GlobalOptions,
): Promise<CommandResult> {
  const requested = resolve(command.dir);
  if (!existsSync(requested)) {
    return result("init", 3, `directory does not exist: ${requested}`, {}, [
      error(
        "init.not_git",
        `directory does not exist: ${requested}`,
        "The ledger lives inside a git repository; writing it outside one means no review and no rollback.",
        `Pass an existing directory with --dir, or create it first.`,
        "mkdir -p <path> && git init",
        "git rev-parse --show-toplevel",
      ),
    ]);
  }

  const root = findGitRoot(requested);
  if (root === null) {
    return result("init", 3, `not a git repository: ${requested}`, {}, [
      error(
        "init.not_git",
        `${requested} is not inside a git repository`,
        "The ledger's source of truth is git; without a repository there is nothing to review, diff, or roll back.",
        "The target directory or one of its parents.",
        "Run `git init` (or pass --dir pointing inside an existing repository), then rerun `ratchet init`.",
        "git rev-parse --show-toplevel",
      ),
    ]);
  }

  const originRepo = detectGitHubRepo(root);
  const repo = global.repo ?? originRepo;
  if (repo === null || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return result("init", 3, "cannot determine owner/repo", { root }, [
      error(
        "init.no_repo",
        "cannot determine owner/repo for this repository",
        "The gate and the ledger bind evidence to a GitHub repository; guessing would produce links that cannot be verified.",
        "`git remote get-url origin`, or the --repo global option.",
        "Add an origin remote or pass `--repo owner/name`, then rerun `ratchet init`.",
        "git remote get-url origin",
      ),
    ]);
  }

  const branch = defaultRemoteBranch(root) ?? "main";
  const existing = readExistingConfig(root, global.config ?? undefined);
  const ledger = resolveLedgerDir(command, existing.config);
  if (ledger === null) {
    return result("init", 3, "--ledger-dir conflicts with ratchet.yaml", { root, repo }, [
      error(
        "init.ledger_dir",
        `ratchet.yaml sets ledger.dir to ${existing.config?.ledger.dir}, but --ledger-dir says ${command.ledgerDir}`,
        "Two answers for where the ledger lives means lint and tick read one directory while init writes another.",
        "ratchet.yaml, or the --ledger-dir flag.",
        "Drop --ledger-dir (the config wins), or edit ledger.dir in ratchet.yaml first.",
        "ratchet ledger lint",
      ),
    ]);
  }

  const github = command.github || command.crew;
  const flag = command.crew ? "--crew" : "--github";
  const config = existing.config ?? defaultConfig(repo, branch, ledger);
  const review = await decideReviewMode(root, github, config.review.mode, config.repo);
  config.review.mode = review.mode;
  const repoForLedger = config.repo;
  const shards = resolveShards(root, ledger, command.shards, github);
  const now = new Date().toISOString();
  const indexExists = existsSync(join(root, ledger, "index.yaml"));
  const handle = command.ownerHandle ?? (indexExists ? null : resolveHandle(originRepo, global.repo));
  if (!indexExists && (handle === null || !HANDLE.test(handle))) {
    return result("init", 3, "cannot determine owner handle", { root, repo }, [
      error(
        "init.owner_handle",
        "cannot determine a human GitHub handle for index.yaml",
        "Promotion needs a human reviewer who is not the author; a bot or missing handle makes that check impossible.",
        "`gh api user --jq .login`, the origin remote, the --repo option, or --owner-handle.",
        "Pass `--owner-handle <github-login>`, authenticate gh, or use a repository whose owner is a GitHub handle; then rerun `ratchet init`.",
        "gh api user --jq .login",
      ),
    ]);
  }

  const plan: PlanItem[] = [];

  addOnce(
    plan,
    root,
    "ratchet.yaml",
    serializeConfig(config),
    "once",
    existing.config !== null
      ? "exists; reused"
      : existing.error !== null
        ? "exists; cannot be parsed (doctor will report it)"
        : null,
  );
  addOnce(
    plan,
    root,
    join(ledger, "index.yaml"),
    indexYaml(repoForLedger, shards, handle ?? "ratchet-owner", now),
    "once",
    indexExists ? "exists; reused" : null,
  );
  for (const shard of shards) {
    addOnce(plan, root, join(ledger, "shards", `${shard}.yaml`), shardYaml(shard, now), "data");
  }
  addOnce(plan, root, join(ledger, "rules.yaml"), `schema_version: 1\nupdated_at: "${now}"\nrules: []\n`, "data");
  addOnce(plan, root, join(ledger, "guards.yaml"), `schema_version: 1\nupdated_at: "${now}"\nguards: []\n`, "data");
  addOnce(plan, root, join(ledger, "state", "watermarks.yaml"), watermarksYaml(repoForLedger, now), "data");
  addOnce(plan, root, join(ledger, "state", "seen-events.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "audit.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "rule-hits.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "break-glass.yaml"), `schema_version: 1\nupdated_at: "${now}"\nrecords: []\n`, "data");
  addOnce(plan, root, join(ledger, "README.md"), ledgerReadme());

  if (github) {
    for (const file of MANAGED_FILES) {
      addManaged(plan, root, file.path, file.content, command.force);
    }
    addPullRequestTemplate(plan, root);
  }
  if (command.crew) {
    const owners = resolveShardOwners(root, ledger, shards, handle);
    const owner = firstOwner(owners) ?? handle ?? "ratchet-owner";
    addOnce(plan, root, join(ledger, "agents.yaml"), agentsYaml(owner, ledger, now));
    addCodeowners(plan, root, ledger, shards, owners);
    for (const file of CREW_MANAGED_FILES) {
      addManaged(plan, root, file.path, file.content, command.force);
    }
  }

  const counts = countActions(plan);
  const conflicts = plan.filter((item) => item.action === "conflict");

  if (!global.json && !global.quiet) {
    console.log(
      `Ratchet init · ${repoForLedger} · ${command.crew ? "crew" : github ? "github" : `preset=${command.preset}`}${command.dryRun ? " · dry-run" : ""}`,
    );
    if (command.github) console.log(`Review mode: ${review.mode} — ${review.reason}`);
    console.log("");
    console.log("PLAN");
    for (const item of plan) {
      console.log(`  ${item.action.padEnd(9)} ${item.path}${item.note === null ? "" : `  (${item.note})`}`);
    }
    console.log("");
  }

  if (conflicts.length > 0) {
    const errors = conflicts.map((item) =>
      error(
        "init.conflict",
        `${item.path} exists and differs from the v${VERSION} template`,
        "Silently overwriting a customized workflow or template discards work you cannot recover from git; leaving it silently stale makes the required check run an older predicate than ratchet.yaml promises.",
        item.path,
        `Review the diff against docs/adopt/${item.path.replace(/^\.github\//, "")}, then rerun \`ratchet init ${flag} --force\` to overwrite it (the run lists every overwritten file).`,
        "ratchet init --github --dry-run",
      ),
    );
    return result(
      "init",
      6,
      `${conflicts.length} generated file(s) differ from the templates; nothing was ${command.dryRun ? "would be " : ""}written.`,
      planData(repoForLedger, command, ledger, plan, counts, existing.error, review),
      errors,
      [`ratchet init ${flag} --force`],
      humanNextSteps(command, ledger),
    );
  }

  if (!command.dryRun) {
    for (const directory of ["ticks", "archive", "audit"]) {
      mkdirSync(join(root, ledger, directory), { recursive: true });
    }
    for (const item of plan) {
      if (item.action !== "create" && item.action !== "append" && item.action !== "overwrite") continue;
      const absolute = join(root, item.path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, item.content, "utf8");
    }
  }

  return result(
    "init",
    0,
    summaryLine(command.dryRun, counts, plan),
    planData(repoForLedger, command, ledger, plan, counts, existing.error, review),
    [],
    nextSteps(command, ledger),
    humanNextSteps(command, ledger),
  );
}

interface ExistingConfig {
  config: RatchetConfig | null;
  error: string | null;
}

function readExistingConfig(root: string, explicitPath?: string): ExistingConfig {
  const file = explicitPath ?? join(root, "ratchet.yaml");
  if (!existsSync(file)) return { config: null, error: null };
  try {
    return { config: loadConfig(root, explicitPath), error: null };
  } catch (caught) {
    if (!(caught instanceof ConfigError)) throw caught;
    return { config: null, error: caught.message };
  }
}

function resolveLedgerDir(command: InitCommand, config: RatchetConfig | null): string | null {
  if (config === null) return command.ledgerDir ?? "docs/ledger";
  if (command.ledgerDir !== null && command.ledgerDir !== config.ledger.dir) return null;
  return config.ledger.dir;
}

function resolveShards(
  root: string,
  ledger: string,
  requested: string[] | null,
  github: boolean,
): string[] {
  if (requested !== null) return requested;
  const index = join(root, ledger, "index.yaml");
  if (existsSync(index)) {
    try {
      const document = parseYaml(readFileSync(index, "utf8")) as { shards?: Array<{ name?: unknown }> };
      const names = (document.shards ?? [])
        .map((shard) => shard.name)
        .filter((name): name is string => typeof name === "string" && name.length > 0);
      if (names.length > 0) return names;
    } catch {
      // A broken index.yaml is doctor's job to report; init must not rewrite it.
    }
  }
  return github ? ["release", "verification", "process"] : ["core"];
}

function addOnce(
  plan: PlanItem[],
  root: string,
  path: string,
  content: string,
  managed: "once" | "data" = "once",
  note: string | null = null,
): void {
  const exists = existsSync(join(root, path));
  plan.push({ path, action: exists ? "skip" : "create", managed, content, note });
}

function addManaged(plan: PlanItem[], root: string, path: string, content: string, force: boolean): void {
  const absolute = join(root, path);
  if (!existsSync(absolute)) {
    plan.push({ path, action: "create", managed: "managed", content, note: null });
    return;
  }
  if (readFileSync(absolute, "utf8") === content) {
    plan.push({ path, action: "skip", managed: "managed", content, note: "identical" });
    return;
  }
  plan.push({
    path,
    action: force ? "overwrite" : "conflict",
    managed: "managed",
    content,
    note: force ? "--force" : "differs; rerun with --force",
  });
}

function agentsYaml(owner: string, ledger: string, now: string): string {
  return `# Automation identities allowed to write the ledger.
# An entry written by one of these records author_agent: <key> next to created_by.
# Add a key here before an agent writes; ledger lint rejects unknown authors.
agents:
  - key: capy-ai
    kind: agent
    owner: "${owner}"
    github_handles:
      - "capy-ai"
    scopes:
      - "${ledger}/**"
    added_at: "${now}"
`;
}

function resolveShardOwners(
  root: string,
  ledger: string,
  shards: string[],
  fallback: string | null,
): Map<string, string | null> {
  const owners = new Map<string, string | null>();
  for (const shard of shards) owners.set(shard, fallback);
  const index = join(root, ledger, "index.yaml");
  if (!existsSync(index)) return owners;
  try {
    const document = parseYaml(readFileSync(index, "utf8")) as {
      shards?: Array<{ name?: unknown; owner?: unknown }>;
      owners?: Array<{ role?: unknown; handle?: unknown }>;
    };
    const byRole = new Map<string, string>();
    for (const owner of document.owners ?? []) {
      if (typeof owner.role === "string" && typeof owner.handle === "string") byRole.set(owner.role, owner.handle);
    }
    for (const shard of document.shards ?? []) {
      if (typeof shard.name !== "string") continue;
      const role = typeof shard.owner === "string" ? shard.owner : `role:${shard.name}-owner`;
      owners.set(shard.name, byRole.get(role) ?? fallback);
    }
  } catch {
    // A broken index.yaml is ledger lint's and doctor's job; init must not guess.
  }
  return owners;
}

function firstOwner(owners: Map<string, string | null>): string | null {
  for (const owner of owners.values()) {
    if (owner !== null) return owner;
  }
  return null;
}

function codeownersHeader(): string {
  return "# Ledger shard owners. Generated by ratchet init --crew; doctor checks these lines.\n# A pull request touching a shard needs its owner's review.\n";
}

function codeownersLines(ledger: string, shards: string[], owners: Map<string, string | null>): string[] {
  return shards.map((shard) => `${ledger}/shards/${shard}.yaml @${owners.get(shard) ?? "ratchet-owner"}`);
}

function addCodeowners(
  plan: PlanItem[],
  root: string,
  ledger: string,
  shards: string[],
  owners: Map<string, string | null>,
): void {
  const path = ".github/CODEOWNERS";
  const lines = codeownersLines(ledger, shards, owners);
  const absolute = join(root, path);
  if (!existsSync(absolute)) {
    plan.push({ path, action: "create", managed: "managed", content: codeownersHeader() + lines.join("\n") + "\n", note: null });
    return;
  }
  const existing = readFileSync(absolute, "utf8");
  const present = new Set(existing.split("\n").map((line) => line.trim().split(/\s+/)[0]).filter(Boolean));
  const missing = lines.filter((line) => !present.has(line.split(/\s+/)[0] ?? ""));
  if (missing.length === 0) {
    plan.push({ path, action: "skip", managed: "managed", content: existing, note: "shard owner lines present" });
    return;
  }
  const content = existing.replace(/\s+$/, "") + "\n\n# ratchet: crew shard owners (appended by ratchet init --crew)\n" + missing.join("\n") + "\n";
  plan.push({ path, action: "append", managed: "managed", content, note: `added ${missing.length} shard owner line(s)` });
}

function addPullRequestTemplate(plan: PlanItem[], root: string): void {
  const absolute = join(root, PR_TEMPLATE_PATH);
  if (!existsSync(absolute)) {
    plan.push({ path: PR_TEMPLATE_PATH, action: "create", managed: "managed", content: PR_TEMPLATE, note: null });
    return;
  }
  const existing = readFileSync(absolute, "utf8");
  if (existing === PR_TEMPLATE) {
    plan.push({ path: PR_TEMPLATE_PATH, action: "skip", managed: "managed", content: PR_TEMPLATE, note: "identical" });
    return;
  }
  const missing = missingTemplateParts(existing);
  const merged = appendTemplateParts(existing);
  if (merged === null) {
    plan.push({ path: PR_TEMPLATE_PATH, action: "skip", managed: "managed", content: PR_TEMPLATE, note: "Reviewed-head and negative-space sections present" });
    return;
  }
  plan.push({
    path: PR_TEMPLATE_PATH,
    action: "append",
    managed: "managed",
    content: merged,
    note: `added ${missing.length} missing section(s)`,
  });
}

interface ReviewDecision {
  mode: ReviewMode;
  reason: string;
}

async function decideReviewMode(
  root: string,
  github: boolean,
  current: ReviewMode,
  repo: string,
): Promise<ReviewDecision> {
  if (existsSync(join(root, "ratchet.yaml"))) {
    return { mode: current, reason: "existing ratchet.yaml; review.mode unchanged" };
  }
  if (!github) {
    return { mode: current, reason: "init without --github; kept the template default" };
  }

  let token: string | null = null;
  try {
    token = resolveGitHubToken()?.token ?? null;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return { mode: "approval", reason: `could not read a GitHub token (${message}); kept approval as the safe default` };
  }
  if (token === null) {
    return {
      mode: "approval",
      reason: "could not read collaborators (no GitHub token); kept approval as the safe default",
    };
  }

  const count = await countWriteCollaborators(repo, token);
  if (typeof count !== "number") {
    return { mode: "approval", reason: `could not read collaborators (${count}); kept approval as the safe default` };
  }
  if (count > 1) {
    return { mode: "approval", reason: `${count} accounts have write access; approval requires a second person` };
  }
  if (count === 1) {
    return {
      mode: "self-signed",
      reason:
        "only 1 account has write access; approval would block every PR, so init chose self-signed. It checks the tree matches the head but does not prove a second person reviewed it. Add a writer, then set review.mode: approval.",
    };
  }
  return { mode: "approval", reason: "the collaborators API returned 0 accounts; kept approval as the safe default" };
}

async function countWriteCollaborators(repo: string, token: string): Promise<number | string> {
  try {
    const response = await fetch(`${GITHUB_API_BASE}/repos/${repo}/collaborators?affiliation=all&per_page=100`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": `ratchet/${VERSION}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return `HTTP ${response.status}`;
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return "malformed response";
    return body.filter((entry) => {
      const permissions = (entry as { permissions?: Record<string, boolean> }).permissions ?? {};
      return permissions.admin === true || permissions.maintain === true || permissions.push === true;
    }).length;
  } catch (caught) {
    return caught instanceof Error ? caught.message : "network error";
  }
}

interface ActionCounts {
  create: number;
  skip: number;
  append: number;
  overwrite: number;
  conflict: number;
}

function countActions(plan: PlanItem[]): ActionCounts {
  const counts: ActionCounts = { create: 0, skip: 0, append: 0, overwrite: 0, conflict: 0 };
  for (const item of plan) counts[item.action] += 1;
  return counts;
}

function summaryLine(dryRun: boolean, counts: ActionCounts, plan: PlanItem[]): string {
  const changed = counts.create + counts.append + counts.overwrite;
  if (changed === 0) {
    return `Everything is up to date (${counts.skip} file(s) unchanged).`;
  }
  const overwritten = plan.filter((item) => item.action === "overwrite").map((item) => item.path);
  const extras = [
    counts.append > 0 ? `appended ${counts.append}` : null,
    counts.overwrite > 0
      ? `overwritten ${counts.overwrite}${overwritten.length > 0 ? ` (${overwritten.join(", ")})` : ""}`
      : null,
  ].filter((item): item is string => item !== null);
  const tail = extras.length > 0 ? `, ${extras.join(", ")}` : "";
  return dryRun
    ? `Would create ${counts.create} file(s), skip ${counts.skip}${tail}.`
    : `Created ${counts.create} file(s), skipped ${counts.skip}${tail}.`;
}

function planData(
  repo: string,
  command: InitCommand,
  ledger: string,
  plan: PlanItem[],
  counts: ActionCounts,
  configError: string | null,
  review: ReviewDecision,
): Record<string, unknown> {
  return {
    repo,
    review_mode: review.mode,
    review_reason: review.reason,
    preset: command.preset,
    github: command.github || command.crew,
    crew: command.crew,
    ledger_dir: ledger,
    applied: !command.dryRun,
    plan: plan.map(({ path, action, managed, note }) => ({ path, action, managed, note })),
    created: plan.filter((item) => item.action === "create").map((item) => item.path),
    skipped: plan.filter((item) => item.action === "skip").map((item) => item.path),
    appended: plan.filter((item) => item.action === "append").map((item) => item.path),
    overwritten: plan.filter((item) => item.action === "overwrite").map((item) => item.path),
    conflicts: plan.filter((item) => item.action === "conflict").map((item) => item.path),
    counts,
    config_error: configError,
  };
}

function humanNextSteps(command: InitCommand, ledger: string): string[] {
  return ["Next 3 steps:", ...nextSteps(command, ledger).map((step, index) => `  ${index + 1}. ${step}`)];
}

function nextSteps(command: InitCommand, ledger: string): string[] {
  if (!command.github) {
    return [
      `git add ratchet.yaml ${ledger} && git commit -m "chore: initialize the Ratchet ledger"`,
      "ratchet ledger lint",
      "ratchet gate verify --sha <latest full 40-character SHA on main>",
    ];
  }
  return [
    `git add .github ratchet.yaml ${ledger} && git commit -m "chore: adopt Ratchet"`,
    "git push",
    "ratchet doctor",
  ];
}

function resolveHandle(originRepo: string | null, explicitRepo: string | null): string | null {
  const gh = detectHandle();
  if (gh !== null) return gh;
  for (const candidate of [originRepo, explicitRepo]) {
    const owner = candidate?.split("/")[0];
    if (owner !== undefined && HANDLE.test(owner)) return owner;
  }
  return null;
}

const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

function detectHandle(): string | null {
  const result = spawnSync(["gh", "api", "user", "--jq", ".login"], { timeout: 4000 });
  if (result.exitCode !== 0) return null;
  const handle = result.stdout.toString().trim();
  return handle.length > 0 ? handle : null;
}

function indexYaml(repo: string, shards: string[], handle: string, now: string): string {
  const shardLines = shards
    .map(
      (shard) =>
        `  - name: ${shard}\n    path: shards/${shard}.yaml\n    owner: role:${shard}-owner`,
    )
    .join("\n");
  const ownerLines = shards
    .map((shard) => `  - role: role:${shard}-owner\n    handle: "${handle}"`)
    .join("\n");
  return `schema_version: 1
repo: ${repo}
updated_at: "${now}"
shards:
${shardLines}
owners:
${ownerLines}
`;
}

function shardYaml(shard: string, now: string): string {
  return `schema_version: 1
shard: ${shard}
updated_at: "${now}"
entries: []
`;
}

function watermarksYaml(repo: string, now: string): string {
  return `schema_version: 1
repo: ${repo}
updated_at: "${now}"
last_tick_id: null
reviewed_through: {}
history_rewritten: []
`;
}

function ledgerReadme(): string {
  return `# Ledger policy

**账本不是工作队列。** 它记录已经发生的事、证据和规则，不记录谁在做什么、什么时候到期、
优先级。没有 assignee、due date、priority、评论线程。

## 文件

- \`index.yaml\`：分片与 owner 角色。
- \`shards/<name>.yaml\`：每个分片一个文件，只放 active 条目。
- \`rules.yaml\` / \`guards.yaml\`：晋升后的规则与守卫登记。
- \`state/watermarks.yaml\`：每源 reviewed-through。
- \`state/audit.jsonl\`：只追加的审计事件。
- \`ticks/\` / \`archive/\` / \`audit/\`：tick 报告、墓碑、季度审计。

## 条目

字段、计数法与预算以 Ratchet 仓库的 docs/data-model.md 为准：
https://github.com/2982136527/ratchet/blob/main/docs/data-model.md

最小约束：

- ID 为 \`L-<shard>-<4 位序号>\`，全局唯一、永不复用。
- 一条 active entry 一个 \`class_key\`；同类新事件用 \`observe\` 追加证据。
- \`seen\` 与 \`open_since\` 互斥；持续未修不算复发。
- 无证据不入账；\`why\` 必须写具体代价。
- 状态只有 \`candidate\` / \`promoted\` / \`retired\`。
- 退役是移动，不是删除；保留墓碑与 \`replaced_by\`。

预算：分片 <=150 行、<=40 条、<=8KB；超限 exit 4，不提高预算。

## 晋升

3 个独立日期，或 1 个 S1 + 1 条证据；有机械或人肉检查；\`reviewed_by\` 必须是第二个人。
规则写进 \`rules.yaml\`，守卫写进 \`guards.yaml\`。
`;
}
