import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JobSpec, ResolvedProfile } from '../../src/core/types.js';
import { newId } from '../../src/core/format.js';
import { runJob } from '../../src/engine/index.js';
import { startFixture, type Fixture } from './fixture.js';

function baseProfile(overrides: Partial<ResolvedProfile> = {}): ResolvedProfile {
  return {
    name: 'launch',
    mode: 'browser',
    visitors: 4,
    browserVisitors: 4,
    protocolVisitors: 0,
    rampSeconds: 0,
    holdSeconds: 10,
    downSeconds: 5,
    mobileShare: 0.3,
    coldCohort: 2,
    dwellSeconds: 2,
    thinkMinSeconds: 3,
    thinkMaxSeconds: 8,
    ipMode: 'probe',
    abort: { errorRate: 0.9, p95TtfbMs: 10_000, windowSeconds: 10 },
    sessionTimeoutMs: 35_000,
    ...overrides,
  };
}

function makeJob(o: { profile: ResolvedProfile; targetUrl: string; echoUrl: string } & Partial<JobSpec>): JobSpec {
  const { profile, targetUrl, echoUrl, ...rest } = o;
  return {
    jobId: newId('job'),
    runId: newId('run'),
    targetUrl,
    profile,
    region: 'local',
    visitorStart: 0,
    visitors: profile.browserVisitors,
    protocolVisitors: profile.protocolVisitors,
    coldSessions: profile.coldCohort,
    mobileShare: profile.mobileShare,
    ipMode: profile.ipMode,
    echoUrl,
    allowPrivateTargets: true,
    deadlineAt: Date.now() + 120_000,
    abortPolicy: profile.abort,
    ...rest,
  };
}

let fixture: Fixture | undefined;
let closed = false;
beforeAll(async () => {
  fixture = await startFixture();
});
afterAll(async () => {
  if (fixture && !closed) {
    closed = true;
    await fixture.close();
  }
});
const fx = (): Fixture => fixture!;

