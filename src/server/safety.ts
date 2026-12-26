import dnsCb from 'node:dns';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { BRAND } from '../core/brand.js';
import { domainOf, formatPercent, hostnameOf, isPreviewHost, normalizeHostname, normalizeUrl, originOf } from '../core/format.js';
import {
  isBlockedHostname,
  isPrivateAddress,
  isPrivateIPv4,
  isPrivateIPv6,
  isSameSiteHost,
  normalizeIpLiteral,
} from '../core/net-safety.js';
import type { DomainRow } from './db.js';

export { isBlockedHostname, isPrivateAddress, isPrivateIPv4, isPrivateIPv6, isSameSiteHost };

export class SafetyError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'SafetyError';
    this.code = code;
    this.status = status;
  }
}

export interface ValidatedTarget {
  url: string;
  hostname: string;
  origin: string;
  addresses: string[];
  hasIpv6: boolean;
}

export interface TargetPolicy {
  allowPrivateTargets: boolean;
  allowNonStandardPorts?: boolean;
  /** When set, any HTTP redirect to a different site (other than direct www.) is rejected. */
  sameSiteHost?: string;
}

function createServerSafeLookup(): net.LookupFunction {
  return (hostname, options, callback) => {
    if (isBlockedHostname(hostname)) {
      callback(new SafetyError('PRIVATE_TARGET', 'Local, private and metadata hostnames are not allowed.'), '', 4);
      return;
    }
    const opts = typeof options === 'number' ? { family: options } : { ...options };
    dnsCb.lookup(hostname, opts, (err, address, family) => {
      if (err) {
        (callback as (e: NodeJS.ErrnoException | null, a?: unknown, f?: number) => void)(err);
        return;
      }
      if (Array.isArray(address)) {
        const bad = address.find((entry) => isPrivateAddress(entry.address));
        if (bad) {
          (callback as (e: Error) => void)(
            new SafetyError('PRIVATE_TARGET', `This hostname resolves to a private or loopback address (${bad.address}).`),
          );
          return;
        }
        (callback as (e: null, a: dnsCb.LookupAddress[]) => void)(null, address);
        return;
      }
      if (typeof address === 'string' && isPrivateAddress(address)) {
        callback(
          new SafetyError('PRIVATE_TARGET', `This hostname resolves to a private or loopback address (${address}).`),
          '',
          family,
        );
        return;
      }
      callback(null, address, family);
    });
  };
}

export async function validateTarget(rawUrl: string, policy: TargetPolicy): Promise<ValidatedTarget> {
  let url: string;
  try {
    url = normalizeUrl(rawUrl);
  } catch (err) {
    throw new SafetyError('INVALID_URL', (err as Error).message);
  }
  const parsed = new URL(url);
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (policy.sameSiteHost && !isSameSiteHost(policy.sameSiteHost, hostname)) {
    throw new SafetyError(
      'CROSS_ORIGIN_REDIRECT',
      `Target redirected off ${policy.sameSiteHost} to ${hostname}. Point LoadParty directly at the final domain.`,
    );
  }
  if (isBlockedHostname(hostname) && !policy.allowPrivateTargets) {
    throw new SafetyError('PRIVATE_TARGET', 'Local, private and metadata hostnames are not allowed.');
  }
  const literal = normalizeIpLiteral(hostname);
  if (net.isIP(literal)) {
    if (!policy.allowPrivateTargets && isPrivateAddress(literal)) {
      throw new SafetyError('PRIVATE_TARGET', 'Private and loopback IP addresses are not allowed.');
    }
    if (!policy.allowPrivateTargets && ![80, 443].includes(port) && !policy.allowNonStandardPorts) {
      throw new SafetyError('PORT_NOT_ALLOWED', 'Only ports 80 and 443 are allowed for public targets.');
    }
    return {
      url,
      hostname,
      origin: parsed.origin,
      addresses: [literal],
      hasIpv6: net.isIPv6(literal),
    };
  }
  if (!policy.allowPrivateTargets && ![80, 443].includes(port) && !policy.allowNonStandardPorts) {
    throw new SafetyError('PORT_NOT_ALLOWED', 'Only ports 80 and 443 are allowed for public targets.');
  }
  let addresses: string[] = [];
  try {
    const found = await dns.lookup(hostname, { all: true, verbatim: true });
    addresses = found.map((a) => a.address);
  } catch {
    if (policy.allowPrivateTargets && isBlockedHostname(hostname)) {
      addresses = ['127.0.0.1'];
    } else {
      throw new SafetyError('DNS_FAILED', `Could not resolve ${hostname}. Check the URL and try again.`);
    }
  }
  if (!addresses.length) throw new SafetyError('DNS_FAILED', `Could not resolve ${hostname}.`);
  if (!policy.allowPrivateTargets && addresses.some(isPrivateAddress)) {
    throw new SafetyError('PRIVATE_TARGET', 'This hostname resolves to a private or loopback address.');
  }
  return { url, hostname, origin: parsed.origin, addresses, hasIpv6: addresses.some((a) => net.isIPv6(a)) };
}

