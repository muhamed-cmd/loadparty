import type {
  CheckResult,
  CohortReport,
  DeviceReport,
  EgressReportItem,
  EndpointReport,
  ErrorBreakdownItem,
  ErrorReport,
  Finding,
  MethodReport,
  Percentiles,
  Provenance,
  RegionReport,
  ReportSummary,
  ReportTimePoint,
  ResourcesReport,
  RunReport,
} from '../../src/core/types.js';

function pc(p50: number, p75: number, p95: number, p99: number, min: number, max: number, mean: number, count: number): Percentiles {
  return { p50, p75, p95, p99, min, max, mean, count };
}

const SAMPLE_START = Date.parse('2026-12-17T14:32:00.000Z');
function iso(msOffsetFromStart: number): string {
  return new Date(SAMPLE_START + msOffsetFromStart).toISOString();
}

function series(): ReportTimePoint[] {
  const out: ReportTimePoint[] = [];
  for (let t = 0; t <= 150; t++) {
    let active: number;
    if (t <= 30) active = Math.round((40 * t) / 30);
    else if (t <= 120) active = 40;
    else active = Math.max(0, Math.round((40 * (150 - t)) / 30));
    const frac = active / 40;
    const p95 = Math.round(320 + 960 * Math.min(1, frac));
    const errorRate = t >= 21 && active >= 28 ? 0.02 : 0;
    const rps = active > 0 ? Math.round(active * 1.7) : 0;
    out.push({ t, active, rps, p95TtfbMs: active > 0 ? p95 : null, errorRate });
  }
  return out;
}

function egress(prefix: string, count: number, region: string, source: string, startSessions: number): EgressReportItem[] {
  return Array.from({ length: count }, (_, i) => ({
    ip: `${prefix}.${i + 1}`,
    source,
    family: 'v4' as const,
    verified: true,
    regions: [region],
    role: 'probe' as const,
    sessions: startSessions + (i % 5),
  }));
}

