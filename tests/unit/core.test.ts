import { describe, expect, it } from 'vitest';
import { resolveProfile, planByName, PLANS } from '../../src/core/profiles.js';
import { percentiles, p75, round } from '../../src/core/stats.js';
import { buildReport } from '../../src/core/report.js';
import type { BrowserSession, RawRunData, ResolvedProfile } from '../../src/core/types.js';
import { isPreviewHost, normalizeUrl, formatBytes, endpointOf } from '../../src/core/format.js';

function session(over: Partial<BrowserSession> = {}): BrowserSession {
  const base: BrowserSession = {
    id: `s-${Math.random().toString(36).slice(2)}`,
    visitorIndex: 0,
    sessionIndex: 0,
    egressIp:'203.0.113.10',
    mobileControls:{device:true,network:true,cpu:true},
    device: 'desktop',
    cohort: 'warm',
    region: 'eu',
    startedAt: 1_700_000_000_000,
    startedSecond: 1,
    durationMs: 1200,
    ok: true,
    status: 200,
    metrics: { ttfbMs: 200, fcpMs: 400, lcpMs: 900, cls: 0.02, tbtMs: 80, longTasks: 1, domContentLoadedMs: 500, loadMs: 1100 },
    lcpElement: { tag: 'img', url: 'https://example.test/images/hero.png', sizeBytes: 1_800_000 },
    requests: {
      total: 10,
      failed: 0,
      bytes: 500_000,
      byType: { document: { count: 1, bytes: 30_000 }, image: { count: 2, bytes: 350_000 }, script: { count: 3, bytes: 100_000 } },
      endpoints: { '/': { requests: 1, failed: 0, statuses: { '200': 1 } }, '/api/availability': { requests: 1, failed: 0, statuses: { '200': 1 } } },
      thirdParties: [{ domain: 'cdn.example.net', count: 2, bytes: 80_000, timeMs: 300 }],
      slowest: [{ url: 'https://example.test/hero.png', type: 'image', status: 200, ms: 500, bytes: 300_000 }],
    },
    errors: [],
    cache: { html: 'HIT', headers: { 'cf-cache-status': 'HIT' } },
  };
  return { ...base, ...over, metrics: { ...base.metrics, ...(over.metrics ?? {}) }, requests: { ...base.requests, ...(over.requests ?? {}) } };
}

function rawData(sessions: BrowserSession[], over: Partial<RawRunData> = {}): RawRunData {
  return {
    jobId: 'job-1',
    probeId: 'probe-1',
    region: 'eu',
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_100_000,
    aborted: false,
    ipModeRequested: 'auto',
    ipModeUsed: 'probe',
    visitorsAssigned: new Set(sessions.map(s=>s.visitorIndex)).size,
    protocolVisitorsAssigned: 0,
    browserSessions: sessions,
    protocol: null,
    timeSeries: [
      { t: 0, active: 5, requests: 10, errors: 0, ttfb: [200, 200, 200, 200, 200] },
      { t: 1, active: 20, requests: 80, errors: 0, ttfb: [200, 200, 200, 200, 200] },
      { t: 2, active: 40, requests: 160, errors: 0, ttfb: [200, 200, 200, 200, 200] },
    ],
    egress: [{ source: '203.0.113.10', family: 'v4', verified: true, observedIp: '203.0.113.10', region: 'eu', role: 'probe' }],
    target: { url: 'https://example.test/', host: 'example.test', addresses: ['203.0.113.5'], hasIpv6: false },
    warnings: [],
    errors: [],
    ...over,
  };
}

const profile: ResolvedProfile = resolveProfile('launch', { visitors: 20, holdSeconds: 60, rampSeconds: 10 }).profile;

