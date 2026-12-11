import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli", "index.ts");
const repoRoot = join(import.meta.dir, "..");
const tempDirs: string[] = [];

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, RATCHET_USER: "alice", NO_COLOR: "1", RATCHET_NO_KEYRING: "1", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function tempRepo(prefix = "ratchet-studio-"): string {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(repo);
  const init = Bun.spawnSync({ cmd: ["git", "init", "-q", "-b", "main"], cwd: repo });
  if (init.exitCode !== 0) throw new Error("git init failed");
  Bun.spawnSync({ cmd: ["git", "config", "user.email", "test@example.com"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "config", "user.name", "tester"], cwd: repo });
  return repo;
}

function commit(repo: string, message = "checkpoint"): void {
  Bun.spawnSync({ cmd: ["git", "add", "-A"], cwd: repo });
  Bun.spawnSync({ cmd: ["git", "commit", "-qm", message], cwd: repo });
}

function initLedger(): string {
  const repo = tempRepo();
  const init = run(["init", "--dir", repo, "--repo", "acme/app", "--owner-handle", "alice", "--shards", "release,process"], repo);
  expect(init.exitCode).toBe(0);
  commit(repo, "init");
  return repo;
}

function addEntry(
  repo: string,
  options: { classKey: string; severity?: string; dates?: number; statement?: string },
): string {
  const dates = options.dates ?? 1;
  const evidence = Array.from({ length: dates }, (_, index) => {
    const day = String(2 + index).padStart(2, "0");
    return `  - {type: pr, repo: acme/app, number: ${100 + index}, observed_at: "2026-11-${day}T12:00:00Z"}`;
  }).join("\n");
  const body = join(tmpdir(), `studio-entry-${process.pid}-${options.classKey}.yaml`);
  writeFileSync(
    body,
    `statement: ${options.statement ?? "Studio renders the ledger without inventing numbers."}
why: A page that disagrees with the CLI makes 2 sources of truth and hides 1 lie; rollback took 20 minutes.
kind: seen
class_key: ${options.classKey}
shard: release
severity: ${options.severity ?? "S2"}
evidence:
${evidence}
`,
  );
  const added = run(["ledger", "add", "--from", body, "--by", "alice", "--allow-dirty"], repo);
  expect(added.exitCode).toBe(0);
  const shard = readFileSync(join(repo, "docs/ledger/shards/release.yaml"), "utf8");
  const ids = [...shard.matchAll(/^ {2}- id: (.+)$/gm)].map((match) => match[1] as string);
  const id = ids.at(-1);
  expect(id).toBeDefined();
  return id as string;
}

function promote(repo: string, id: string, reviewer: string): void {
  commit(repo, "candidate before promote");
  const promoted = run(
    [
      "ledger", "promote", id,
      "--reviewed-by", reviewer,
      "--scope", "src/**",
      "--mechanizable", "false",
      "--reason-code", "JUDGMENT",
      "--manual-question", "Does the page agree with the CLI?",
      "--manual-where", "src/studio/**",
      "--pr", "acme/app#123",
    ],
    repo,
  );
  expect(promoted.exitCode).toBe(0);
}

function build(repo: string, out = "docs/studio") {
  return run(["studio", "build", "--out", out], repo);
}

function readSnapshot(repo: string, out = "docs/studio") {
  return JSON.parse(readFileSync(join(repo, out, "ledger.json"), "utf8")) as Record<string, any>;
}

