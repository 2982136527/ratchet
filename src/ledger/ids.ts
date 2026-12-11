import { createHash } from "node:crypto";

export type EntryIdForm = "content" | "legacy";

export function shardPrefix(shard: string): string {
  return shard.split("/")[0] ?? shard;
}

export function contentEntryId(shard: string, classKey: string, firstEvidenceId: string): string {
  const digest = createHash("sha256").update(`${classKey}:${firstEvidenceId}`).digest("hex");
  return `L-${shardPrefix(shard)}-${digest.slice(0, 12)}`;
}

export function evidenceIdentity(input: {
  type: string;
  repo: string;
  sha?: string | null;
  number?: number | null;
  tag?: string | null;
  run_id?: string | null;
}): string {
  return [input.type, input.repo, input.sha ?? "", input.number ?? "", input.tag ?? "", input.run_id ?? ""].join("|");
}

export function entryIdForm(id: string, shard: string): EntryIdForm | null {
  const generic = /^L-[a-z][a-z0-9-]*-([0-9]{4}|[0-9a-f]{12})(?:-[a-z0-9][a-z0-9-]*)?$/.exec(id);
  if (generic === null) return null;
  if (shard.length > 0 && !id.startsWith(`L-${shardPrefix(shard)}-`)) return null;
  return /^[0-9]{4}$/.test(generic[1] ?? "") ? "legacy" : "content";
}

export function isLegacyEntryId(id: string): boolean {
  return entryIdForm(id, "") === "legacy";
}

function promotedIdForm(id: string, letter: "R" | "G"): EntryIdForm | null {
  const generic = /^([RG])-[a-z][a-z0-9-]*-([0-9]{4}|[0-9a-f]{12})(?:-[a-z0-9][a-z0-9-]*)?$/.exec(id);
  if (generic === null || generic[1] !== letter) return null;
  return /^[0-9]{4}$/.test(generic[2] ?? "") ? "legacy" : "content";
}

export function ruleIdForm(id: string): EntryIdForm | null {
  return promotedIdForm(id, "R");
}

export function guardIdForm(id: string): EntryIdForm | null {
  return promotedIdForm(id, "G");
}

export function promotedId(entryId: string, letter: "R" | "G"): string {
  const rest = entryId.replace(/^L-/, "");
  return `${letter}-${rest}`;
}