describe('profiles', () => {
  it('resolves launch defaults and plan caps', () => {
    const { profile: p } = resolveProfile('launch', { visitors: 80 }, planByName('free'));
    expect(p.browserVisitors).toBe(40);
    expect(p.visitors).toBe(40);
    expect(p.mode).toBe('browser');
    expect(p.mobileShare).toBeCloseTo(0.3);
  });
  it('resolves scale as hybrid with browser + protocol visitors', () => {
    const { profile: p } = resolveProfile('scale', { visitors: 200 }, planByName('pro'));
    expect(p.mode).toBe('hybrid');
    expect(p.browserVisitors).toBe(12);
    expect(p.protocolVisitors).toBe(188);
    expect(p.browserVisitors + p.protocolVisitors).toBe(200);
  });
  it('enforces sandbox limits', () => {
    const { profile: p } = resolveProfile('launch', { visitors: 40, holdSeconds: 120, sandbox: true }, planByName('pro'));
    expect(p.browserVisitors).toBe(5);
    expect(p.holdSeconds).toBe(30);
    expect(p.ipMode).toBe('probe');
  });
  it('supports a faster demo profile', () => {
    const { profile: p } = resolveProfile('launch', { visitors: 24, holdSeconds: 20, rampSeconds: 8, demo: true }, planByName('pro'));
    expect(p.visitors).toBe(24);
    expect(p.holdSeconds).toBe(20);
    expect(p.rampSeconds).toBe(8);
  });
  it('rejects scale on free', () => {
    expect(() => resolveProfile('scale', { visitors: 200 }, planByName('free'))).toThrow(/^Scale is unavailable for this account\. Use a supported browser profile\.$/);
  });
  it('has coherent plan metadata', () => {
    expect(PLANS.map((p) => p.name)).toEqual(['free', 'pro', 'agency']);
    expect(planByName('pro').allowCrowd).toBe(true);
    for (const plan of PLANS.slice(1)) {
      expect(plan.priceMonthly).toBeNull();
      expect(plan.priceLabel).toBe('Administrator assigned');
    }
    expect(planByName('free').allowCrowd).toBe(false);
  });
});

