import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const binDir = join(root, "node_modules", ".bin");
const target = join(root, "src", "cli", "index.ts");
const link = join(binDir, "ratchet");

if (!existsSync(target)) {
  console.error("link-self: src/cli/index.ts is missing");
  process.exit(1);
}

mkdirSync(binDir, { recursive: true });
chmodSync(target, 0o755);

function existsNoFollow(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

if (existsNoFollow(link)) {
  const stat = lstatSync(link);
  if (stat.isSymbolicLink()) {
    const current = resolve(dirname(link), readlinkSync(link));
    if (current === target) process.exit(0);
  }
  rmSync(link, { force: true });
}

try {
  symlinkSync(relative(binDir, target), link, "file");
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`link-self: cannot create ${link}: ${detail}`);
  process.exit(1);
}