function writeTickReport(repo: string): void {
  const dir = join(repo, "docs/ticks");
  Bun.spawnSync({ cmd: ["mkdir", "-p", dir] });
  const report = {
    schema_version: 1,
    tick_id: "T-acme_app-20261201T0000Z",
    repo: "acme/app",
    status: "complete",
    window: { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z", manual: false },
    watermarks: { prs: { before: "1", after: "2" } },
    scanners: [{ id: "S1", version: "0.2.0" }],
    stats: {
      merged_prs: 2,
      classified_prs: 2,
      excluded_prs: 0,
      findings: 1,
      new_candidates: 1,
      updated_entries: 0,
      promotions_proposed: 0,
      skipped_candidates: 1,
      api_calls: 7,
    },
    coverage: 1,
    classifications: [],
    findings: [],
    skipped: [
      {
        signal: "S2",
        class_key: "studio-skip",
        entry_id: null,
        proposal: "new_candidate",
        violations: [{ code: "promotion.rules_over_budget", message: "rules.yaml is over budget" }],
      },
    ],
    errors: [],
    cost: { model: null, tokens_in: 0, tokens_out: 0, usd: 0, api_calls: 7 },
  };
  writeFileSync(join(dir, `${report.tick_id}.json`), `${JSON.stringify(report, null, 2)}\n`);
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("studio numbers equal ledger audit --json and ledger lint --json", () => {
  const repo = initLedger();
  const selfId = addEntry(repo, { classKey: "studio-self", severity: "S1" });
  addEntry(repo, { classKey: "studio-three-dates", dates: 3 });
  promote(repo, selfId, "alice");
  writeTickReport(repo);
  commit(repo, "fixture ledger");

  const built = build(repo);
  expect(built.exitCode).toBe(0);
  const snapshot = readSnapshot(repo);

  const audit = JSON.parse(run(["audit", "--offline", "--json"], repo).stdout.toString()) as {
    data: { metrics: Array<Record<string, unknown>> };
  };
  const projection = (metrics: Array<Record<string, unknown>>) =>
    metrics.map((metric) => ({
      id: metric.id,
      value: metric.value,
      unit: metric.unit,
      numerator: metric.numerator,
      denominator: metric.denominator,
      status: metric.status,
    }));
  expect(projection(snapshot.audit.metrics)).toEqual(projection(audit.data.metrics));

  const lint = JSON.parse(run(["ledger", "lint", "--json"], repo).stdout.toString()) as {
    data: { entries: number; archived: number; shards: number; rules: number; guards: number; legacy_ids: number; violations: Array<{ code: string; severity: string }> };
  };
  expect(snapshot.counts.entries).toBe(lint.data.entries);
  expect(snapshot.counts.archived).toBe(lint.data.archived);
  expect(snapshot.counts.shards).toBe(lint.data.shards);
  expect(snapshot.counts.rules).toBe(lint.data.rules);
  expect(snapshot.counts.guards).toBe(lint.data.guards);
  expect(snapshot.counts.legacy_ids).toBe(lint.data.legacy_ids);
  expect(snapshot.violations.map((item: { code: string; severity: string }) => ({ code: item.code, severity: item.severity }))).toEqual(
    lint.data.violations.map((item) => ({ code: item.code, severity: item.severity })),
  );

  const html = readFileSync(join(repo, "docs/studio/index.html"), "utf8");
  expect(html).toContain(`Entries: ${lint.data.entries}`);
  expect(html).toContain(`Candidates: 1`);
  for (const metric of audit.data.metrics as Array<{ unit: string; value: number | null }>) {
    if (metric.unit === "ratio" && metric.value !== null) {
      expect(html).toContain(`${(metric.value * 100).toFixed(1)}%`);
    }
  }
});

test("two builds of the same tree are byte-identical", () => {
  const repo = initLedger();
  addEntry(repo, { classKey: "studio-deterministic", dates: 3 });
  commit(repo, "fixture");
  expect(build(repo, "docs/studio-a").exitCode).toBe(0);
  expect(build(repo, "docs/studio-b").exitCode).toBe(0);
  const first = readFileSync(join(repo, "docs/studio-a/index.html"));
  const second = readFileSync(join(repo, "docs/studio-b/index.html"));
  expect(Buffer.compare(first, second)).toBe(0);
  expect(readFileSync(join(repo, "docs/studio-a/ledger.json"), "utf8")).toBe(
    readFileSync(join(repo, "docs/studio-b/ledger.json"), "utf8"),
  );
});

test("the generated page has no network fetch targets and only anchor links out", () => {
  const repo = initLedger();
  addEntry(repo, { classKey: "studio-offline", severity: "S1" });
  commit(repo, "fixture");
  expect(build(repo).exitCode).toBe(0);
  const html = readFileSync(join(repo, "docs/studio/index.html"), "utf8");
  for (const forbidden of ["fetch(", "XMLHttpRequest", "<script src", "<link ", "@import", "url(http", "srcset="]) {
    expect(html).not.toContain(forbidden);
  }
  for (const match of html.matchAll(/https?:\/\//g)) {
    const before = html.slice(Math.max(0, (match.index ?? 0) - 160), match.index ?? 0);
    expect(/<a\s[^>]*href="[^"]*$/.test(before)).toBe(true);
  }
});

test("a self-recorded review renders amber, and the summary counts what lacks a second party", () => {
  const repo = initLedger();
  const id = addEntry(repo, { classKey: "studio-honest", severity: "S1" });
  promote(repo, id, "alice");
  commit(repo, "fixture");
  expect(build(repo).exitCode).toBe(0);
  const html = readFileSync(join(repo, "docs/studio/index.html"), "utf8");
  expect(html).toContain('class="chip warn">self-recorded');
  expect(html).toContain("1 of 1 entries have no second-party review (1 self-recorded, 0 agent-reviewed).");
  expect(html.toLowerCase()).not.toContain("approved");
});

test("a malformed ledger still renders its findings and exits non-zero", () => {
  const repo = initLedger();
  writeFileSync(join(repo, "docs/ledger/shards/release.yaml"), "schema_version: 1\nshard: release\nentries:\n  - id: [broken\n");
  commit(repo, "broken shard");
  const built = build(repo);
  expect(built.exitCode).toBe(4);
  const html = readFileSync(join(repo, "docs/studio/index.html"), "utf8");
  expect(html).toContain("Ratchet Studio");
  expect(html).toContain("schema.invalid");
  expect(html).toContain("Lint findings");
});

test("studio serve binds 127.0.0.1, serves the same page, and writes nothing", async () => {
  const repo = initLedger();
  addEntry(repo, { classKey: "studio-serve", severity: "S1" });
  commit(repo, "fixture");
  const proc = Bun.spawn({
    cmd: [process.execPath, cli, "studio", "serve", "--port", "0"],
    cwd: repo,
    env: { ...process.env, NO_COLOR: "1", RATCHET_NO_KEYRING: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let url: string | null = null;
    const deadline = Date.now() + 15_000;
    while (url === null && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value);
      const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match !== null) url = match[0];
    }
    expect(url).not.toBeNull();
    const response = await fetch(url as string);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Ratchet Studio");
    expect(html).toContain("Entries: 1");
    const snapshotResponse = await fetch(`${url as string}ledger.json`);
    const served = (await snapshotResponse.json()) as { counts: { entries: number } };
    expect(served.counts.entries).toBe(1);
    const status = Bun.spawnSync({ cmd: ["git", "status", "--porcelain"], cwd: repo, stdout: "pipe" });
    expect(status.stdout.toString().trim()).toBe("");
  } finally {
    proc.kill();
    await proc.exited;
  }
});

test("the committed studio artifacts stay under the 300 KB budget", () => {
  const html = readFileSync(join(repoRoot, "docs/studio/index.html"));
  const json = readFileSync(join(repoRoot, "docs/studio/ledger.json"));
  expect(html.length + json.length).toBeLessThan(300 * 1024);
});

test("the committed studio page in this repository matches a fresh build", () => {
  const committed = readFileSync(join(repoRoot, "docs/studio/index.html"));
  const out = join(repoRoot, "docs/studio/.drift-check");
  try {
    const built = run(["studio", "build", "--out", "docs/studio/.drift-check"], repoRoot);
    expect(built.exitCode).toBe(0);
    expect(Buffer.compare(committed, readFileSync(join(out, "index.html")))).toBe(0);
    expect(readFileSync(join(repoRoot, "docs/studio/ledger.json"), "utf8")).toBe(
      readFileSync(join(out, "ledger.json"), "utf8"),
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
