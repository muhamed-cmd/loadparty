import { DEFAULT_ABORT } from '@core/profiles';
import type { DomainPublic, MetaResponse, PlanLimits } from '@core/types';
import { normalizeUrl } from './format';

export type Mode = 'quick' | 'eu50';

export function cleanTarget(raw: string): URL {
  if (/[?#]/.test(raw)) throw new Error('Use a public page address without a query string or fragment. Never submit a link containing a secret.');
  return new URL(normalizeUrl(raw));
}

export function needsVerification(target: URL, meta: MetaResponse) {
  return meta.quickTest?.requireDomainVerification !== false || !['127.0.0.1','[::1]','localhost'].includes(target.hostname);
}

export function reviewTarget(raw: string, mode: Mode, meta: MetaResponse, plan: PlanLimits, domains: DomainPublic[]) {
  const target = cleanTarget(raw);
  const quick = meta.quickTest;
  const preset = quick?.presets?.find((p) => p.name === 'eu50');
  if (!quick?.enabled) throw new Error('No test capacity is available. Refresh capacity and try again later.');
  const verified = domains.some((domain) => domain.verified && domain.origin === target.origin);
  if (needsVerification(target, meta) && !verified) throw new Error('Verify this exact origin under Domains before you start.');
  const selected = mode === 'eu50' ? preset : undefined;
  if (mode === 'eu50' && (!selected?.available || !selected.ready || selected.visitors > plan.maxVisitors)) {
    throw new Error('This preset is unavailable for the current plan or capacity.');
  }
  if (!selected && (quick.visitors > plan.maxVisitors || quick.visitors > (quick.capacity ?? 0))) throw new Error('Insufficient capacity or account limit.');
  const visitors = selected?.visitors ?? quick.visitors;
  const region = selected?.region ?? quick.region;
  if (!region || !Number.isSafeInteger(visitors) || visitors < 1) throw new Error('No verified capacity. Refresh to check again.');
  return {
    url: target.href, origin: target.origin, verified, mode, visitors, region,
    mobile: Math.round(meta.defaults.mobileShare * 100),
    seconds: selected
      ? selected.rampSeconds != null && selected.holdSeconds != null ? selected.rampSeconds + selected.holdSeconds : undefined
      : quick.rampSeconds + quick.holdSeconds,
    budget: `Stop thresholds over ${DEFAULT_ABORT.windowSeconds}s include ${Math.round(DEFAULT_ABORT.errorRate * 100)}% errors or ${DEFAULT_ABORT.p95TtfbMs / 1000}s p95 time to first byte`,
  };
}

export function safeDecode(value: string) {
  try { return decodeURIComponent(value); } catch { return ''; }
}

/** Only internal destinations without arbitrary parameters may survive sign-in. */
export function safeDestination(raw?: string | null): string {
  if (!raw || /[\u0000-\u001f\u007f\\]/.test(raw) || !/^\/(?!\/)/.test(raw)) return '/app';
  if (/^\/(?:pricing|sample)?$/.test(raw)) return raw;
  if (/^\/app\/runs\/[\w-]{1,128}(?:\?tab=summary)?$/.test(raw)) return raw;
  if (/^\/app(?:\?tab=(?:new|domains|tokens|runs)(?:&offset=\d{1,8})?(?:&cursor=[a-zA-Z0-9_-]{1,256})?)?$/.test(raw)) return raw;
  return '/app';
}

const RETURN = 'lp.next';
export function saveReturn(next: string) {
  try { sessionStorage.setItem(RETURN, JSON.stringify({ next: safeDestination(next), expires: Date.now() + 600000 })); }
  catch { /* The callback falls back to the workspace when tab storage is unavailable. */ }
}

export function takeReturn(): string | null {
  try {
    const value = sessionStorage.getItem(RETURN);
    sessionStorage.removeItem(RETURN);
    if (!value) return null;
    const pending = JSON.parse(value);
    return pending.expires > Date.now() ? safeDestination(pending.next) : null;
  } catch { return null; }
}

export function nextPoll(status: number, failures: number) {
  if ((status >= 400 && status < 500 && ![408, 429].includes(status)) || failures > 5) return null;
  return Math.min(30000, (status === 429 ? 5000 : 2000) * 2 ** (failures - 1));
}

export function checkoutUrl(raw: string): string {
  const url = new URL(raw);
  if (url.origin !== 'https://checkout.stripe.com' || url.username || url.password) throw new Error('Unrecognised checkout service.');
  return url.href;
}
