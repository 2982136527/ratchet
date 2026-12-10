import { parse as parseWithYamlLibrary } from "yaml";

type BunYamlApi = {
  parse(input: string): unknown;
};

export function parseYamlText(text: string): unknown {
  const bun = (globalThis as { Bun?: { YAML?: BunYamlApi } }).Bun;
  if (bun?.YAML !== undefined && typeof bun.YAML.parse === "function") {
    return bun.YAML.parse(text);
  }
  return parseWithYamlLibrary(text);
}

const RESERVED = new Set(["true", "false", "null", "yes", "no", "on", "off", "~"]);

function isPlainSafe(value: string): boolean {
  if (value.length === 0) return false;
  if (value !== value.trim()) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return false;
  if (/\s#/.test(value)) return false;
  if (/[,\[\]{}]/.test(value)) return false;
  if (/: /.test(value)) return false;
  if (RESERVED.has(value.toLowerCase())) return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(value)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return false;
  return true;
}

export function yamlScalar(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return isPlainSafe(value) ? value : JSON.stringify(value);
}

export function yamlFlowMap(entries: Array<[string, string | number | boolean | null | undefined]>): string {
  return `{${entries.map(([key, value]) => `${key}: ${yamlScalar(value)}`).join(", ")}}`;
}

export function yamlStringList(values: string[]): string {
  return `[${values.map((value) => yamlScalar(value)).join(", ")}]`;
}
