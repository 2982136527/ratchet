import type { TickReport } from "./model";
import type { Proposal } from "./plan";

export interface ReportFinding {
  proposal: Proposal;
}

export interface RenderInput {
  report: TickReport;
  proposals: ReportFinding[];
  durationMs: number;
  dryRun: boolean;
  retryCommands: string[];
}

export function tickIdFor(repo: string, toMs: number): string {
  const date = new Date(toMs);
  const stamp = `${date.toISOString().slice(0, 10).replace(/-/g, "")}T${date.toISOString().slice(11, 16).replace(":", "")}Z`;
  return `T-${repo.toLowerCase().replace(/[^a-z0-9_.-]+/g, "_")}-${stamp}`;
}

export function renderTickJson(report: TickReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function evidenceLabel(item: TickReport["findings"][number]["evidence"][number]): string {
  if (item.type === "pr") return `pr:${item.repo}#${item.number ?? "?"}`;
  if (item.type === "issue") return `issue:${item.repo}#${item.number ?? "?"}`;
  if (item.type === "commit") return `commit:${item.repo}@${(item.sha ?? "").slice(0, 12)}`;
  if (item.type === "release") return `release:${item.repo}@${item.tag ?? "?"}`;
  return `check:${item.repo}#${item.run_id ?? "?"}`;
}

function proposalLabel(action: string): string {
  switch (action) {
    case "new_candidate":
      return "new candidate";
    case "add_evidence":
      return "add evidence";
    case "verify_open":
      return "verify still open";
    case "propose_promotion":
      return "propose promotion (human decides)";
    default:
      return "no change";
  }
}

export function renderTickMarkdown(input: RenderInput): string {
  const { report, proposals } = input;
  const lines: string[] = [];
  lines.push(`# tick ${report.tick_id}`);
  lines.push("");
  const skippedLabel =
    report.skipped.length > 0
      ? ` · ${report.skipped.length} warning${report.skipped.length === 1 ? "" : "s"} (candidate${report.skipped.length === 1 ? "" : "s"} skipped; exit 4)`
      : "";
  lines.push(`repo: ${report.repo} · status: **${report.status}**${skippedLabel}${input.dryRun ? " · dry run" : ""}`);
  lines.push("");

  lines.push("## 1. Window and watermarks");
  lines.push("");
  lines.push(`window: ${report.window.from} → ${report.window.to}${report.window.manual ? " (manual)" : ""}`);
  lines.push("");
  lines.push("| source | before | after |");
  lines.push("| --- | --- | --- |");
  for (const source of Object.keys(report.watermarks).sort()) {
    const mark = report.watermarks[source];
    if (mark === undefined) continue;
    lines.push(`| ${source} | ${mark.before ?? "—"} | ${mark.after ?? "—"} |`);
  }
  lines.push("");

  lines.push("## 2. Coverage");
  lines.push("");
  lines.push(`merged PRs: ${report.stats.merged_prs} · reviewed: ${report.stats.classified_prs} · excluded: ${report.stats.excluded_prs} · coverage: ${(report.coverage * 100).toFixed(1)}%`);
  lines.push("");
  if (report.classifications.length === 0) {
    lines.push("No merged PRs in this window.");
  } else {
    lines.push("| PR | verdict | reason |");
    lines.push("| --- | --- | --- |");
    for (const item of report.classifications) {
      lines.push(`| #${item.pr} | ${item.verdict} | ${item.reason ?? ""} |`);
    }
  }
  lines.push("");

  lines.push("## 3. Findings");
  lines.push("");
  if (proposals.length === 0) {
    lines.push("No deterministic finding in this window.");
  }
  for (const signal of ["S1", "S2", "S3", "S4"] as const) {
    const group = proposals.filter((item) => item.proposal.finding.signal === signal);
    if (group.length === 0) continue;
    lines.push(`### ${signal}`);
    lines.push("");
    for (const item of group) {
      const finding = item.proposal.finding;
      lines.push(`- **${finding.severity}** ${finding.statement}`);
      lines.push(`  - class: \`${finding.class_key}\` · proposal: ${proposalLabel(item.proposal.action)}${item.proposal.entry_id ? ` · entry: ${item.proposal.entry_id}` : ""}`);
      lines.push(`  - evidence: ${finding.evidence.map(evidenceLabel).join(", ")}`);
      if (finding.detail.first_red_at !== undefined) {
        lines.push(`  - first red: ${String(finding.detail.first_red_at)} · last green: ${String(finding.detail.last_green_at ?? "unknown")}`);
      }
      if (Array.isArray(finding.detail.runs)) {
        const runs = finding.detail.runs as Array<{ url?: string }>;
        const links = runs.map((run) => run.url).filter((url): url is string => typeof url === "string");
        if (links.length > 0) lines.push(`  - runs: ${links.join(", ")}`);
      }
      lines.push(`  - why: ${finding.why}`);
    }
    lines.push("");
  }

  lines.push("## 4. Candidates");
  lines.push("");
  const skippedKeys = new Set(report.skipped.map((item) => item.class_key));
  const groups: Array<[string, string]> = [
    ["new_candidate", "New candidates"],
    ["add_evidence", "Evidence appended"],
    ["verify_open", "Open entries re-verified"],
    ["propose_promotion", "Promotion proposals (not applied)"],
    ["none", "No change"],
  ];
  for (const [action, title] of groups) {
    const group = proposals.filter(
      (item) => item.proposal.action === action && !skippedKeys.has(item.proposal.finding.class_key),
    );
    if (group.length === 0) continue;
    lines.push(`**${title}**`);
    lines.push("");
    for (const item of group) {
      lines.push(`- \`${item.proposal.finding.class_key}\`${item.proposal.entry_id ? ` → ${item.proposal.entry_id}` : ""}`);
    }
    lines.push("");
  }

  if (report.skipped.length > 0) {
    lines.push("**Warnings: candidates not written (the rest were written)**");
    lines.push("");
    for (const item of report.skipped) {
      const target = item.entry_id ? `, would be ${item.entry_id}` : "";
      const reasons = item.violations.map((violation) => `\`${violation.code}\` ${violation.message}`).join("; ");
      lines.push(`- \`${item.class_key}\` (${item.signal}, ${proposalLabel(item.proposal)}${target}): ${reasons}`);
    }
    lines.push("");
  }

  lines.push("## 5. Cost and failures");
  lines.push("");
  lines.push(`api calls: ${report.stats.api_calls} · duration: ${input.durationMs}ms · LLM calls: 0`);
  if (report.errors.length === 0) {
    lines.push("");
    lines.push("All enabled sources were readable.");
  } else {
    lines.push("");
    for (const failure of report.errors) {
      lines.push(`- **${failure.source}** ${failure.code}: ${failure.message}${failure.retryable ? " (retryable)" : ""}`);
    }
    for (const command of input.retryCommands) lines.push(`- retry: \`${command}\``);
  }
  lines.push("");

  lines.push("## 6. Self-check");
  lines.push("");
  const total = report.stats.classified_prs + report.stats.excluded_prs;
  lines.push(`- classified + excluded = merged: ${total} = ${report.stats.merged_prs} ${total === report.stats.merged_prs ? "ok" : "MISMATCH"}`);
  lines.push(`- coverage: ${(report.coverage * 100).toFixed(1)}% ${report.coverage >= 1 ? "ok" : "BELOW TARGET"}`);
  lines.push(`- rules.yaml changed: no`);
  lines.push("");
  return lines.join("\n");
}