interface RawHttpResult {
  status: number;
  headers: Headers;
  body: Buffer;
}

function lowLevelGet(
  targetUrl: string,
  opts: { allowPrivateTargets: boolean; timeoutMs: number; maxBytes: number; accept: string },
): Promise<RawHttpResult> {
  const u = new URL(targetUrl);
  const mod = u.protocol === 'https:' ? https : http;
  const lookup = opts.allowPrivateTargets ? undefined : createServerSafeLookup();
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: normalizeIpLiteral(u.hostname),
        port: u.port ? Number(u.port) : undefined,
        path: u.pathname + u.search,
        method: 'GET',
        headers: {
          'user-agent': BRAND.botUa,
          accept: opts.accept,
          'accept-encoding': 'gzip, deflate',
        },
        lookup,
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else if (v != null) {
            headers.set(k, v);
          }
        }
        const status = res.statusCode ?? 0;
        if (opts.maxBytes <= 0 || (status >= 300 && status < 400 && headers.get('location'))) {
          res.resume();
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }
        const enc = (res.headers['content-encoding'] ?? '').toLowerCase();
        const stream =
          enc === 'gzip'
            ? res.pipe(zlib.createGunzip())
            : enc === 'deflate'
              ? res.pipe(zlib.createInflate())
              : res;
        const chunks: Buffer[] = [];
        let total = 0;
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          resolve({ status, headers, body: Buffer.concat(chunks) });
        };
        stream.on('data', (chunk: Buffer) => {
          if (finished) return;
          const remaining = opts.maxBytes - total;
          if (remaining <= 0) {
            res.destroy();
            finish();
            return;
          }
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          chunks.push(slice);
          total += slice.length;
          if (total >= opts.maxBytes) {
            res.destroy();
            finish();
          }
        });
        stream.on('end', finish);
        stream.on('close', finish);
        stream.on('error', (err) => {
          if (chunks.length > 0) finish();
          else reject(err);
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(opts.timeoutMs, () => req.destroy(new Error('request timeout')));
    req.end();
  });
}

const REDIRECT_LIMIT = 5;

