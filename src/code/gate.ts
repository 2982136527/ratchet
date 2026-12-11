export interface GateRunResult {
  exit_code: number;
  output: string;
  head: string;
}

export type GateRunner = (root: string, defaultBranch: string) => Promise<GateRunResult>;

export interface GateRefusal {
  blocked: string;
  pattern: string;
  exit_code: number;
  head: string;
  output: string;
  fix: string[];
}

export function matchGatedCommand(command: string, patterns: string[]): string | null {
  const normalized = command.replace(/\s+/g, " ").trim();
  for (const pattern of patterns) {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const expression = new RegExp(`(^|[\\s;&|()])${escaped}(?=$|[\\s;&|()])`);
    if (expression.test(normalized)) return pattern;
  }
  return null;
}

export function refusalBox(refusal: GateRefusal, width = 78): string[] {
  const inner = Math.max(40, width - 4);
  const border = `+-[ GATE REFUSED ]${"-".repeat(Math.max(1, width - 19))}+`;
  const out = [border];
  const put = (label: string | null, value: string): void => {
    const text = label === null ? value : `${label} : ${value}`;
    let rest = text;
    const chunks: string[] = [];
    while (rest.length > inner) {
      chunks.push(rest.slice(0, inner));
      rest = rest.slice(inner);
    }
    chunks.push(rest);
    for (const chunk of chunks) out.push(`| ${chunk.padEnd(inner)} |`);
  };
  put("BLOCKED", refusal.blocked);
  put("MATCHED", `code.gated_commands -> "${refusal.pattern}"`);
  put("REASON", `Release gate failed for HEAD ${refusal.head.slice(0, 7)} (exit ${refusal.exit_code})`);
  put(null, "");
  put("MISSING EVIDENCE", "from `ratchet gate verify`:");
  const evidence = refusal.output.split("\n").map((item) => item.trimEnd()).filter((item) => item.length > 0);
  if (evidence.length === 0) evidence.push("ratchet gate verify produced no output");
  for (const item of evidence) put(null, `  x ${item}`);
  put(null, "");
  put("FIX COMMAND", "(run, obtain green CI, then retry):");
  for (const command of refusal.fix) put(null, `  ${command}`);
  out.push(`+${"-".repeat(width - 2)}+`);
  return out;
}

export function gateFixCommands(defaultBranch: string, output: string): string[] {
  const fix: string[] = [];
  if (/ancestor|behind|rebase/i.test(output)) fix.push(`git fetch origin ${defaultBranch} && git rebase origin/${defaultBranch} && git push`);
  fix.push("ratchet gate verify --sha $(git rev-parse HEAD) --require-ancestor");
  return fix;
}