describe('probe engine', () => {
  it('runs a browser job end-to-end', async () => {
    const profile = baseProfile();
    const job = makeJob({ profile, targetUrl: fx().ipv4Url, echoUrl: fx().echoUrl });
    const raw = await runJob(job, {});

    expect(raw.browserSessions.length).toBeGreaterThanOrEqual(profile.browserVisitors);
    expect(raw.ipModeUsed).toBe('probe');
    const s = raw.browserSessions[0]!;
    expect(s.ok).toBe(true);
    expect(s.metrics.ttfbMs).toBeGreaterThan(0);
    expect(s.metrics.lcpMs).toBeGreaterThan(0);
    expect(s.requests.total).toBeGreaterThan(0);
    expect(Object.keys(s.requests.endpoints).length).toBeGreaterThan(0);
    expect(s.requests.byType.document?.count).toBeGreaterThan(0);
    expect(s.lcpElement?.tag).toBeTruthy();
    expect(raw.timeSeries.length).toBeGreaterThan(0);
    expect(raw.screenshots?.desktop).toMatch(/^data:image\/jpeg;base64,/);
    expect(raw.target.host).toBe('127.0.0.1');
  }, 120_000);

  it('verifies crowd egress sources through the echo endpoint', async () => {
    process.env.EGRESS_SOURCES = '127.0.0.1,::1';
    try {
      const profile = baseProfile({ browserVisitors: 2, visitors: 2, coldCohort: 1, mobileShare: 0, ipMode: 'crowd', holdSeconds: 8 });
      const job = makeJob({ profile, targetUrl: fx().url, echoUrl: fx().echoUrl, ipMode: 'crowd' });
      const raw = await runJob(job, {});

      expect(raw.ipModeUsed).toBe('crowd');
      expect(raw.egress.length).toBe(2);
      const observed = raw.egress.map((e) => e.observedIp).filter((v): v is string => !!v);
      expect(new Set(observed).size).toBe(2);
      expect(raw.egress.every((e) => e.verified)).toBe(true);
      expect(raw.egress.some((e) => e.family === 'v6')).toBe(true);
    } finally {
      delete process.env.EGRESS_SOURCES;
    }
  }, 120_000);

  it('aborts when shouldAbort returns true', async () => {
    const profile = baseProfile({ browserVisitors: 3, visitors: 3, holdSeconds: 60, dwellSeconds: 1, mobileShare: 0 });
    const job = makeJob({ profile, targetUrl: fx().ipv4Url, echoUrl: fx().echoUrl });
    let ticks = 0;
    const raw = await runJob(job, {
      shouldAbort: () => {
        ticks++;
        return ticks >= 2;
      },
    });

    expect(raw.aborted).toBe(true);
    expect(raw.abortReason).toBe('user');
  }, 120_000);

  it('runs a hybrid browser + protocol job', async () => {
    const profile = baseProfile({
      name: 'scale',
      mode: 'hybrid',
      browserVisitors: 2,
      protocolVisitors: 6,
      visitors: 8,
      coldCohort: 1,
      holdSeconds: 8,
      dwellSeconds: 1,
    });
    const job = makeJob({ profile, targetUrl: fx().ipv4Url, echoUrl: fx().echoUrl, ipMode: 'probe' });
    const raw = await runJob(job, {});

    expect(raw.browserSessions.length).toBeGreaterThan(0);
    expect(raw.protocol).not.toBeNull();
    expect(raw.protocol!.iterations).toBeGreaterThan(0);
    expect(raw.protocol!.requests).toBeGreaterThan(0);
    expect(raw.protocol!.htmlTtfbSamples.length).toBeGreaterThan(0);
    expect(raw.protocol!.statusCounts['200']).toBeGreaterThan(0);
    expect(raw.visitorsAssigned).toBe(8);
    expect(raw.protocolVisitorsAssigned).toBe(6);
  }, 120_000);

  it('exact-count EU mode: one real Chrome page view per visitor with consistent EU personas', async () => {
    const before = fx().seen.length;
    const profile = baseProfile({
      visitors: 6,
      browserVisitors: 6,
      coldCohort: 6,
      rampSeconds: 2,
      holdSeconds: 6,
      mobileShare: 0.34,
      maxSessionsPerVisitor: 1,
      retryTransient: true,
    });
    const job = makeJob({ profile, targetUrl: fx().ipv4Url, echoUrl: fx().echoUrl, region: 'eu' });
    const raw = await runJob(job, {});

    // Exactly one session per visitor, all successful.
    expect(raw.browserSessions.length).toBe(6);
    expect(raw.browserSessions.every((s) => s.ok && s.status === 200)).toBe(true);
    expect(new Set(raw.browserSessions.map((s) => s.visitorIndex)).size).toBe(6);
    for (const s of raw.browserSessions) {
      expect(s.persona).toBeTruthy();
      expect(s.persona!.timezoneId).toMatch(/^Europe\//);
    }

    // What the target server actually saw: 6 top-level document loads that look like regular Chrome.
    const docs = fx()
      .seen.slice(before)
      .filter((r) => r.path === '/' && r.headers['sec-fetch-dest'] === 'document');
    expect(docs.length).toBe(6);
    for (const d of docs) {
      const ua = String(d.headers['user-agent'] ?? '');
      const ch = String(d.headers['sec-ch-ua'] ?? '');
      expect(ua).toMatch(/Chrome\/\d+\.0\.0\.0/);
      expect(ua).not.toMatch(/Headless/i);
      expect(ch).toContain('"Google Chrome"');
      expect(ch).not.toMatch(/Headless/i);
      const al = String(d.headers['accept-language'] ?? '');
      expect(al).toMatch(/^[a-z]{2}-[A-Z]{2}/);
      expect(al).toMatch(/;q=0\.9/);
      expect(d.headers['x-loadparty-run']).toBeUndefined();
    }
  }, 120_000);
});
