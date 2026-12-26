import type { Percentiles } from './types.js';

export function round(value: number, decimals = 1): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Nearest-rank percentile on a numeric sample. Returns null for an empty sample. */
export function percentile(values: number[], q: number): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const clamped = Math.min(1, Math.max(0, q));
  const index = Math.min(clean.length - 1, Math.max(0, Math.ceil(clamped * clean.length) - 1));
  return clean[index]!;
}

export function percentiles(values: number[], decimals = 1): Percentiles | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (!clean.length) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const total = clean.reduce((a, b) => a + b, 0);
  const at = (q: number) => {
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return sorted[index]!;
  };
  return {
    p50: round(at(0.5), decimals),
    p75: round(at(0.75), decimals),
    p95: round(at(0.95), decimals),
    p99: round(at(0.99), decimals),
    min: round(sorted[0]!, decimals),
    max: round(sorted[sorted.length - 1]!, decimals),
    mean: round(total / clean.length, decimals),
    count: clean.length,
  };
}

export function p75(values: number[], decimals = 1): number | null {
  const value = percentile(values, 0.75);
  return value == null ? null : round(value, decimals);
}

export function median(values: number[], decimals = 1): number | null {
  const value = percentile(values, 0.5);
  return value == null ? null : round(value, decimals);
}

export function mean(values: number[]): number {
  const clean = values.filter((v) => Number.isFinite(v));
  if (!clean.length) return 0;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

export function sum(values: number[]): number {
  return values.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ratio(num: number, den: number): number {
  return den > 0 ? num / den : 0;
}

export function counterTop<T extends string>(items: T[], limit = 10): { key: T; count: number }[] {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export function quantileBand(values: number[], low: number, high: number): { low: number | null; high: number | null } {
  return { low: percentile(values, low), high: percentile(values, high) };
}

/** One-ms histogram through 1 s, then roughly 1% relative resolution.
 * Keys are upper bounds. Input is clamped at the absolute job maximum. */
export function addTiming(hist: Record<string, number>, ms: number, count = 1): void {
  if (!Number.isFinite(ms) || ms < 0 || !Number.isSafeInteger(count) || count <= 0) return;
  const capped = Math.min(3_600_000, Math.ceil(ms));
  const key = capped <= 1000 ? capped : Math.ceil(1000 * (1.01 ** Math.ceil(Math.log(capped / 1000) / Math.log(1.01))));
  hist[key] = (hist[key] ?? 0) + count;
}

export function histogramStats(hist: Record<string, number>): Percentiles | null {
  const values = Object.entries(hist).map(([k, n]) => [Number(k), n] as const)
    .filter(([k, n]) => k >= 0 && Number.isFinite(k) && n > 0 && Number.isSafeInteger(n))
    .sort(([a],[b]) => a-b);
  const count = sum(values.map(([, n]) => n));
  if (!count) return null;
  const at = (q: number) => {
    let rank = Math.ceil(q * count);
    for (const [k, n] of values) if ((rank -= n) <= 0) return k;
    return values[values.length-1]![0];
  };
  return { p50: at(.5), p75: at(.75), p95: at(.95), p99: at(.99), min: at(0), max: at(1),
    mean: round(sum(values.map(([k,n]) => k*n)) / count), count };
}
