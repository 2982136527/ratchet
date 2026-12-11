export function exitForLoop(stop: string, credential: boolean, gateRefused: boolean): number {
  if (stop === "aborted") return 130;
  if (credential) return 2;
  if (stop === "error" || stop === "max_turns" || stop === "max_tokens") return 1;
  if (gateRefused) return 7;
  return 0;
}