/** Follow redirects manually and validate every hop (guards against redirect-to-private and DNS-rebinding SSRF). */
export async function validateRedirectChain(
  url: string,
  policy: TargetPolicy,
  timeoutMs = 6000,
): Promise<{ finalUrl: string; redirected: boolean }> {
  let current = normalizeUrl(url);
  let redirected = false;
  for (let i = 0; i < REDIRECT_LIMIT; i++) {
    await validateTarget(current, policy);
    try {
      const res = await lowLevelGet(current, {
        allowPrivateTargets: policy.allowPrivateTargets,
        timeoutMs,
        maxBytes: 0,
        accept: 'text/html,application/xhtml+xml',
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        redirected = true;
        const nextUrl = new URL(location, current).toString();
        if (policy.sameSiteHost && new URL(nextUrl).origin!==new URL(url).origin) throw new SafetyError('CROSS_ORIGIN_REDIRECT','Origin change is not authorised.');
        await validateTarget(nextUrl, policy);
        current = nextUrl;
        continue;
      }
      return { finalUrl: current, redirected };
    } catch (err) {
      if (err instanceof SafetyError) throw err;
      return { finalUrl: current, redirected };
    }
  }
  throw new SafetyError('TOO_MANY_REDIRECTS', 'The target redirects too many times.');
}

export interface FetchPolicy extends TargetPolicy {
  timeoutMs?: number;
  maxBytes?: number;
}

export async function safeFetchText(
  rawUrl: string,
  policy: FetchPolicy,
): Promise<{ finalUrl: string; status: number; text: string; headers: Headers }> {
  let current = normalizeUrl(rawUrl);
  for (let i = 0; i < REDIRECT_LIMIT + 1; i++) {
    await validateTarget(current, policy);
    const res = await lowLevelGet(current, {
      allowPrivateTargets: policy.allowPrivateTargets,
      timeoutMs: policy.timeoutMs ?? 7000,
      maxBytes: policy.maxBytes ?? 512_000,
      accept: 'text/html,application/xhtml+xml,text/plain,*/*',
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString();
      if (policy.sameSiteHost && new URL(current).origin!==new URL(rawUrl).origin) throw new SafetyError('CROSS_ORIGIN_REDIRECT','Verification requires the exact origin.');
      continue;
    }
    return { finalUrl: current, status: res.status, text: res.body.toString('utf8'), headers: res.headers };
  }
  throw new SafetyError('TOO_MANY_REDIRECTS', 'The target redirects too many times.');
}

// ---------------------------------------------------------------------------
// Domain verification
// ---------------------------------------------------------------------------

export function buildDomainInstructions(hostname: string, token: string) {
  return {
    dnsTxt: { name: `${BRAND.verificationDnsPrefix}.${hostname}`, value: `loadparty-verification=${token}` },
    metaTag: `<meta name="${BRAND.verificationMeta}" content="${token}">`,
    wellKnown: { path: BRAND.verificationWellKnown, content: token },
  };
}

export interface VerificationResult {
  verified: boolean;
  method?: 'dns' | 'meta' | 'well-known';
  detail?: string;
}

export async function verifyDomain(
  domain: Pick<DomainRow, 'hostname' | 'origin' | 'token'>,
  policy: TargetPolicy,
): Promise<VerificationResult> {
  const { hostname, origin, token } = domain;
  const expectedKv = `loadparty-verification=${token}`;

  // 1) DNS TXT (skip localhost/dev loopback; DNS won't exist).
  if (!isBlockedHostname(hostname)) {
    try {
      const records = await dns.resolveTxt(`${BRAND.verificationDnsPrefix}.${hostname}`);
      const flat = records.map((chunks) => chunks.join('').trim());
      if (flat.some((rec) => rec === token || rec === expectedKv)) {
        return { verified: true, method: 'dns', detail: `TXT ${BRAND.verificationDnsPrefix}.${hostname}` };
      }
    } catch {
      /* no TXT record — try next method */
    }
  }

  // Enforce same-site redirects so an unowned domain redirecting to an attacker's
  // site cannot pass ownership verification via the attacker's meta/well-known tag.
  const sameSitePolicy: FetchPolicy = { ...policy, sameSiteHost: hostname };

  // 2) HTML meta tag on the origin root.
  try {
    const res = await safeFetchText(`${origin}/`, { ...sameSitePolicy, timeoutMs: 7000, maxBytes: 800_000 });
    if (res.status < 400) {
      const metaRe = new RegExp(
        `<meta[^>]+name=["']${BRAND.verificationMeta}["'][^>]+content=["']${escapeRegex(token)}["']|<meta[^>]+content=["']${escapeRegex(token)}["'][^>]+name=["']${BRAND.verificationMeta}["']`,
        'i',
      );
      if (metaRe.test(res.text)) {
        return { verified: true, method: 'meta', detail: `meta tag on ${origin}/` };
      }
    }
  } catch (err) {
    if (err instanceof SafetyError && err.code === 'PRIVATE_TARGET') throw err;
    /* try well-known */
  }

  // 3) /.well-known/loadparty.txt (exact line match, not arbitrary substring reflection)
  try {
    const res = await safeFetchText(`${origin}${BRAND.verificationWellKnown}`, {
      ...sameSitePolicy,
      timeoutMs: 7000,
      maxBytes: 32_000,
    });
    if (res.status < 400) {
      const lines = res.text.split(/\r?\n/).map((l) => l.trim());
      if (lines.includes(token) || lines.includes(expectedKv)) {
        return { verified: true, method: 'well-known', detail: `${BRAND.verificationWellKnown}` };
      }
    }
  } catch (err) {
    if (err instanceof SafetyError && err.code === 'PRIVATE_TARGET') throw err;
    /* fallthrough */
  }

  return {
    verified: false,
    detail: `No verification found. Add the DNS TXT record, meta tag, or ${BRAND.verificationWellKnown} file, then check again.`,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function instructionsFor(domain: DomainRow) {
  return buildDomainInstructions(domain.hostname, domain.token);
}

export function previewEligible(hostname: string): boolean {
  return isPreviewHost(hostname);
}

// ---------------------------------------------------------------------------
// Simple in-memory rate limiter
// ---------------------------------------------------------------------------

interface RateEntry {
  hits: number[];
}
const rateBuckets = new Map<string, RateEntry>();

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: boolean; retryAfterMs: number; remaining: number } {
  if (limit <= 0 || windowMs <= 0) return { allowed: true, retryAfterMs: 0, remaining: limit };
  const now = Date.now();
  const entry = rateBuckets.get(key) ?? { hits: [] };
  entry.hits = entry.hits.filter((t) => now - t < windowMs);
  if (entry.hits.length >= limit) {
    const oldest = entry.hits[0] ?? now;
    rateBuckets.set(key, entry);
    return { allowed: false, retryAfterMs: Math.max(0, windowMs - (now - oldest)), remaining: 0 };
  }
  entry.hits.push(now);
  rateBuckets.set(key, entry);
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (!v.hits.some((t) => now - t < windowMs)) rateBuckets.delete(k);
    }
  }
  return { allowed: true, retryAfterMs: 0, remaining: Math.max(0, limit - entry.hits.length) };
}

export function resetRateLimits(): void {
  rateBuckets.clear();
}

export { domainOf, formatPercent, hostnameOf, normalizeHostname, originOf };
