#!/usr/bin/env bun
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = join(root, "npm", "dist");
const outfile = join(outDir, "ratchet.js");
const shebang = "#!/usr/bin/env node\n";

mkdirSync(outDir, { recursive: true });
const build = Bun.spawnSync({
  cmd: [process.execPath, "build", "src/cli/index.ts", "--target=node", "--outfile", outfile],
  cwd: root,
  stdout: "pipe",
  stderr: "pipe",
});
if (build.exitCode !== 0) {
  process.stderr.write(build.stderr.toString());
  process.exit(build.exitCode ?? 1);
}

const bundle = readFileSync(outfile, "utf8");
const body = bundle.startsWith("#!") ? bundle.slice(bundle.indexOf("\n") + 1) : bundle;
writeFileSync(outfile, shebang + body, "utf8");
chmodSync(outfile, 0o755);
copyFileSync(join(root, "LICENSE"), join(root, "npm", "LICENSE"));
copyFileSync(join(root, "THIRD_PARTY_NOTICES.md"), join(root, "npm", "THIRD_PARTY_NOTICES.md"));

const manifest = JSON.parse(readFileSync(join(root, "npm", "package.json"), "utf8")) as {
  name: string;
  version: string;
};
console.log(`built npm/dist/ratchet.js for ${manifest.name}@${manifest.version}`);
