import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const template = join(root, "docs/adopt/workflows/ratchet-reviewed-head.yml");
const repoWorkflow = join(root, ".github/workflows/reviewed-head.yml");
const dirs: string[] = [];
const HEAD = "a".repeat(40);

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function runBlock(path: string): string {
  const doc = Bun.YAML.parse(readFileSync(path, "utf8")) as {
    jobs: Record<string, { steps: Array<{ run?: string }> }>;
  };
  const job = doc.jobs[Object.keys(doc.jobs)[0] as string];
  const step = job?.steps.find((entry) => typeof entry.run === "string");
  if (step?.run === undefined) throw new Error(`no run block in ${path}`);
  return step.run;
}

function fixture(options: {
  mode: "approval" | "self-signed" | "agent-pair";
  body: string;
  reviews?: unknown[];
  comments?: unknown[];
}) {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-reviewed-head-"));
  dirs.push(dir);
  const bin = join(dir, "bin");
  Bun.spawnSync({ cmd: ["mkdir", "-p", bin] });
  const gh = join(bin, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "pr" ] && [ "\${2:-}" = "view" ]; then
  field=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--json" ]; then field="$2"; fi
    shift
  done
  case "$field" in
    headRefOid) printf '%s\\n' "$FAKE_HEAD" ;;
    author) printf '%s\\n' "$FAKE_AUTHOR" ;;
    baseRefName) printf '%s\\n' "main" ;;
    body) cat "$FAKE_BODY" ;;
  esac
  exit 0
fi
if [ "\${1:-}" = "api" ]; then
  shift
  endpoint=""
  expr=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --jq|-q) expr="$2"; shift 2 ;;
      --paginate) shift ;;
      *) if [ -z "$endpoint" ]; then endpoint="$1"; fi; shift ;;
    esac
  done
  case "$endpoint" in
    *"contents/ratchet.yaml"*) base64 < "$FAKE_CONFIG" | tr -d '\\n' ;;
    *"/reviews") jq -r "$expr" "$FAKE_REVIEWS" ;;
    *"/comments") jq -r "$expr" "$FAKE_COMMENTS" ;;
    *) echo "unexpected endpoint: $endpoint" >&2; exit 1 ;;
  esac
  exit 0
fi
echo "unexpected gh args: $*" >&2
exit 1
`,
  );
  chmodSync(gh, 0o755);

  const body = join(dir, "body.md");
  const config = join(dir, "ratchet.yaml");
  const reviews = join(dir, "reviews.json");
  const comments = join(dir, "comments.json");
  const script = join(dir, "reviewed-head.sh");
  writeFileSync(body, options.body);
  writeFileSync(config, `review:\n  mode: ${options.mode}\n`);
  writeFileSync(reviews, JSON.stringify(options.reviews ?? []));
  writeFileSync(comments, JSON.stringify(options.comments ?? []));
  writeFileSync(script, runBlock(template), { mode: 0o755 });

  const result = Bun.spawnSync({
    cmd: ["bash", script],
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GH_TOKEN: "test-token",
      REPO: "acme/app",
      PR: "7",
      FAKE_HEAD: HEAD,
      FAKE_AUTHOR: "alice",
      FAKE_BODY: body,
      FAKE_CONFIG: config,
      FAKE_REVIEWS: reviews,
      FAKE_COMMENTS: comments,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { dir, result, output: `${result.stdout.toString()}${result.stderr.toString()}` };
}

function body(signature: string | null): string {
  return `## Goal\n\nDo the thing.\n\n## Ran\n\nbun test\n\n## Broke manually\n\nnothing\n\n## Not tried\n\nnone\n\n## Reviewed-head:\n\n${signature ?? ""}\n`;
}

function pairBody(options: { by?: string; agent?: string; head?: string } = {}): string {
  return `## Goal\n\nDo the thing.\n\n## Ran\n\nbun test\n\n## Broke manually\n\nnone\n\n## Not tried\n\nnone\n\n${options.agent ?? "Agent: capy / deepseek / thread MAGP-22"}\n\nReviewed-head: ${options.head ?? HEAD}\nReviewed-by: ${options.by ?? "SCO-9"}\n`;
}

