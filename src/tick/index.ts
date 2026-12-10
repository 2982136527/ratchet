import { watermarkTime, type Watermark } from "../ledger";

export const TICK_SIGNALS = ["S1", "S2", "S3", "S4"] as const;
export type TickSignal = (typeof TICK_SIGNALS)[number];

export const SIGNAL_MEANINGS: Record<TickSignal, string> = {
  S1: "revert",
  S2: "the same issue fixed more than once",
  S3: "red on main",
  S4: "a fix release inside the hotfix window",
};

export type WindowPlan =
  | { kind: "window"; from: number; to: number }
  | { kind: "gap"; reason: string };

const DAY_MS = 24 * 60 * 60 * 1000;

export function planWindow(
  watermark: Watermark | null,
  now: Date,
  maxAgeDays: number,
): WindowPlan {
  if (!watermark) {
    return { kind: "gap", reason: "ledger has no reviewed-through watermark" };
  }

  const from = watermarkTime(watermark);
  if (from === null) {
    return { kind: "gap", reason: "watermark has no parseable ISO-8601 time" };
  }

  const ageDays = (now.getTime() - from) / DAY_MS;
  if (ageDays > maxAgeDays) {
    return {
      kind: "gap",
      reason: `watermark is ${ageDays.toFixed(1)} days old (budget: ${maxAgeDays})`,
    };
  }

  return { kind: "window", from, to: now.getTime() };
}

export * from "./model";
export * from "./scan";
export * from "./plan";
export * from "./report";
export { runTick } from "./run";
export { GitHubTickReader, createTickReader, TickApiError } from "./github";
export * from "./state";
