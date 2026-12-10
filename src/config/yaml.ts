import { parse as parseWithYamlLibrary } from "yaml";

type BunYamlApi = {
  parse(input: string): unknown;
};

export function parseYaml(text: string): unknown {
  const bun = (globalThis as { Bun?: { YAML?: BunYamlApi } }).Bun;
  if (bun?.YAML !== undefined && typeof bun.YAML.parse === "function") {
    return bun.YAML.parse(text);
  }
  return parseWithYamlLibrary(text);
}