test("the repository workflow runs the same check as the adopt template", () => {
  expect(runBlock(repoWorkflow)).toBe(runBlock(template));
});

test("approval mode rejects an author who signed the PR body", () => {
  const { result, output } = fixture({ mode: "approval", body: body(`Reviewed-head: ${HEAD}`) });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("You are signing your own PR");
});

test("approval mode accepts a different account's approval that names the head", () => {
  const { result, output } = fixture({
    mode: "approval",
    body: body(null),
    reviews: [{ state: "APPROVED", user: { login: "bob" }, body: `Reviewed-head: ${HEAD}` }],
  });
  expect(result.exitCode).toBe(0);
  expect(output).toContain(`approved by bob`);
});

test("approval mode accepts the signature in a comment by the approving reviewer", () => {
  const { result, output } = fixture({
    mode: "approval",
    body: body(null),
    reviews: [{ state: "APPROVED", user: { login: "bob" }, body: "" }],
    comments: [{ user: { login: "bob" }, body: `Reviewed-head: ${HEAD}` }],
  });
  expect(result.exitCode).toBe(0);
  expect(output).toContain("approved by bob");
});

test("approval mode rejects an approval that does not name the current head", () => {
  const { result, output } = fixture({
    mode: "approval",
    body: body(null),
    reviews: [{ state: "APPROVED", user: { login: "bob" }, body: "" }],
  });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("none names the current head");
});

test("self-signed mode passes with a warning and the matching head", () => {
  const { result, output } = fixture({ mode: "self-signed", body: body(`Reviewed-head: ${HEAD}`) });
  expect(result.exitCode).toBe(0);
  expect(output).toContain("::warning title=review.mode self-signed");
  expect(output).toContain("Reviewed-head matches current head");
});

test("self-signed mode still rejects a stale head", () => {
  const { result, output } = fixture({ mode: "self-signed", body: body(`Reviewed-head: ${"b".repeat(40)}`) });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("does not match current head");
});

test("both modes still require the negative-space sections", () => {
  const missing = `## Goal\n\nDo the thing.\n\n## Reviewed-head:\n\nReviewed-head: ${HEAD}\n`;
  const { result, output } = fixture({ mode: "self-signed", body: missing });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("section '## Ran' is empty");
});

test("agent-pair mode accepts a different thread and warns it is not a second human", () => {
  const { result, output } = fixture({ mode: "agent-pair", body: pairBody() });
  expect(result.exitCode).toBe(0);
  expect(output).toContain("::warning title=review.mode agent-pair");
  expect(output).toContain("not a second person");
  expect(output).toContain("author thread MAGP-22");
});

test("agent-pair mode rejects the author's own thread", () => {
  const { result, output } = fixture({ mode: "agent-pair", body: pairBody({ by: "MAGP-22" }) });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("author's own thread");
});

test("agent-pair mode rejects a missing Reviewed-by or Agent line", () => {
  const noReviewer = pairBody().replace("Reviewed-by: SCO-9", "Reviewed-by:");
  const missingReviewer = fixture({ mode: "agent-pair", body: noReviewer });
  expect(missingReviewer.result.exitCode).toBe(1);
  expect(missingReviewer.output).toContain("must contain 'Reviewed-by:");

  const noAuthor = fixture({ mode: "agent-pair", body: pairBody({ agent: "Agent: capy / deepseek" }) });
  expect(noAuthor.result.exitCode).toBe(1);
  expect(noAuthor.output).toContain("no 'Agent: ... thread");
});

test("agent-pair mode rejects a stale head", () => {
  const { result, output } = fixture({ mode: "agent-pair", body: pairBody({ head: "b".repeat(40) }) });
  expect(result.exitCode).toBe(1);
  expect(output).toContain("does not match current head");
});
