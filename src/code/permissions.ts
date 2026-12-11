import type { CodePermission, CodePermissions } from "../config";

export type CodeToolName = keyof CodePermissions;

export type AskAnswer = "once" | "session" | "deny";

export interface AskRequest {
  tool: CodeToolName;
  detail: string;
}

export type Ask = (request: AskRequest) => Promise<AskAnswer>;

export interface PermissionPolicy {
  permissions: CodePermissions;
  interactive: boolean;
  ask: Ask;
}

export interface PermissionDecision {
  ok: boolean;
  message: string;
}

export function denyMessage(tool: CodeToolName, interactive: boolean): string {
  if (interactive) {
    return `[denied] ${tool} is set to deny in ratchet.yaml; change code.permissions.${tool} to allow if this is intended.`;
  }
  return `[denied] ${tool} requires interactive approval or ratchet.yaml allow`;
}

export async function checkPermission(
  policy: PermissionPolicy,
  tool: CodeToolName,
  detail: string,
  sessionAllowed: Set<CodeToolName>,
): Promise<PermissionDecision> {
  if (sessionAllowed.has(tool)) return { ok: true, message: "" };
  const permission = policy.permissions[tool];
  if (permission === "allow") return { ok: true, message: "" };
  if (permission === "deny") return { ok: false, message: denyMessage(tool, policy.interactive) };
  if (!policy.interactive) return { ok: false, message: denyMessage(tool, false) };
  const answer = await policy.ask({ tool, detail });
  if (answer === "session") {
    sessionAllowed.add(tool);
    return { ok: true, message: "" };
  }
  if (answer === "once") return { ok: true, message: "" };
  return { ok: false, message: `[denied] ${tool} denied by the operator for this call` };
}
