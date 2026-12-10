export interface Watermark {
  at: string;
  id: string;
}

export function watermarkTime(watermark: Watermark): number | null {
  const parsed = Date.parse(watermark.at);
  return Number.isNaN(parsed) ? null : parsed;
}

export function isWatermarkRegression(next: Watermark, previous: Watermark): boolean {
  const nextTime = watermarkTime(next);
  const previousTime = watermarkTime(previous);
  if (nextTime === null || previousTime === null) return true;
  if (nextTime === previousTime) return next.id < previous.id;
  return nextTime < previousTime;
}