function mockShot(w: number, h: number, title: string, dark = false): string {
  const bg = dark ? '#0e1726' : '#f7f5ff';
  const fg = dark ? '#eef2ff' : '#172036';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6254f5"/><stop offset="100%" stop-color="#9b90ff"/></linearGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="${bg}"/>` +
    `<rect width="${w}" height="40" fill="${dark ? '#0b1322' : '#ffffff'}" opacity=".85"/>` +
    `<circle cx="18" cy="20" r="5" fill="#6254f5"/>` +
    `<rect x="30" y="17" width="70" height="6" rx="3" fill="${dark ? '#334155' : '#dfe3ec'}"/>` +
    `<text x="16" y="${Math.round(h * 0.34)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.055)}" font-weight="700" fill="${fg}">${title}</text>` +
    `<text x="16" y="${Math.round(h * 0.34) + Math.round(w * 0.045)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.022)}" fill="${dark ? '#94a3b8' : '#5d6879'}">Plan, write and ship without the tab chaos.</text>` +
    `<rect x="16" y="${Math.round(h * 0.34) + Math.round(w * 0.06)}" width="${Math.round(w * 0.28)}" height="${Math.round(w * 0.055)}" rx="${Math.round(w * 0.02)}" fill="#0d1526"/>` +
    `<text x="${Math.round(16 + w * 0.06)}" y="${Math.round(h * 0.34) + Math.round(w * 0.06) + Math.round(w * 0.018)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.02)}" font-weight="700" fill="#ffffff">Join the waitlist</text>` +
    `<rect x="${Math.round(w * 0.58)}" y="${Math.round(h * 0.22)}" width="${Math.round(w * 0.3)}" height="${Math.round(h * 0.42)}" rx="12" fill="#ffffff" stroke="#e3e7ef"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.26)}" width="${Math.round(w * 0.24)}" height="${Math.round(h * 0.18)}" rx="8" fill="url(#g)"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.48)}" width="${Math.round(w * 0.2)}" height="6" rx="3" fill="#dfe3ec"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.54)}" width="${Math.round(w * 0.14)}" height="5" rx="2.5" fill="#eaedf3"/>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const SAMPLE_LABEL = 'Sample report';

export function sampleReport(): RunReport {
  const regions: RegionReport[] = [
    {
      region: 'EU', visitors: 20, sessions: 84, pageSuccessRate: 1, p95TtfbMs: 720,
      p75LcpMobileMs: 3600, p75LcpDesktopMs: 1900, p95Ttfb: pc(280, 720, 1280, 2100, 150, 2400, 720, 84),
      failedRequests: 47, requests: 4100, requestFailureRate: 0.0115, ips: egress('198.51.100', 20, 'EU', 'GCP e2-medium', 0).map((e) => e.ip),
    },
    {
      region: 'US', visitors: 12, sessions: 50, pageSuccessRate: 1, p95TtfbMs: 950,
      p75LcpMobileMs: 3800, p75LcpDesktopMs: 1950, p95Ttfb: pc(360, 950, 1700, 2600, 180, 3000, 950, 50),
      failedRequests: 65, requests: 3400, requestFailureRate: 0.0191, ips: egress('203.0.113', 12, 'US', 'GCP e2-medium', 0).map((e) => e.ip),
    },
    {
      region: 'APAC', visitors: 8, sessions: 34, pageSuccessRate: 1, p95TtfbMs: 1710,
      p75LcpMobileMs: 3900, p75LcpDesktopMs: 2000, p95Ttfb: pc(520, 1710, 2600, 3400, 240, 3800, 1710, 34),
      failedRequests: 65, requests: 2342, requestFailureRate: 0.0278, ips: egress('192.0.2', 8, 'APAC', 'GCP e2-medium', 0).map((e) => e.ip),
    },
  ];

  const summary: ReportSummary = {
    visitorsRequested: 40, protocolIterations: 0, protocolRequests: 0,
    browserVisitors: 40, protocolVisitors: 0, sessions: 168, pageSuccessRate: 1, cleanSessions: 40,
    requests: 9842, failedRequests: 177, requestFailureRate: 0.018, jsErrors: 0,
    ttfb: pc(380, 640, 1280, 2940, 120, 4100, 640, 168), protocolTtfb: null,
    lcpDesktop: pc(1200, 1900, 2400, 3100, 800, 4200, 1900, 120),
    lcpMobile: pc(2400, 3900, 4600, 5200, 1800, 5600, 3900, 48),
    lcpAll: pc(1500, 2500, 3600, 4800, 800, 5600, 2500, 168),
    clsAll: pc(0.02, 0.06, 0.14, 0.28, 0, 0.4, 0.06, 168),
    clsDesktop: pc(0.02, 0.05, 0.12, 0.24, 0, 0.35, 0.05, 120),
    clsMobile: pc(0.03, 0.07, 0.18, 0.34, 0.01, 0.4, 0.07, 48),
    tbtDesktop: pc(40, 120, 260, 420, 0, 600, 120, 120),
    tbtMobile: pc(180, 420, 680, 900, 80, 1100, 420, 48),
    bytesMedian: 2_600_000, bytesP95: 4_200_000, requestsPerSession: 59,
    uniqueIps: 40, verifiedIps: 40, coldP95TtfbMs: 2100, warmP95TtfbMs: 1200,
    peakActive: 40, concurrencyRise: 4,
  };

  const devices: { desktop: DeviceReport; mobile: DeviceReport } = {
    desktop: { sessions: 120, visitors: 40, lcp: pc(1200, 1900, 2400, 3100, 800, 4200, 1900, 120), cls: pc(0.02, 0.05, 0.12, 0.24, 0, 0.35, 0.05, 120), tbt: pc(40, 120, 260, 420, 0, 600, 120, 120), ttfb: pc(340, 580, 1180, 2400, 120, 3200, 580, 120), pageSuccessRate: 1, requestFailureRate: 0.016 },
    mobile: { sessions: 48, visitors: 40, lcp: pc(2400, 3900, 4600, 5200, 1800, 5600, 3900, 48), cls: pc(0.03, 0.07, 0.18, 0.34, 0.01, 0.4, 0.07, 48), tbt: pc(180, 420, 680, 900, 80, 1100, 420, 48), ttfb: pc(420, 760, 1520, 3300, 200, 4100, 760, 48), pageSuccessRate: 1, requestFailureRate: 0.021 },
  };

  const cohorts: { cold: CohortReport; warm: CohortReport } = {
    cold: { sessions: 5, ttfb: pc(1400, 2100, 2100, 2600, 900, 2800, 2100, 5), lcp: pc(2200, 3400, 4200, 5000, 1800, 5200, 3400, 5), requestFailureRate: 0.02 },
    warm: { sessions: 163, ttfb: pc(300, 640, 1200, 2000, 120, 2500, 640, 163), lcp: pc(1400, 2400, 3500, 4700, 800, 5500, 2400, 163), requestFailureRate: 0.017 },
  };

  const breakdown: ErrorBreakdownItem[] = [
    { label: '429 rate limited', status: 429, count: 71 },
    { label: '500 server error', status: 500, count: 46 },
    { label: 'Network / timeout', count: 60 },
  ];
  const endpoints: EndpointReport[] = [
    { endpoint: '/api/availability', requests: 168, failures: 117, failureRate: 0.696, statuses: { '200': 51, '429': 71, '500': 46 } },
    { endpoint: '/api/waitlist', requests: 168, failures: 0, failureRate: 0, statuses: { '200': 168 } },
    { endpoint: '/', requests: 168, failures: 0, failureRate: 0, statuses: { '200': 168 } },
  ];
  const errors: ErrorReport = { failedRequests: 177, jsErrors: 0, breakdown, endpoints, jsSamples: [] };

  const resources: ResourcesReport = {
    byType: [
      { type: 'image', count: 1240, bytes: 1_820_000 },
      { type: 'script', count: 590, bytes: 520_000 },
      { type: 'font', count: 96, bytes: 180_000 },
      { type: 'stylesheet', count: 130, bytes: 64_000 },
      { type: 'document', count: 168, bytes: 38_000 },
    ],
    thirdParties: [
      { domain: 'widget.intercom.io', count: 620, bytes: 310_000, timeMs: 42_000 },
      { domain: 'www.google-analytics.com', count: 168, bytes: 34_000, timeMs: 6_000 },
    ],
    slowest: [
      { url: 'https://northstar.studio/images/hero-workspace.png', type: 'image', status: 200, ms: 3240, bytes: 1_842_000 },
      { url: 'https://widget.intercom.io/loader.js', type: 'script', status: 200, ms: 2100, bytes: 310_000 },
      { url: 'https://northstar.studio/main.9f2a.js', type: 'script', status: 200, ms: 640, bytes: 520_000 },
    ],
    lcpElements: [{ label: 'img /images/hero-workspace.png', count: 48, bytes: 1_842_000, tag: 'img' }],
    cacheStatuses: [{ label: 'MISS', count: 5 }, { label: 'HIT', count: 163 }],
    pageWeightLabel: '2.6 MB',
  };

  const findings: Finding[] = [
    {
      id: 'endpoint-/api/availability', severity: 'high', category: 'api',
      title: 'Stop `/api/availability` from failing under load',
      body: 'Every session calls this endpoint on load. Once ~28 visitors were active, it returned 429s, then 500s: 117 of 168 calls failed. The page still rendered, but the availability widget was broken for most visitors.',
      evidence: ['117 / 168 calls failed (69.6%) · 71 × 429, 46 × 500', 'First failure at ~28 concurrent visitors · 21s into the run', 'Affected all regions · 40 source IPs'],
      fix: 'Add a 30–60s edge cache or short-TTL store for availability, add jittered retry + graceful fallback UI, and raise or queue around the limit that starts at ~28 concurrent visitors.',
      prompt: 'Add a 30–60s cache and a jittered retry + fallback UI to GET /api/availability. It returns 429/500 when ~28 visitors load the page concurrently. Move the slow third-party call off the critical path and add a test that simulates 40 concurrent requests.',
      expected: 'Endpoint failure rate → <1% under the same load', effort: '1–2 hours', owner: 'API',
    },
    {
      id: 'mobile-lcp', severity: 'high', category: 'frontend',
      title: 'Replace the 1.8 MB hero PNG with responsive AVIF/WebP',
      body: 'The mobile LCP element is the hero image /images/hero-workspace.png (1,842 KB). On Slow 4G it lands at 3.9s; desktop is 1.9s. CLS is fine (0.06), so this is purely image weight.',
      evidence: ['Mobile LCP p75 3.9s (target <2.5s) · 48 mobile sessions', 'Desktop LCP p75 1.9s · LCP element: img /images/hero-workspace.png (1.8 MB)', 'Page weight median 2.6 MB'],
      fix: 'Export AVIF/WebP at 960/1440/1920w with srcset + sizes, add fetchpriority="high" and preload the hero, keep width/height set, and target <200 KB on mobile. Do not lazy-load the LCP image.',
      prompt: 'Optimize /images/hero-workspace.png for mobile: export AVIF/WebP at 960/1440/1920w, use srcset + sizes, add fetchpriority="high" and a preload hint, keep width/height set. Target <200 KB on mobile; do not lazy-load the LCP image.',
      expected: 'Mobile LCP 3.9s → ~1.8–2.4s', effort: '30–60 min', owner: 'frontend',
    },
    {
      id: 'cold-start', severity: 'medium', category: 'caching',
      title: 'Warm the first wave / cache HTML at the edge',
      body: 'The first 5 sessions (cold cohort) saw p95 TTFB 2.1s; warm sessions saw 1.2s. That is consistent with a function cold start or cache miss on the first wave — exactly when launch-day visitors arrive.',
      evidence: ['Cold cohort p95 TTFB 2.1s (5 sessions) vs warm 1.2s (163 sessions)', 'HTML cache: MISS × 5 · HIT × 163'],
      fix: 'Cache the rendered HTML at the edge (short TTL + stale-while-revalidate), or keep the serverless function warm during launch. Add a warm-up request to your launch checklist, then run a second test.',
      prompt: 'Cache the rendered HTML at the edge (short TTL with stale-while-revalidate) or keep the serverless function warm during launch. Add a warm-up request before launch and re-run the load test.',
      expected: 'Cold p95 2.1s → <1.3s', effort: '1 hour', owner: 'platform',
    },
    {
      id: 'third-party', severity: 'low', category: 'third-party',
      title: 'Defer the chat widget and trim third-party JS',
      body: 'The chat widget is the largest third party (310 KB, 60 network timeouts) and contributes to a 420 ms mobile TBT. It is not needed before first interaction.',
      evidence: ['Chat widget 310 KB / 60 failed requests', 'Mobile TBT p75 420ms', 'Third parties ≈ 12% of page weight'],
      fix: 'Load the chat widget on click/idle, after LCP; self-host fonts; review the remaining tags.',
      prompt: 'Defer non-critical third-party scripts until after LCP or user interaction, self-host fonts, and remove unused tags. Re-check mobile TBT and LCP.',
      expected: 'Lower mobile TBT and less main-thread contention', effort: '30 min', owner: 'frontend',
    },
  ];

  const checks: CheckResult[] = [
    { name: 'Page availability', status: 'pass', value: '168/168 sessions loaded', detail: 'Did the main HTML document load?' },
    { name: 'Request failures', status: 'warn', value: '1.8% (177 of 9842)', detail: 'All HTTP requests returning 4xx/5xx or failing at the network layer.' },
    { name: 'p95 TTFB', status: 'warn', value: '1.28s', detail: 'p50 380ms · p99 2.94s · target <1.2s under load' },
    { name: 'Mobile LCP p75', status: 'warn', value: '3.9s', detail: 'target <2.5s · 48 mobile-emulated sessions' },
    { name: 'Desktop LCP p75', status: 'pass', value: '1.9s', detail: 'target <2.0s' },
    { name: 'CLS p75', status: 'pass', value: '0.06', detail: 'target <0.10' },
    { name: 'Worst endpoint', status: 'fail', value: '/api/availability · 69.6% failed', detail: '117 of 168 calls failed (71 × 429, 46 × 500)' },
    { name: 'Cold vs warm cohort', status: 'warn', value: 'cold p95 2.1s vs warm 1.2s', detail: 'First-wave cold starts and CDN misses vs steady state.' },
  ];

  const provenance: Provenance = {
    ipMode: 'crowd', ipModeUsed: 'crowd', requestedVisitors: 40, browserVisitors: 40, protocolVisitors: 0,
    uniqueIps: 40, verifiedIps: 40, ipFamilies: { v4: 40, v6: 0 },
    ips: [...egress('198.51.100', 20, 'EU', 'GCP e2-medium', 3), ...egress('203.0.113', 12, 'US', 'GCP e2-medium', 3), ...egress('192.0.2', 8, 'APAC', 'GCP e2-medium', 3)],
    regions: ['EU', 'US', 'APAC'], mobileShare: 0.3, coldCohort: 5,
    throttling: '30% of browser visitors are mobile-emulated (Slow 4G: 150ms RTT / 1.6 Mbps down, 4× CPU slowdown); desktop sessions are unthrottled.',
    cacheNote: 'First 5 browser sessions are the cold cohort; the rest are warm. The CDN was not purged; cache headers are reported.',
    notes: ['40 browser visitors shared 40 verified source IPs.', 'Crowd run produced 40 unique IPs for 40 visitors.'],
  };

  const method: MethodReport = {
    toolVersion: '0.1.0', profileName: 'crowd', rampSeconds: 30, holdSeconds: 120, downSeconds: 15,
    startedAt: iso(0), finishedAt: iso(165_000), totalDurationMs: 165_000,
    targetUrl: 'https://northstar.studio', targetAddresses: ['104.21.44.10', '104.21.44.11'], hasIpv6: false,
    probeRegions: ['EU', 'US', 'APAC'],
    notes: [
      'Indicative single run: repeat or use a 3-run median for confident p95/p99 and before/after claims.',
      'Datacenter IPs, not residential visitors: analytics may filter this traffic and some WAFs may challenge it.',
      'Mobile is emulated (throttled CPU/network), not a real device; TBT/long tasks are a lab proxy for INP.',
      'Only the tested page and its subresources were exercised; no logins, forms or destructive actions were performed.',
    ],
  };

  return {
    version: '1.0',
    generatedAt: iso(170_000),
    run: {
      id: 'sample', slug: 'sample', url: 'https://northstar.studio', host: 'northstar.studio', label: SAMPLE_LABEL,
      profile: 'crowd', mode: 'crowd', verdict: 'caveats', status: 'completed', visibility: 'public',
      sandbox: false, startedAt: iso(0), finishedAt: iso(165_000), durationMs: 165_000,
      regionLabels: ['EU', 'US', 'APAC'], aborted: false, isDemo: false,
    },
    summary, timeSeries: series(), regions, devices, cohorts, errors, resources, findings, checks, provenance, method,
    screenshots: { desktop: mockShot(640, 400, 'Your workspace, finally in one calm place.'), mobile: mockShot(390, 700, 'Your workspace, finally in one calm place.') },
    warnings: ['Sample report — all metrics are illustrative and fictional.'],
  };
}

function isPlain(o: unknown): o is Record<string, unknown> {
  return !!o && typeof o === 'object' && !Array.isArray(o);
}

function merge<T>(base: T, patch: unknown): T {
  if (isPlain(base) && isPlain(patch)) {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const k of Object.keys(patch)) out[k] = merge((base as Record<string, unknown>)[k], patch[k]);
    return out as T;
  }
  return patch === undefined ? base : (patch as T);
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[] ? DeepPartial<U>[] | U[] : T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export type ReportOverrides = DeepPartial<RunReport>;

export function makeReport(overrides: ReportOverrides = {}): RunReport {
  return merge(sampleReport(), overrides);
}

export { SAMPLE_LABEL };
