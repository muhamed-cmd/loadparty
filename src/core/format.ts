import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BRAND } from './brand.js';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeAttr(value: unknown): string {
  return escapeHtml(value).replaceAll('\n', ' ');
}

export function formatMs(ms: number | null | undefined, opts: { decimals?: number; unit?: boolean } = {}): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(opts.decimals ?? 2)}s`;
  return `${Math.round(ms)}ms`;
}

export function formatSeconds(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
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

export function formatDate(iso: string, opts: { time?: boolean; utc?: boolean } = {}): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const useUtc = opts.utc ?? true;
  const base: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: useUtc ? 'UTC' : undefined,
  };
  if (opts.time !== false) {
    base.hour = '2-digit';
    base.minute = '2-digit';
    base.hour12 = false;
  }
  return new Intl.DateTimeFormat('en-US', base).format(date) + (useUtc ? ' UTC' : '');
}

export function newId(prefix = ''): string {
  const id = randomUUID().replaceAll('-', '').slice(0, 16);
  return prefix ? `${prefix}_${id}` : id;
}

export function randomToken(bytes = 24, prefix = ''): string {
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

export function shareSlug(): string {
  return randomBytes(9).toString('base64url').replaceAll('-', 'a').replaceAll('_', 'b');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'lp-safe-equal').update(a).digest();
  const hb = createHmac('sha256', 'lp-safe-equal').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function isBareLocalInput(raw: string): boolean {
  const hostPart = (raw.split('/')[0] ?? '').toLowerCase();
  return (
    hostPart === 'localhost' ||
    hostPart.startsWith('localhost:') ||
    hostPart.startsWith('127.0.0.1') ||
    hostPart.startsWith('[::1]')
  );
}

export function normalizeUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('URL is required');
  const defaultScheme = isBareLocalInput(raw) ? 'http://' : 'https://';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `${defaultScheme}${raw}`;
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https URLs are supported');
  if (url.username || url.password) throw new Error('URLs with embedded credentials are not allowed');
  if (url.hostname.endsWith('.')) url.hostname = url.hostname.replace(/\.+$/, '');
  if (!url.hostname) throw new Error('Enter a valid URL');
  url.hash = '';
  return url.toString();
}

export function hostnameOf(input: string): string {
  return new URL(normalizeUrl(input)).hostname.toLowerCase().replace(/\.$/, '');
}

export function originOf(input: string): string {
  const url = new URL(normalizeUrl(input));
  return `${url.protocol}//${url.host}`;
}

export function normalizeHostname(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a valid hostname like yoursite.com');
  let hostname: string;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    throw new Error('Enter a valid hostname like yoursite.com');
  }
  if (!hostname || !/^[a-z0-9.-]+$/.test(hostname) || hostname.includes('..') || hostname.startsWith('.') || hostname.endsWith('.')) {
    throw new Error('Enter a valid hostname like yoursite.com');
  }
  return hostname;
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
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  return PREVIEW_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function endpointOf(rawUrl: string | undefined, fallback = 'unknown'): string {
  if (!rawUrl) return fallback;
  try {
    const u = new URL(rawUrl, 'http://placeholder.invalid');
    return u.pathname || '/';
  } catch {
    return (rawUrl.split('?')[0] ?? '').slice(0, 80) || fallback;
  }
}

export function domainOf(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

export function truncate(value: string, max = 140): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function titleCase(value: string): string {
  return value.replace(/(^|[\s_-])([a-z])/g, (_, p, c) => `${p}${c.toUpperCase()}`);
}

export function userAgentFor(brand = BRAND): string {
  return brand.botUa;
}
