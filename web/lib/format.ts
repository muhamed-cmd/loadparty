/**
 * Client-safe formatting + URL helpers (no `node:*` imports). These mirror the pure
 * functions in `src/core/format.ts` that are safe to run in a browser.
 */

export function formatMs(ms: number | null | undefined, opts: { decimals?: number } = {}): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(opts.decimals ?? 2)}s`;
  return `${Math.round(ms)}ms`;
}

export function formatSeconds(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = ms / 1000;
  return `${s >= 10 ? Math.round(s) : s.toFixed(1)}s`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(bytes >= 10_485_760 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatPercent(ratio: number | null | undefined, digits = 1): string {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

export function formatDate(iso: string | null | undefined, opts: { time?: boolean; timeZone?: string } = {}): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const base: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
  };
  if (opts.time !== false) {
    base.hour = '2-digit';
    base.minute = '2-digit';
    base.hour12 = false;
  }
  return new Intl.DateTimeFormat('en-US', base).format(date);
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diff = Date.now() - date.getTime();
  const abs = Math.abs(diff);
  if (abs < 45_000) return 'just now';
  const mins = Math.round(abs / 60_000);
  if (mins < 60) return `${mins}m ${diff >= 0 ? 'ago' : 'from now'}`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ${diff >= 0 ? 'ago' : 'from now'}`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ${diff >= 0 ? 'ago' : 'from now'}`;
  return formatDate(iso);
}

export function normalizeUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('URL is required');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const defaultScheme = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(raw) ? 'http://' : 'https://';
  const withScheme = hasScheme ? raw : `${defaultScheme}${raw}`;
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https URLs are supported');
  if (url.username || url.password) throw new Error('URLs with embedded credentials are not allowed');
  if (url.hostname.endsWith('.')) url.hostname = url.hostname.replace(/\.+$/, '');
  if (!url.hostname) throw new Error('Enter a valid URL');
  url.hash = '';
  return url.toString();
}

export function hostnameOf(input: string): string {
  try {
    return new URL(normalizeUrl(input)).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

export function originOf(input: string): string {
  try {
    const url = new URL(normalizeUrl(input));
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

export function normalizeHostname(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a valid hostname like yoursite.com');
  let value: string;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    value = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    throw new Error('Enter a valid hostname like yoursite.com');
  }
  if (!value || /^[0-9.]+$/.test(value) || value.includes(':')) {
    throw new Error('Enter a valid hostname like yoursite.com');
  }
  if (!/^[a-z0-9.-]+$/.test(value) || value.includes('..') || value.startsWith('.') || value.endsWith('.')) {
    throw new Error('Enter a valid hostname like yoursite.com');
  }
  return value;
}

export const PREVIEW_HOST_SUFFIXES = [
  '.vercel.app',
  '.vercel.dev',
  '.netlify.app',
  '.lovable.app',
  '.bolt.host',
  '.pages.dev',
  '.replit.app',
  '.onrender.com',
  '.fly.dev',
  '.railway.app',
  '.run.app',
  '.cloud.run',
  '.web.app',
  '.firebaseapp.com',
  '.appspot.com',
];

export function isPreviewHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
  return PREVIEW_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function truncate(value: string, max = 140): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function titleCase(value: string): string {
  return value.replace(/(^|[\s_-])([a-z])/g, (_, p: string, c: string) => `${p}${c.toUpperCase()}`);
}

export function profileLabel(profile: string): string {
  if (profile === 'scale') return 'Scale';
  if (profile === 'crowd') return 'Crowd';
  return 'Launch';
}
