#!/usr/bin/env bun
import { readFileSync } from "node:fs";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error(`--${name} needs a value`);
  return value;
}

const version = arg("version");
if (!version) throw new Error("--version is required");
const checksumsPath = arg("checksums") ?? "SHA256SUMS";
const sha = arg("sha") ?? "";
const runUrl = arg("run-url") ?? "";
const repo = arg("repo") ?? "2982136527/ratchet";

const checksums = readFileSync(checksumsPath, "utf8").trim();
if (checksums.length === 0) throw new Error(`${checksumsPath} is empty`);

const assets: Array<[string, string]> = [
  ["ratchet-darwin-arm64", "macOS · Apple Silicon"],
  ["ratchet-darwin-x64", "macOS · Intel"],
  ["ratchet-linux-arm64", "Linux · arm64"],
  ["ratchet-linux-x64", "Linux · x64"],
  ["ratchet-windows-x64.exe", "Windows · x64"],
];

for (const [file] of assets) {
  if (!checksums.split("\n").some((line) => line.trimEnd().endsWith(`  ${file}`))) {
    throw new Error(`${checksumsPath} has no entry for ${file}`);
  }
}

const assetRows = assets.map(([file, label]) => `| ${label} | \`${file}\` |`).join("\n");
const rawRepo = `https://raw.githubusercontent.com/${repo}/main/scripts`;

const body = `# Ratchet ${version}

Process-native guardrails for agent-written code: an exact-SHA release gate, a git-backed lessons
ledger, deterministic review ticks, and an audit that recomputes the numbers.

## Install

**macOS and Linux** — installs to \`~/.local/bin\`, no sudo, verifies \`SHA256SUMS\` first:

\`\`\`bash
curl -fsSL ${rawRepo}/install.sh | sh
\`\`\`

**Windows** — installs under \`%LOCALAPPDATA%\\Programs\\ratchet\\bin\` and adds it to your user \`PATH\`:

\`\`\`powershell
irm ${rawRepo}/install.ps1 | iex
\`\`\`

**npm — coming soon.** \`@ratchet-dev/cli\` is packaged as a Node bundle but is not on the registry yet;
use the release assets or the install script until it is.

**Already have Bun** — runs the CLI from this repository with no binary download:

\`\`\`bash
bunx --bun github:${repo} --version
\`\`\`

Install a specific version by passing \`--version ${version}\` to either install script.

## Verify the download

\`SHA256SUMS\` covers every binary below. Check the file named for your platform before running it:

\`\`\`bash
sha256sum -c SHA256SUMS      # Linux
shasum -a 256 -c SHA256SUMS  # macOS
\`\`\`

## Assets

| Platform | File |
| --- | --- |
${assetRows}
| Checksums | \`SHA256SUMS\` |

${sha ? `## Release evidence

- commit: \`${sha}\`
- green \`ci\` push run: ${runUrl || "—"}
- \`ratchet gate verify --sha ${sha} --tag ${version} --require-ancestor\` exited 0 before the tag was
  created; the tag is annotated and was not moved.

` : ""}## Checksums

\`\`\`
${checksums}
\`\`\`
`;

console.log(body);
