type YamlApi = {
  parse(input: string): unknown;
};

export function parseYaml(text: string): unknown {
  const api = (Bun as unknown as { YAML?: YamlApi }).YAML;
  if (!api || typeof api.parse !== "function") {
    throw new Error("Bun.YAML is unavailable; Bun >= 1.4 is required");
  }
  return api.parse(text);
}
