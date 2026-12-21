import type { MetaResponse, PlanLimits, PlanName } from '@core/types';
import { STATIC_PLANS } from './constants';

export function planList(meta: MetaResponse | null): PlanLimits[] {
  return meta?.plans?.length ? (meta.plans as PlanLimits[]) : STATIC_PLANS;
}

export function planFor(name: PlanName | string | undefined, meta: MetaResponse | null): PlanLimits {
  const list = planList(meta);
  return list.find((p) => p.name === name) ?? list[0] ?? STATIC_PLANS[0]!;
}

export function planLabel(name: PlanName | string | undefined, meta: MetaResponse | null): string {
  return planFor(name, meta).label;
}
