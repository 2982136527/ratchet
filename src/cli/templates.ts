import gateWorkflow from "../../docs/adopt/workflows/ratchet-gate.yml" with { type: "text" };
import reviewedHeadWorkflow from "../../docs/adopt/workflows/ratchet-reviewed-head.yml" with { type: "text" };
import tickWorkflow from "../../docs/adopt/workflows/ratchet-tick.yml" with { type: "text" };
import budgetWorkflow from "../../docs/adopt/workflows/ratchet-budget.yml" with { type: "text" };
import pullRequestTemplate from "../../docs/adopt/pull_request_template.md" with { type: "text" };

export const GATE_WORKFLOW = gateWorkflow;
export const REVIEWED_HEAD_WORKFLOW = reviewedHeadWorkflow;
export const TICK_WORKFLOW = tickWorkflow;
export const BUDGET_WORKFLOW = budgetWorkflow;
export const PR_TEMPLATE = pullRequestTemplate;

export interface ManagedFile {
  path: string;
  content: string;
}

export const MANAGED_FILES: ManagedFile[] = [
  { path: ".github/workflows/ratchet-gate.yml", content: GATE_WORKFLOW },
  { path: ".github/workflows/ratchet-reviewed-head.yml", content: REVIEWED_HEAD_WORKFLOW },
  { path: ".github/workflows/ratchet-tick.yml", content: TICK_WORKFLOW },
];

export const CREW_MANAGED_FILES: ManagedFile[] = [
  { path: ".github/workflows/ratchet-budget.yml", content: BUDGET_WORKFLOW },
];

export const CREW_BUDGET_WORKFLOW = ".github/workflows/ratchet-budget.yml";
export const CODEOWNERS_PATH = ".github/CODEOWNERS";

export const PR_TEMPLATE_PATH = ".github/pull_request_template.md";

export const NEGATIVE_SPACE_SECTIONS = ["Ran", "Broke manually", "Not tried"] as const;

function templateBlock(template: string, heading: string): string {
  const lines = template.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").replace(/\s+$/, "");
  return `## ${heading}\n${body.length > 0 ? `\n${body}` : ""}`;
}

function hasSection(existing: string, heading: string): boolean {
  return new RegExp(`^##\\s+${heading}\\s*$`, "m").test(existing);
}

export function missingTemplateParts(existing: string): string[] {
  const parts: string[] = [];
  for (const heading of NEGATIVE_SPACE_SECTIONS) {
    if (!hasSection(existing, heading)) parts.push(templateBlock(PR_TEMPLATE, heading));
  }
  if (!/^Reviewed-head:/m.test(existing)) parts.push(templateBlock(PR_TEMPLATE, "Reviewed-head"));
  if (!/^Reviewed-by:/m.test(existing)) parts.push("Reviewed-by: ");
  return parts.filter((part) => part.length > 0);
}

export function appendTemplateParts(existing: string): string | null {
  const parts = missingTemplateParts(existing);
  if (parts.length === 0) return null;
  return [
    existing.replace(/\s+$/, ""),
    "<!-- ratchet:begin (appended by ratchet init --github) -->",
    parts.join("\n\n"),
    "<!-- ratchet:end -->",
    "",
  ].join("\n\n");
}

export function hasReviewedHead(existing: string): boolean {
  return /^Reviewed-head:/m.test(existing) && hasSection(existing, "Reviewed-head");
}

export function hasReviewedBy(existing: string): boolean {
  return /^Reviewed-by:/m.test(existing);
}
