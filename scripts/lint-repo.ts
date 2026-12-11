import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { runGit } from "../src/config/git";
import { loadConfig, type RatchetConfig } from "../src/config";
import { parseYaml } from "../src/config/yaml";
import { entryIdForm } from "../src/ledger/ids";

const root = resolve(import.meta.dir, "..");
const failures: string[] = [];
const skip = new Set([".git", "node_modules", "dist"]);

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function lineCount(text: string): number {
  return text.replace(/\n$/, "").split("\n").length;
}

function check(name: string, run: () => string | void): void {
  try {
    const detail = run();
    console.log(`ok   ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    failures.push(`${name}: ${message}`);
    console.error(`FAIL ${name} — ${message}`);
  }
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function validEntryId(id: string, shard: string): boolean {
  return entryIdForm(id, shard) !== null;
}

function walk(path: string): string[] {
  const absolute = join(root, path);
  if (!existsSync(absolute)) return [];
  const entries = readdirSync(absolute, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const child = join(path, entry.name);
    if (entry.isDirectory()) files.push(...walk(child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function yaml(path: string): unknown {
  return parseYaml(read(path));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  expect(isRecord(value), `${path} must be an object`);
  return value as Record<string, unknown>;
}

function asArray(value: unknown, path: string): unknown[] {
  expect(Array.isArray(value), `${path} must be an array`);
  return value as unknown[];
}

function asString(value: unknown, path: string): string {
  expect(typeof value === "string" && value.length > 0, `${path} must be a non-empty string`);
  return value as string;
}

function asNumber(value: unknown, path: string): number {
  expect(typeof value === "number" && Number.isFinite(value), `${path} must be a number`);
  return value as number;
}

check("AGENTS.md is a router, not a rulebook", () => {
  const text = read("AGENTS.md");
  const lines = lineCount(text);
  expect(lines < 200, `AGENTS.md has ${lines} lines; budget is <200`);
  const atImports = text
    .split("\n")
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /^\s*@[A-Za-z0-9._/-]+/.test(line));
  expect(
    atImports.length === 0,
    `at-import found on line(s) ${atImports.map(({ index }) => index + 1).join(", ")}`,
  );
  return `${lines} lines, no at-import`;
});

let config: RatchetConfig;

check("ratchet.yaml parses and keeps tick deterministic", () => {
  config = loadConfig(root);
  expect(config.ledger.dir === "docs/ledger", `ledger.dir must be docs/ledger (got ${config.ledger.dir})`);
  expect(config.tick.signals.join(",") === "S1,S2,S3,S4", `tick.signals must be S1-S4 (got ${config.tick.signals.join(",")})`);
  expect(config.repo === "2982136527/ratchet", `repo must be 2982136527/ratchet (got ${config.repo})`);
  return `${config.repo}, ledger=${config.ledger.dir}, signals=${config.tick.signals.join("")}`;
});

check("ledger files exist and stay within budget", () => {
  const ledgerDir = config.ledger.dir;
  const required = [
    "README.md",
    "index.yaml",
    "rules.yaml",
    "guards.yaml",
    "state/watermarks.yaml",
    "state/seen-events.jsonl",
    "state/audit.jsonl",
    "state/rule-hits.jsonl",
    "state/break-glass.yaml",
  ];
  for (const file of required) {
    expect(existsSync(join(root, ledgerDir, file)), `${ledgerDir}/${file} is missing`);
  }
  const shardDir = join(root, ledgerDir, "shards");
  const shards = readdirSync(shardDir).filter((name) => name.endsWith(".yaml"));
  expect(shards.length >= 3, `expected at least 3 shards, found ${shards.length}`);
  for (const shard of shards) {
    const path = join(ledgerDir, "shards", shard);
    const text = read(path);
    expect(
      lineCount(text) <= config.ledger.budget.shard_max_lines,
      `${path} has ${lineCount(text)} lines; budget is ${config.ledger.budget.shard_max_lines}`,
    );
    expect(
      Buffer.byteLength(text, "utf8") <= config.ledger.budget.shard_max_bytes,
      `${path} is over ${config.ledger.budget.shard_max_bytes} bytes`,
    );
  }
  return `${shards.length} shards, max ${config.ledger.budget.shard_max_lines} lines`;
});

check("ledger ids accept legacy and content forms", () => {
  expect(validEntryId("L-release-0001", "release"), "legacy id rejected");
  expect(validEntryId("L-release-222064b1aa1f", "release/history"), "namespaced content id rejected");
  expect(validEntryId("L-release-222064b1aa1f", "release"), "non-namespaced content id rejected");
  expect(!validEntryId("L-verification-222064b1aa1f", "release/history"), "content id with the wrong prefix accepted");
  return "legacy + content, prefix checked";
});

check("ledger entries satisfy the v0.1 schema", () => {
  const ledgerDir = config.ledger.dir;
  const index = asRecord(yaml(join(ledgerDir, "index.yaml")), "index.yaml");
  expect(index.schema_version === 1, "index.yaml schema_version must be 1");
  expect(index.repo === config.repo, "index.yaml repo must match ratchet.yaml");
  const shardIndex = asArray(index.shards, "index.yaml shards").map((item, i) => {
    const shard = asRecord(item, `index.yaml shards[${i}]`);
    return {
      name: asString(shard.name, `index.yaml shards[${i}].name`),
      path: asString(shard.path, `index.yaml shards[${i}].path`),
      owner: asString(shard.owner, `index.yaml shards[${i}].owner`),
    };
  });
  expect(shardIndex.length >= 3, `expected at least 3 indexed shards, found ${shardIndex.length}`);
  const owners = asArray(index.owners, "index.yaml owners").map((item, i) => {
    const owner = asRecord(item, `index.yaml owners[${i}]`);
    return {
      role: asString(owner.role, `index.yaml owners[${i}].role`),
      handle: asString(owner.handle, `index.yaml owners[${i}].handle`),
    };
  });
  const roles = new Set(owners.map((owner) => owner.role));
  for (const shard of shardIndex) {
    expect(roles.has(shard.owner), `${shard.name} owner ${shard.owner} is not in owners[]`);
  }

  const ids = new Set<string>();
  const classKeys = new Set<string>();
  let total = 0;
  for (const shard of shardIndex) {
    const file = join(ledgerDir, shard.path);
    expect(existsSync(join(root, file)), `${file} does not exist`);
    const document = asRecord(yaml(file), file);
    expect(document.schema_version === 1, `${file} schema_version must be 1`);
    expect(document.shard === shard.name, `${file} shard must be ${shard.name}`);
    const entries = asArray(document.entries, `${file} entries`);
    for (const raw of entries) {
      const entry = asRecord(raw, `${file} entry`);
      const id = asString(entry.id, `${file} entry.id`);
      expect(validEntryId(id, shard.name), `${id}: id must match L-<prefix>-<4 digits> or L-<prefix>-<12 hex>`);
      expect(!ids.has(id), `${id}: duplicate id`);
      ids.add(id);

      const statement = asString(entry.statement, `${id}.statement`);
      expect(statement.length <= 200, `${id}: statement is ${statement.length} chars (max 200)`);
      const why = asString(entry.why, `${id}.why`);
      expect(why.length >= 30, `${id}: why must be at least 30 characters`);
      expect(/(\d|#|https?:\/\/|用户|发布|数据|回滚|崩溃|资损)/.test(why), `${id}: why has no cost marker`);

      const kind = asString(entry.kind, `${id}.kind`);
      expect(kind === "seen" || kind === "open_since", `${id}: kind must be seen or open_since`);
      const classKey = asString(entry.class_key, `${id}.class_key`);
      expect(/^[a-z][a-z0-9-]{2,63}$/.test(classKey), `${id}: invalid class_key`);
      expect(!classKeys.has(classKey), `${id}: duplicate class_key ${classKey}`);
      classKeys.add(classKey);

      const severity = asString(entry.severity, `${id}.severity`);
      expect(["S1", "S2", "S3"].includes(severity), `${id}: invalid severity ${severity}`);
      expect(entry.shard === shard.name, `${id}: shard must be ${shard.name}`);
      expect(entry.state === "candidate" || entry.state === "promoted", `${id}: shards may only hold candidate/promoted entries`);
      expect(roles.has(asString(entry.owner, `${id}.owner`)), `${id}: owner is not in owners[]`);
      expect(asString(entry.created_by, `${id}.created_by`) !== "bot:", `${id}: created_by must be a human handle`);
      expect(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(asString(entry.created_by, `${id}.created_by`)), `${id}: created_by is not a GitHub handle`);

      const evidence = asArray(entry.evidence, `${id}.evidence`);
      expect(evidence.length >= 1, `${id}: evidence is empty`);
      expect(evidence.length <= config.ledger.budget.evidence_max, `${id}: too many evidence items`);
      const observedDates = new Set<string>();
      let lastEvidence = "";
      for (const rawEvidence of evidence) {
        const item = asRecord(rawEvidence, `${id}.evidence[]`);
        const type = asString(item.type, `${id}.evidence.type`);
        expect(["commit", "pr", "issue", "release", "check_run"].includes(type), `${id}: invalid evidence type ${type}`);
        asString(item.repo, `${id}.evidence.repo`);
        const observedAt = asString(item.observed_at, `${id}.evidence.observed_at`);
        expect(!Number.isNaN(Date.parse(observedAt)), `${id}: invalid observed_at ${observedAt}`);
        observedDates.add(observedAt.slice(0, 10));
        if (observedAt > lastEvidence) lastEvidence = observedAt;
        if (type === "commit") {
          expect(/^[0-9a-f]{40}$/.test(asString(item.sha, `${id}.evidence.sha`)), `${id}: commit sha must be 40 hex`);
        }
        if (type === "pr" || type === "issue") {
          expect(typeof item.number === "number", `${id}: ${type} evidence needs number`);
        }
        if (type === "release") asString(item.tag, `${id}.evidence.tag`);
        if (type === "check_run") asString(item.run_id, `${id}.evidence.run_id`);
      }

      if (kind === "seen") {
        const dates = asArray(entry.dates, `${id}.dates`).map((date) => asString(date, `${id}.dates[]`));
        expect(dates.length >= 1, `${id}: seen needs at least one date`);
        expect(new Set(dates).size === dates.length, `${id}: dates contain duplicates`);
        expect([...dates].sort().join(",") === dates.join(","), `${id}: dates are not sorted`);
        for (const date of dates) expect(observedDates.has(date), `${id}: date ${date} has no evidence`);
        expect(entry.since == null, `${id}: seen must not have since`);
        expect(entry.last_verified == null, `${id}: seen must not have last_verified`);
      } else {
        asString(entry.since, `${id}.since`);
        asString(entry.last_verified, `${id}.last_verified`);
        const dates = entry.dates;
        expect(dates == null || (Array.isArray(dates) && dates.length === 0), `${id}: open_since must not have dates`);
      }

      expect(asString(entry.last_evidence_at, `${id}.last_evidence_at`) === lastEvidence, `${id}: last_evidence_at must equal the latest evidence`);
      expect(typeof entry.version === "number" && Number.isInteger(entry.version) && entry.version >= 1, `${id}: version must be >=1`);
      expect(!Number.isNaN(Date.parse(asString(entry.created_at, `${id}.created_at`))), `${id}: invalid created_at`);
      expect(!Number.isNaN(Date.parse(asString(entry.updated_at, `${id}.updated_at`))), `${id}: invalid updated_at`);

      if (entry.state === "promoted") {
        const promoted = asRecord(entry.promoted, `${id}.promoted`);
        for (const field of ["rule_id", "at", "by", "review_basis"]) {
          asString(promoted[field], `${id}.promoted.${field}`);
        }
        const basis = asString(promoted.review_basis, `${id}.promoted.review_basis`);
        if (basis === "second-party") {
          asString(promoted.reviewed_by, `${id}.promoted.reviewed_by`);
          expect(promoted.reviewed_by !== promoted.by, `${id}: a second-party promotion needs a different reviewer`);
          expect(promoted.verified_by == null, `${id}: a second-party promotion must not carry verified_by`);
        } else if (basis === "agent") {
          asString(promoted.verified_by, `${id}.promoted.verified_by`);
          expect(promoted.reviewed_by == null, `${id}: an agent promotion must not claim reviewed_by`);
        } else {
          expect(basis === "self", `${id}: review_basis must be second-party, agent, or self`);
          expect(promoted.reviewed_by == null, `${id}: a self promotion must not claim reviewed_by`);
          expect(promoted.verified_by == null, `${id}: a self promotion must not carry verified_by`);
        }
      }
      total += 1;
    }
  }
  expect(total >= 10, `found ${total} entries; backfill requires at least 10`);
  return `${total} entries across ${shardIndex.length} shards, ${classKeys.size} class keys`;
});

check("rules, guards, and state files parse", () => {
  const ledgerDir = config.ledger.dir;
  const rules = asRecord(yaml(join(ledgerDir, "rules.yaml")), "rules.yaml");
  expect(rules.schema_version === 1, "rules.yaml schema_version must be 1");
  asArray(rules.rules, "rules.yaml rules");
  const guards = asRecord(yaml(join(ledgerDir, "guards.yaml")), "guards.yaml");
  expect(guards.schema_version === 1, "guards.yaml schema_version must be 1");
  asArray(guards.guards, "guards.yaml guards");
  const watermarks = asRecord(yaml(join(ledgerDir, "state/watermarks.yaml")), "watermarks.yaml");
  expect(watermarks.schema_version === 1, "watermarks.yaml schema_version must be 1");
  asRecord(watermarks.reviewed_through, "watermarks.yaml reviewed_through");
  const breakGlass = asRecord(yaml(join(ledgerDir, "state/break-glass.yaml")), "break-glass.yaml");
  asArray(breakGlass.records, "break-glass.yaml records");
  for (const file of ["state/seen-events.jsonl", "state/audit.jsonl", "state/rule-hits.jsonl"]) {
    const text = read(join(ledgerDir, file));
    for (const line of text.split("\n").filter(Boolean)) {
      expect(isRecord(JSON.parse(line)), `${file}: every line must be a JSON object`);
    }
  }
  return "rules/guards/watermarks/break-glass/jsonl";
});

check("code standards has 10-15 rules, each with an incident class", () => {
  const text = read("docs/code-standards.md");
  const headings = [...text.matchAll(/^## (R\d+)\. .*$/gm)];
  expect(headings.length >= 10 && headings.length <= 15, `found ${headings.length} rules; expected 10-15`);
  for (let index = 0; index < headings.length; index += 1) {
    const start = headings[index]?.index ?? 0;
    const end = headings[index + 1]?.index ?? text.length;
    expect(text.slice(start, end).includes("**防的事故.**"), `${headings[index]?.[1]} has no 防的事故 section`);
  }
  return `${headings.length} rules`;
});

check("pull request template carries the reviewed-head and negative space", () => {
  const text = read(".github/pull_request_template.md");
  for (const token of ["Reviewed-head", "## Ran", "## Broke manually", "## Not tried"]) {
    expect(text.includes(token), `missing ${token}`);
  }
  return "Reviewed-head + Ran/Broke manually/Not tried";
});

check("README pair is present and structurally aligned", () => {
  const en = read("README.md");
  const zh = read("README.zh-CN.md");
  expect(en.includes("README.zh-CN.md"), "README.md does not link to README.zh-CN.md");
  expect(zh.includes("README.md"), "README.zh-CN.md does not link to README.md");
  const enSections = [...en.matchAll(/^## /gm)].length;
  const zhSections = [...zh.matchAll(/^## /gm)].length;
  expect(enSections >= 8, `README.md has ${enSections} sections; expected >=8`);
  expect(enSections === zhSections, `README.md has ${enSections} sections but README.zh-CN.md has ${zhSections}`);
  for (const [name, text] of [["README.md", en], ["README.zh-CN.md", zh]] as const) {
    expect(!/img\.shields\.io\/npm|badge\/npm/.test(text), `${name} must not carry an npm badge before publishing`);
  }
  return `${enSections} sections in both`;
});

check("no obvious secrets in tracked or uncommitted files", () => {
  const listed = runGit(root, ["ls-files", "--cached", "--others", "--exclude-standard"]);
  expect(listed.ok, "git ls-files failed");
  const files = listed.stdout.split("\n").filter(Boolean);
  const patterns: Array<[string, RegExp]> = [
    ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
    ["OpenAI-style key", /\bsk-[A-Za-z0-9]{20,}\b/],
    ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
    ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
    ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
    ["npm token", /\bnpm_[A-Za-z0-9]{20,}\b/],
  ];
  const textExtensions = new Set([".md", ".ts", ".json", ".yml", ".yaml", ".sh", ".txt", ".toml", ".lock", ".js", ".mjs", ".cjs"]);
  let scanned = 0;
  for (const file of files) {
    const name = file.split("/").pop() ?? file;
    const extension = name.includes(".") ? `.${name.split(".").pop()}` : "";
    if (!textExtensions.has(extension) && name !== "Makefile" && name !== "LICENSE" && name !== ".gitignore") continue;
    const absolute = join(root, file);
    if (!existsSync(absolute) || statSync(absolute).size > 512 * 1024) continue;
    const text = readFileSync(absolute, "utf8");
    scanned += 1;
    for (const [label, pattern] of patterns) {
      expect(!pattern.test(text), `${label} pattern in ${file}`);
    }
  }
  return `${scanned} text files scanned`;
});

check("source imports are acyclic and leave cli at the edge", () => {
  const files = walk("src").filter((file) => file.endsWith(".ts"));
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const text = read(file);
    const specs = [...text.matchAll(/(?:from\s+|import\s+)["']([^"']+)["']/g)].map((match) => match[1] ?? "");
    const edges: string[] = [];
    for (const spec of specs) {
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(join(root, file)), spec);
      const candidate = [base, `${base}.ts`, join(base, "index.ts")].find(
        (path) => existsSync(path) && statSync(path).isFile(),
      );
      expect(candidate !== undefined, `${file}: cannot resolve import ${spec}`);
      edges.push(relative(root, candidate as string));
    }
    graph.set(file, edges);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (file: string): void => {
    const current = state.get(file) ?? 0;
    if (current === 2) return;
    expect(current !== 1, `import cycle: ${[...stack.slice(stack.indexOf(file)), file].join(" -> ")}`);
    state.set(file, 1);
    stack.push(file);
    for (const next of graph.get(file) ?? []) visit(next);
    stack.pop();
    state.set(file, 2);
  };
  for (const file of files) visit(file);

  for (const [from, edges] of graph) {
    for (const to of edges) {
      const fromCli = from.startsWith(join("src", "cli"));
      const toCli = to.startsWith(join("src", "cli"));
      expect(fromCli || !toCli, `${from} imports ${to}; only src/cli may depend on the cli layer`);
    }
  }
  return `${files.length} modules, no cycles`;
});

check("workflows encode the gates", () => {
  const ci = read(".github/workflows/ci.yml");
  for (const token of ["name: ci", "bun run lint", "ledger lint", "bun run build", "bun test"]) {
    expect(ci.includes(token), `ci.yml missing ${token}`);
  }
  const reviewed = read(".github/workflows/reviewed-head.yml");
  for (const token of ["name: reviewed-head", "Reviewed-head", "pull_request"]) {
    expect(reviewed.includes(token), `reviewed-head.yml missing ${token}`);
  }
  const release = read(".github/workflows/release-gate.yml");
  for (const token of ["name: release-gate", "workflow_dispatch", "head_sha", "conclusion", "git/refs"]) {
    expect(release.includes(token), `release-gate.yml missing ${token}`);
  }
  const pair = read(".github/workflows/readme-pair.yml");
  for (const token of ["name: readme-pair", "README.md", "README.zh-CN.md"]) {
    expect(pair.includes(token), `readme-pair.yml missing ${token}`);
  }
  for (const file of ["ci.yml", "reviewed-head.yml", "release-gate.yml", "readme-pair.yml"]) {
    expect(!read(`.github/workflows/${file}`).includes("pull_request_target"), `${file} uses pull_request_target`);
  }
  const tick = read(".github/workflows/ratchet-tick.yml");
  for (const token of ["Agent: ratchet-tick workflow / thread TICK-1", "ratchet studio build --out docs/studio", "git add docs/ticks docs/ledger docs/studio"]) {
    expect(tick.includes(token), `ratchet-tick.yml missing ${token}`);
  }
  const adoptTick = read("docs/adopt/workflows/ratchet-tick.yml");
  for (const token of ["Agent: ratchet-tick workflow / thread TICK-1", "ratchet studio build --out docs/studio", "git add docs/ledger docs/ticks docs/studio"]) {
    expect(adoptTick.includes(token), `docs/adopt/workflows/ratchet-tick.yml missing ${token}`);
  }
  return "ci + reviewed-head + release-gate + readme-pair + tick author";
});

check("release ships five platforms, checksums, and installers", () => {
  const targets = [
    "bun-linux-x64",
    "bun-linux-arm64",
    "bun-darwin-arm64",
    "bun-darwin-x64",
    "bun-windows-x64",
  ];
  const release = read(".github/workflows/release-gate.yml");
  for (const target of targets) {
    expect(release.includes(target), `release-gate.yml does not build ${target}`);
  }
  for (const token of ["SHA256SUMS", "git/tags", "gh release create", "scripts/release-body.ts"]) {
    expect(release.includes(token), `release-gate.yml missing ${token}`);
  }
  const ci = read(".github/workflows/ci.yml");
  for (const target of targets) {
    expect(ci.includes(target), `ci.yml does not cross-build ${target}`);
  }
  for (const file of ["scripts/install.sh", "scripts/install.ps1", "scripts/release-body.ts"]) {
    expect(existsSync(join(root, file)), `${file} is missing`);
  }
  return `${targets.length} targets + SHA256SUMS + installers`;
});

check("version is single-sourced", () => {
  const pkg = JSON.parse(read("package.json")) as { version?: string };
  const version = read("src/version.ts");
  expect(typeof pkg.version === "string", "package.json has no version");
  expect(version.includes(`VERSION = "${pkg.version}"`), `src/version.ts does not match ${pkg.version}`);
  const npmPkg = JSON.parse(read("npm/package.json")) as { version?: string };
  expect(npmPkg.version === pkg.version, `npm/package.json is ${npmPkg.version}; package.json is ${pkg.version}`);
  return pkg.version;
});

check("npm package is lean and self-contained", () => {
  const pkg = JSON.parse(read("npm/package.json")) as {
    name?: string;
    bin?: Record<string, string>;
    files?: string[];
    engines?: { node?: string };
    dependencies?: unknown;
    optionalDependencies?: unknown;
    peerDependencies?: unknown;
    scripts?: Record<string, string>;
  };
  expect(pkg.name === "@ratchet-dev/cli", `npm package name must be @ratchet-dev/cli (got ${pkg.name})`);
  expect(pkg.bin?.ratchet === "dist/ratchet.js", "bin.ratchet must point at the built Node bundle");
  expect(Array.isArray(pkg.files) && pkg.files.includes("dist/ratchet.js"), "files must ship dist/ratchet.js");
  expect((pkg.files ?? []).includes("THIRD_PARTY_NOTICES.md"), "files must ship THIRD_PARTY_NOTICES.md (the Node bundle includes yaml)");
  expect((pkg.files ?? []).length <= 4, `files has ${pkg.files?.length ?? 0} entries; keep the tarball lean`);
  expect(
    pkg.dependencies === undefined && pkg.optionalDependencies === undefined && pkg.peerDependencies === undefined,
    "the Node bundle must not declare runtime dependencies",
  );
  expect(pkg.scripts?.postinstall === undefined, "npm package must not run postinstall");
  expect(pkg.engines?.node === ">=20", "npm package must declare node >= 20");
  expect(existsSync(join(root, "scripts/build-npm.ts")), "scripts/build-npm.ts is missing");
  const notices = read("THIRD_PARTY_NOTICES.md").toLowerCase();
  expect(notices.includes("yaml") && notices.includes("isc"), "THIRD_PARTY_NOTICES.md must carry the yaml ISC notice");
  return "@ratchet-dev/cli, bin ratchet, 0 runtime dependencies";
});

check("build output and dependencies are not committed", () => {
  const listed = runGit(root, ["ls-files", "--cached"]);
  expect(listed.ok, "git ls-files failed");
  const files = listed.stdout.split("\n").filter(Boolean);
  const forbidden = files.filter((file) => file.startsWith("node_modules/") || file.startsWith("dist/"));
  expect(forbidden.length === 0, `tracked build/dependency files: ${forbidden.join(", ")}`);
  return "clean";
});

if (failures.length > 0) {
  console.error(`\n${failures.length} repo invariant(s) failed`);
  process.exit(1);
}

console.log("\nAll repo invariants hold.");
console.log(`root: ${relative(process.cwd(), root) || "."}`);
