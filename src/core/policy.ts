import type { CheckResult, EndpointReport } from './types.js';

/** Policy 2.0. Upper limits are inclusive. Keep verdicts and KPI colours aligned. */
export const LIMITS = {
  error: [0.01, 0.05],
  ttfb: [1200, 2500],
  mobile: [2500, 4000],
  desktop: [2000, Infinity],
  cls: [0.1, Infinity],
} as const;
export type Grade = CheckResult['status'];
export function grade(name: keyof typeof LIMITS, value?: number | null, samples?: number): Grade {
  if (value == null || !Number.isFinite(value) || (name === 'mobile' && (samples ?? 0) < 2)) return 'info';
  const [warning, failure] = LIMITS[name];
  return value > failure ? 'fail' : value > warning ? 'warn' : 'pass';
}
export function pageGrade(value: number): Grade {
  return value < 0.95 ? 'fail' : value < 0.99 ? 'warn' : 'pass';
}
export function endpointGrade(ep: EndpointReport): Grade {
  if (ep.requests < 10) return 'info';
  if (ep.failureRate >= 0.8 && ep.failures >= 5) return 'fail';
  return ep.failureRate >= 0.25 ? 'warn' : 'pass';
}
