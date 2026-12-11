export const THREAD_CODE = /^[A-Z][A-Z0-9]*-[0-9]{1,6}$/;
const THREAD_IN_LINE = /\b([A-Z][A-Z0-9]*-[0-9]{1,6})\b/;

export function authorThread(body: string): string | null {
  for (const line of body.split("\n")) {
    if (!/^(Agent|Thread):/i.test(line.trim())) continue;
    const match = THREAD_IN_LINE.exec(line);
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

export function readReviewedHead(body: string): string | null {
  const matches = [...body.matchAll(/^Reviewed-head:[ \t]*([0-9a-fA-F]{40})\b/gm)];
  return matches.length === 0 ? null : (matches[matches.length - 1]?.[1] ?? "").toLowerCase();
}

export function readReviewedBy(body: string): string | null {
  const matches = [...body.matchAll(/^Reviewed-by:[ \t]*([A-Z][A-Z0-9]*-[0-9]{1,6})\b/gm)];
  return matches.length === 0 ? null : (matches[matches.length - 1]?.[1] ?? null);
}

export function section(body: string, title: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end))
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[a-zA-Z]*/g, "")
    .split("\n")
    .filter((line) => line.trim().length > 0 && !/^\$+$/.test(line.trim()))
    .join("\n")
    .trim();
}

export function upsertField(body: string, name: string, value: string): string {
  const line = `${name}: ${value}`;
  const expression = new RegExp(`^${name}:.*$`, "m");
  if (expression.test(body)) return body.replace(new RegExp(`^${name}:.*$`, "gm"), line);
  return `${body.replace(/\s+$/, "")}\n\n${line}\n`;
}

export function upsertSection(body: string, title: string, value: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  const block = `## ${title}\n${value.trim()}\n`;
  if (start === -1) return `${body.replace(/\s+$/, "")}\n\n${block}`;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if ((lines[index] as string).startsWith("## ")) {
      end = index;
      break;
    }
  }
  return [...lines.slice(0, start), ...block.split("\n"), ...lines.slice(end)].join("\n").replace(/\n{3,}/g, "\n\n");
}

export interface SignInput {
  head: string;
  by: string;
  ran: string;
  broke: string | null;
  notTried: string | null;
}

export function signBody(body: string, input: SignInput): string {
  let next = upsertField(body, "Reviewed-head", input.head);
  next = upsertField(next, "Reviewed-by", input.by);
  next = upsertSection(next, "Ran", input.ran);
  const broke = input.broke ?? (section(next, "Broke manually").length > 0 ? section(next, "Broke manually") : "None reported by the reviewer.");
  const notTried = input.notTried ?? (section(next, "Not tried").length > 0 ? section(next, "Not tried") : "Not listed by the reviewer.");
  next = upsertSection(next, "Broke manually", broke);
  next = upsertSection(next, "Not tried", notTried);
  return next.replace(/\s+$/, "") + "\n";
}
