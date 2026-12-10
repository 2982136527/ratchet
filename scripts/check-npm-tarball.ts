#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const tarball = process.argv[2];
if (tarball === undefined || tarball.length === 0) {
  console.error("usage: bun scripts/check-npm-tarball.ts <ratchet-dev-cli-x.y.z.tgz>");
  process.exit(2);
}

const absolute = resolve(tarball);
const workdir = mkdtempSync(join(tmpdir(), "ratchet-npm-check-"));
try {
  const extract = spawnSync("tar", ["-xzf", absolute, "-C", workdir], { stdio: ["ignore", "pipe", "pipe"] });
  if (extract.status !== 0) {
    console.error(`[npm-pack] cannot extract ${absolute}`);
    process.stderr.write(extract.stderr ?? Buffer.alloc(0));
    process.exit(1);
  }

  const root = join(workdir, "package");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown>;
  const bundle = readFileSync(join(root, "dist", "ratchet.js"), "utf8");
  const bundlesYaml = bundle.includes("tag:yaml.org,2002:");
  const noticesPath = join(root, "THIRD_PARTY_NOTICES.md");
  const hasNotices = existsSync(noticesPath);

  if (bundlesYaml && !hasNotices) {
    console.error("[npm-pack] the tarball bundles the yaml parser but has no THIRD_PARTY_NOTICES.md.");
    console.error("");
    console.error("Why it is expensive: yaml is ISC-licensed; shipping its code without the copyright notice and permission text is a license violation, not a style issue.");
    console.error("Where to fix: npm/package.json files[] and the copy step in scripts/build-npm.ts.");
    console.error("What to write: ship THIRD_PARTY_NOTICES.md (the root copy carries the yaml notice) in the tarball, then repack.");
    console.error("How to verify: bun run pack:npm");
    process.exit(1);
  }

  if (hasNotices) {
    const notices = readFileSync(noticesPath, "utf8").toLowerCase();
    if (bundlesYaml && (!notices.includes("yaml") || !notices.includes("isc"))) {
      console.error("[npm-pack] THIRD_PARTY_NOTICES.md does not mention the bundled yaml parser or its ISC license.");
      process.exit(1);
    }
  }

  const runtimeFields = ["dependencies", "optionalDependencies", "peerDependencies"].filter(
    (key) => manifest[key] !== undefined,
  );
  if (runtimeFields.length > 0) {
    console.error(
      `[npm-pack] the tarball declares ${runtimeFields.join(", ")}; the Node bundle is self-contained and must not pull packages at install time.`,
    );
    process.exit(1);
  }

  const files = Array.isArray(manifest.files) ? (manifest.files as unknown[]) : [];
  for (const entry of files) {
    if (typeof entry === "string" && !existsSync(join(root, entry))) {
      console.error(`[npm-pack] package.json files[] lists ${entry}, but the tarball does not contain it.`);
      process.exit(1);
    }
  }

  console.log(
    `npm tarball ok: ${absolute} (yaml bundled: ${bundlesYaml ? "yes" : "no"}, notices: ${hasNotices ? "present" : "absent"}, files: ${files.length})`,
  );
} finally {
  rmSync(workdir, { recursive: true, force: true });
}