describe('stats', () => {
  it('computes nearest-rank percentiles', () => {
    const p = percentiles([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
    expect(p?.p50).toBe(500);
    expect(p?.p75).toBe(800);
    expect(p?.p95).toBe(1000);
    expect(p?.p99).toBe(1000);
    expect(p?.count).toBe(10);
  });
  it('handles empty and odd samples', () => {
    expect(percentiles([])).toBeNull();
    expect(p75([10, 20, 30, 40])).toBe(30);
    expect(round(1.2345, 2)).toBe(1.23);
  });
});

describe('buildReport', () => {
  it('builds a passing report from healthy sessions', () => {
    const sessions = Array.from({ length: 20 }, (_, i) => session({ visitorIndex: i, startedAt: 1_700_000_000_000 + i * 100, startedSecond: i % 3 }));
    const report = buildReport({ run: { id: 'run1', slug: 'slug', url: 'https://example.test/', host: 'example.test', profile: 'launch', mode: 'browser', visibility: 'private', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_100_000, status: 'completed' }, profile, raw: [rawData(sessions)] });
    expect(report.summary.sessions).toBe(20);
    expect(report.summary.pageSuccessRate).toBe(1);
    expect(report.summary.uniqueIps).toBe(1);
    expect(report.summary.ttfb?.p50).toBe(200);
    expect(report.run.verdict).toBe('pass');
    expect(report.findings).toEqual([]);
    expect(report.regions[0]?.region).toBe('EU');
    expect(report.timeSeries.length).toBe(3);
    expect(report.devices.mobile.sessions).toBe(0);
    expect(report.provenance.ips[0]?.ip).toBe('203.0.113.10');
  });

  it('flags endpoint failures and returns caveats/fail appropriately', () => {
    const failSessions = Array.from({ length: 20 }, (_, i) => {
      const failed = i < 8;
      return session({
        visitorIndex: i,
        startedAt: 1_700_000_000_000 + i * 100,
        startedSecond: i % 3,
        requests: {
          total: 10,
          failed: failed ? 1 : 0,
          bytes: 500_000,
          byType: { image: { count: 2, bytes: 300_000 } },
          endpoints: { '/': { requests: 1, failed: 0, statuses: { '200': 1 } }, '/api/availability': { requests: 1, failed: failed ? 1 : 0, statuses: failed ? { '429': 1 } : { '200': 1 } } },
          thirdParties: [],
          slowest: [],
        },
        errors: failed ? [{ kind: 'http', status: 429, url: 'https://example.test/api/availability' }] : [],
      });
    });
    const report = buildReport({ run: { id: 'run2', slug: 'slug2', url: 'https://example.test/', host: 'example.test', profile: 'launch', mode: 'browser', visibility: 'public', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_100_000, status: 'completed' }, profile, raw: [rawData(failSessions, { timeSeries: [{ t: 0, active: 5, requests: 10, errors: 0, ttfb: [150] }, { t: 1, active: 20, requests: 40, errors: 0, ttfb: [200] }, { t: 2, active: 40, requests: 40, errors: 8, ttfb: [900] }] })] });
    expect(report.summary.failedRequests).toBe(8);
    expect(report.summary.requestFailureRate).toBeCloseTo(0.04, 2);
    expect(report.errors.endpoints[0]?.endpoint).toBe('/api/availability');
    expect(report.errors.endpoints[0]?.failures).toBe(8);
    expect(report.errors.breakdown.find((b) => b.status === 429)?.count).toBe(8);
    expect(report.findings.some((f) => f.category === 'api')).toBe(true);
    expect(report.findings[0]?.title).toContain('/api/availability');
    expect(['caveats', 'fail']).toContain(report.run.verdict);
    expect(report.checks.some((c) => c.name === 'Worst endpoint')).toBe(true);
  });

  it('marks blocked targets as inconclusive', () => {
    const blocked = Array.from({ length: 10 }, (_, i) => session({ visitorIndex: i, status: 403, ok: false, errors: [{ kind: 'http', status: 403, url: 'https://example.test/' }], requests: { ...session().requests, failed: 1, endpoints: { '/': { requests: 1, failed: 1, statuses: { '403': 1 } } } } }));
    const report = buildReport({ run: { id: 'run3', slug: 'slug3', url: 'https://example.test/', host: 'example.test', profile: 'launch', mode: 'browser', visibility: 'public', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_100_000, status: 'completed' }, profile, raw: [rawData(blocked)] });
    expect(report.run.verdict).toBe('inconclusive');
    expect(report.findings.some((f) => f.category === 'blocked')).toBe(true);
  });

  it('handles empty data without NaNs or crashes', () => {
    const report = buildReport({ run: { id: 'run4', slug: 'slug4', url: 'https://example.test/', host: 'example.test', profile: 'launch', mode: 'browser', visibility: 'private', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_100_000, status: 'failed' }, profile, raw: [] });
    expect(report.run.verdict).toBe('inconclusive');
    expect(JSON.stringify(report)).not.toContain('NaN');
    expect(report.summary.sessions).toBe(0);
  });

  it('aggregates regions, devices, cold cohort and mobile LCP findings', () => {
    const cold = session({ visitorIndex: 0, cohort: 'cold', region: 'eu', metrics: { ttfbMs: 900, lcpMs: 1700, cls: 0.01, tbtMs: 50 }, device: 'desktop' });
    const cold2 = session({ visitorIndex: 1, cohort: 'cold', region: 'eu', metrics: { ttfbMs: 950, lcpMs: 1750, cls: 0.01, tbtMs: 50 }, device: 'desktop' });
    const mobile = Array.from({ length: 6 }, (_, i) => session({ visitorIndex: 10 + i, device: 'mobile', region: i < 3 ? 'eu' : 'us', metrics: { ttfbMs: 300, lcpMs: 3900, cls: 0.02, tbtMs: 420 }, lcpElement: { tag: 'img', url: 'https://example.test/images/hero.png', sizeBytes: 1_800_000 } }));
    const desktop = Array.from({ length: 10 }, (_, i) => session({ visitorIndex: 20 + i, device: 'desktop', region: 'eu', metrics: { ttfbMs: 250, lcpMs: 1800, cls: 0.02, tbtMs: 100 } }));
    const report = buildReport({ run: { id: 'run5', slug: 'slug5', url: 'https://example.test/', host: 'example.test', profile: 'launch', mode: 'browser', visibility: 'public', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_100_000, status: 'completed' }, profile, raw: [rawData([cold, cold2, ...mobile, ...desktop])] });
    expect(report.regions.map((r) => r.region)).toEqual(['EU', 'US']);
    expect(report.devices.mobile.sessions).toBe(6);
    expect(report.devices.desktop.sessions).toBe(12);
    expect(report.cohorts.cold.sessions).toBe(5);
    expect(report.findings.some((f) => f.id === 'mobile-lcp')).toBe(true);
    expect(report.findings.some((f) => f.id === 'cold-start')).toBe(true);
    expect(report.findings.find((f) => f.id === 'mobile-lcp')?.title).toContain('hero image');
    expect(report.summary.lcpMobile?.p75).toBeGreaterThan(3000);
  });
});

describe('format helpers', () => {
  it('normalizes URLs and detects preview hosts', () => {
    expect(normalizeUrl('example.test')).toBe('https://example.test/');
    expect(normalizeUrl('http://localhost:4310/demo-site/')).toBe('http://localhost:4310/demo-site/');
    expect(() => normalizeUrl('ftp://example.test')).toThrow();
    expect(() => normalizeUrl('https://user:pass@example.test')).toThrow();
    expect(isPreviewHost('foo.vercel.app')).toBe(true);
    expect(isPreviewHost('my-site.com')).toBe(false);
    expect(formatBytes(1_500_000)).toBe('1.4 MB');
    expect(endpointOf('https://x.test/api/a?b=1')).toBe('/api/a');
  });
});
