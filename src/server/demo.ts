import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Context } from 'hono';
import { escapeAttr } from '../core/format.js';
import type { Config } from './config.js';
import type { Db, DomainRow } from './db.js';

export interface DemoState {
  windowStart: number;
  windowCount: number;
  coldLeft: number;
  inFlight: number;
  total: number;
  errors: number;
  lastRequestAt: number;
}

const state: DemoState = {
  windowStart: 0,
  windowCount: 0,
  coldLeft: 4,
  inFlight: 0,
  total: 0,
  errors: 0,
  lastRequestAt: 0,
};

export function resetDemoState(): void {
  state.windowStart = 0;
  state.windowCount = 0;
  state.coldLeft = 4;
  state.inFlight = 0;
  state.total = 0;
  state.errors = 0;
  state.lastRequestAt = 0;
}

export function demoState(): DemoState {
  return state;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const DEMO_LIMITS = {
  windowMs: 10_000,
  windowRequests: 12,
  maxInFlight: 12,
  coldStartRequests: 4,
  coldStartDelayMs: 600,
  normalDelayMs: 80,
};

/**
 * Deliberately fragile availability endpoint for the demo target.
 * - Allows 12 requests per 10s window, then returns 429 (like a free-tier quota).
 * - Simulates a 4-request cold start (600ms) and a small DB pool.
 * At 24 concurrent visitors this produces realistic partial failures.
 */
export async function handleDemoAvailability(c: Context): Promise<Response> {
  const now = Date.now();
  state.total++;
  state.lastRequestAt = now;
  if (now - state.windowStart > DEMO_LIMITS.windowMs) {
    state.windowStart = now;
    state.windowCount = 0;
  }
  state.windowCount++;
  if (state.windowCount > DEMO_LIMITS.windowRequests) {
    state.errors++;
    c.header('Retry-After', '3');
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'rate_limited', message: 'Too many requests — please try again in a few seconds.' }, 429);
  }
  if (state.inFlight >= DEMO_LIMITS.maxInFlight) {
    state.errors++;
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'pool_exhausted', message: 'Availability service is busy. Try again in a moment.' }, 503);
  }
  state.inFlight++;
  try {
    let cold = false;
    if (state.coldLeft > 0) {
      state.coldLeft--;
      cold = true;
      await sleep(DEMO_LIMITS.coldStartDelayMs);
    } else {
      await sleep(DEMO_LIMITS.normalDelayMs);
    }
    c.header('Cache-Control', 'no-store');
    c.header(
      'Server-Timing',
      `app;dur=${cold ? DEMO_LIMITS.coldStartDelayMs : DEMO_LIMITS.normalDelayMs}, cold;desc="${cold ? 'yes' : 'no'}"`,
    );
    return c.json({
      slots: 27 - (state.total % 9),
      waitlist: 1284,
      coldStart: cold,
      checkedAt: new Date().toISOString(),
    });
  } finally {
    state.inFlight = Math.max(0, state.inFlight - 1);
  }
}

export async function serveDemoHtml(c: Context, config: Config, db: Db, rootDir = process.cwd()): Promise<Response> {
  let html = await readFile(resolve(rootDir, 'public/demo/index.html'), 'utf8');
  // Dev/local convenience: only already-verified local demo hosts emit their meta tag.
  if (config.allowPrivateTargets) {
    const hostHeader = (c.req.header('host') ?? '').split(':')[0]?.toLowerCase() ?? '';
    const row = findDomainByHostname(db, hostHeader);
    if (row && row.verified) {
      html = html.replace(
        '<!-- LOADPARTY_VERIFY -->',
        `<meta name="${escapeAttr(config.brand.verificationMeta)}" content="${escapeAttr(row.token)}">`,
      );
    }
  }
  c.header('Cache-Control', 'no-store');
  return c.html(html);
}

export function findDomainByHostname(db: Db, hostname: string): DomainRow | undefined {
  return db
    .prepare('SELECT * FROM domains WHERE hostname = ? ORDER BY verified DESC, created_at DESC LIMIT 1')
    .get(hostname) as unknown as DomainRow | undefined;
}
