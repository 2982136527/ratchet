import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  configPath,
  defaultConfig,
  serializeConfig,
  type RatchetConfig,
} from "../../config";
import {
  defaultRemoteBranch,
  detectGitHubRepo,
  findGitRoot,
} from "../../config/git";
import type { CommandResult, GlobalOptions } from "../types";
import { error, result } from "../output";
import type { Command } from "../args";

type InitCommand = Extract<Command, { kind: "init" }>;

interface PlanItem {
  path: string;
  action: "create" | "skip";
  managed: "once" | "data";
  content: string;
}

export function runInit(
  command: InitCommand,
  global: GlobalOptions,
): CommandResult {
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

  const repo = global.repo ?? detectGitHubRepo(root);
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

  const handle = command.ownerHandle ?? detectHandle();
  if (handle === null || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(handle)) {
    return result("init", 3, "cannot determine owner handle", { root, repo }, [
      error(
        "init.owner_handle",
        "cannot determine a human GitHub handle for index.yaml",
        "Promotion needs a human reviewer who is not the author; a bot or missing handle makes that check impossible.",
        "`gh api user --jq .login`, or the --owner-handle option.",
        "Pass `--owner-handle <github-login>` or authenticate gh, then rerun `ratchet init`.",
        "gh api user --jq .login",
      ),
    ]);
  }

  const branch = defaultRemoteBranch(root) ?? "main";
  const config = defaultConfig(repo, branch, command.ledgerDir);
  const ledger = command.ledgerDir;
  const now = "2026-12-11T00:00:00Z";
  const plan: PlanItem[] = [];

  addOnce(plan, root, "ratchet.yaml", serializeConfig(config));
  addOnce(plan, root, join(ledger, "index.yaml"), indexYaml(repo, command.shards, handle, now));
  for (const shard of command.shards) {
    addOnce(plan, root, join(ledger, "shards", `${shard}.yaml`), shardYaml(shard, now), "data");
  }
  addOnce(plan, root, join(ledger, "rules.yaml"), `schema_version: 1\nupdated_at: "${now}"\nrules: []\n`, "data");
  addOnce(plan, root, join(ledger, "guards.yaml"), `schema_version: 1\nupdated_at: "${now}"\nguards: []\n`, "data");
  addOnce(plan, root, join(ledger, "state", "watermarks.yaml"), watermarksYaml(repo, now), "data");
  addOnce(plan, root, join(ledger, "state", "seen-events.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "audit.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "rule-hits.jsonl"), "", "data");
  addOnce(plan, root, join(ledger, "state", "break-glass.yaml"), `schema_version: 1\nupdated_at: "${now}"\nrecords: []\n`, "data");
  addOnce(plan, root, join(ledger, "README.md"), ledgerReadme());

  if (!command.dryRun) {
    mkdirSync(join(root, ledger, "ticks"), { recursive: true });
    mkdirSync(join(root, ledger, "archive"), { recursive: true });
    mkdirSync(join(root, ledger, "audit"), { recursive: true });
    for (const item of plan) {
      if (item.action !== "create") continue;
      const absolute = join(root, item.path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, item.content, "utf8");
    }
  }

  const created = plan.filter((item) => item.action === "create").length;
  const skipped = plan.length - created;
  const human = [
    `Ratchet init · ${repo} · preset=${command.preset}${command.dryRun ? " · dry-run" : ""}`,
    "",
    "PLAN",
    ...plan.map((item) => `  ${item.action.padEnd(6)} ${item.path}`),
    "",
    "Next 3 steps:",
    `  1. Commit ratchet.yaml and ${ledger}/.`,
    "  2. Review docs/prd-v0.1.md and wire the gates described in docs/gates.md.",
    "  3. ratchet gate verify --sha <latest full 40-character SHA on main>",
  ];
  if (command.preset === "standard") {
    human.push(
      "",
      "Note: the standard preset's workflows and PR template are not generated by the bootstrap.",
    );
  }

  return result(
    "init",
    0,
    command.dryRun
      ? `Would create ${created} file(s), skip ${skipped}.`
      : created === 0
        ? `Everything is up to date (${skipped} file(s) unchanged).`
        : `Created ${created} file(s), skipped ${skipped}.`,
    {
      repo,
      preset: command.preset,
      ledger_dir: ledger,
      applied: !command.dryRun,
      plan: plan.map(({ path, action, managed }) => ({ path, action, managed })),
      note:
        command.preset === "standard"
          ? "Standard workflows and PR template are not generated by the bootstrap."
          : null,
    },
    [],
    [
      "ratchet gate verify --sha <latest full 40-character SHA on main>",
      `read ${ledger}/README.md`,
    ],
    human,
  );
}

function addOnce(plan: PlanItem[], root: string, path: string, content: string, managed: "once" | "data" = "once"): void {
  const action = existsSync(join(root, path)) ? "skip" : "create";
  plan.push({ path, action, managed, content });
}

function detectHandle(): string | null {
  const result = Bun.spawnSync({
    cmd: ["gh", "api", "user", "--jq", ".login"],
    stdout: "pipe",
    stderr: "pipe",
  });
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
