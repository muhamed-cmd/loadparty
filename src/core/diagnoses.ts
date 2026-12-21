import type {
  CheckResult,
  CohortReport,
  DeviceReport,
  EndpointReport,
  ErrorReport,
  Finding,
  RegionReport,
  ReportSummary,
  ReportTimePoint,
  ResourcesReport,
  Severity,
  Verdict,
} from './types.js';
import { formatBytes, formatMs, formatPercent, endpointOf } from './format.js';

export interface EndpointOnset {
  active: number;
  second: number;
}

export interface DiagnosticsInput {
  summary: ReportSummary;
  timeSeries: ReportTimePoint[];
  regions: RegionReport[];
  devices: { desktop: DeviceReport; mobile: DeviceReport };
  cohorts: { cold: CohortReport; warm: CohortReport };
  errors: ErrorReport;
  resources: ResourcesReport;
  endpointOnset: Record<string, EndpointOnset | undefined>;
  targetBlocked: boolean;
  blockedReason?: string;
  aborted: boolean;
  abortReason?: string;
  earlyP95: number | null;
  peakP95: number | null;
}

export function statusPhrase(status: number): string {
  switch (status) {
    case 400:
      return 'bad request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden or challenged';
    case 404:
      return 'not found';
    case 408:
      return 'request timeout';
    case 429:
      return 'rate limited';
    case 500:
      return 'server error';
    case 502:
      return 'bad gateway';
    case 503:
      return 'service unavailable';
    case 504:
      return 'gateway timeout';
    default:
      return status >= 500 ? 'server error' : 'client error';
  }
}

export function statusBreakdown(statuses: Record<string, number>): string {
  return Object.entries(statuses)
    .filter(([, count]) => count > 0)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([status, count]) => `${count} × ${status}`)
    .join(', ');
}

function topEndpoint(input: DiagnosticsInput): EndpointReport | undefined {
  return input.errors.endpoints.find((e) => e.failures > 0);
}

function isImageElement(tag?: string, url?: string): boolean {
  if (tag && tag.toLowerCase() === 'img') return true;
  if (!url) return false;
  return /\.(png|jpe?g|webp|avif|gif|svg)(\?|$)/i.test(url);
}

export function buildChecks(input: DiagnosticsInput): CheckResult[] {
  const { summary, errors, devices, cohorts } = input;
  const checks: CheckResult[] = [];
  const pageOk = summary.pageSuccessRate;
  checks.push({
    name: 'Page availability',
    status: pageOk >= 0.99 ? 'pass' : pageOk >= 0.95 ? 'warn' : 'fail',
    value: `${Math.round(pageOk * summary.sessions)}/${summary.sessions} ${summary.browserVisitors > 0 ? 'sessions' : 'checks'} loaded`,
    detail: 'Did the main HTML document load?',
  });
  const failRate = summary.requestFailureRate;
  checks.push({
    name: 'Request failures',
    status: failRate < 0.01 ? 'pass' : failRate < 0.05 ? 'warn' : 'fail',
    value: `${formatPercent(failRate)} (${summary.failedRequests} of ${summary.requests})`,
    detail: 'All HTTP requests (HTML, assets, API) returning 4xx/5xx or failing at the network layer.',
  });
  if (summary.ttfb) {
    checks.push({
      name: 'p95 TTFB',
      status: summary.ttfb.p95 < 1200 ? 'pass' : summary.ttfb.p95 < 2500 ? 'warn' : 'fail',
      value: formatMs(summary.ttfb.p95),
      detail: `p50 ${formatMs(summary.ttfb.p50)} · p99 ${formatMs(summary.ttfb.p99)} · target <1.2s under load`,
    });
  }
  if (summary.lcpMobile) {
    checks.push({
      name: 'Mobile LCP p75',
      status: summary.lcpMobile.p75 < 2500 ? 'pass' : summary.lcpMobile.p75 < 4000 ? 'warn' : 'fail',
      value: formatMs(summary.lcpMobile.p75),
      detail: `target <2.5s · ${devices.mobile.sessions} mobile-emulated sessions`,
    });
  }
  if (summary.lcpDesktop) {
    checks.push({
      name: 'Desktop LCP p75',
      status: summary.lcpDesktop.p75 < 2000 ? 'pass' : summary.lcpDesktop.p75 < 3000 ? 'warn' : 'fail',
      value: formatMs(summary.lcpDesktop.p75),
      detail: 'target <2.0s',
    });
  }
  if (summary.clsAll) {
    checks.push({
      name: 'CLS p75',
      status: summary.clsAll.p75 < 0.1 ? 'pass' : summary.clsAll.p75 < 0.25 ? 'warn' : 'fail',
      value: summary.clsAll.p75.toFixed(2),
      detail: 'target <0.10',
    });
  }
  const top = topEndpoint(input);
  if (top && top.requests >= 5) {
    checks.push({
      name: 'Worst endpoint',
      status: top.failureRate < 0.1 ? 'pass' : top.failureRate < 0.4 ? 'warn' : top.failureRate >= 0.8 ? 'fail' : 'warn',
      value: `${top.endpoint} · ${formatPercent(top.failureRate)} failed`,
      detail: `${top.failures} of ${top.requests} calls failed${Object.keys(top.statuses).length ? ` (${statusBreakdown(top.statuses)})` : ''}`,
    });
  }
  if (cohorts.cold.sessions >= 2 && cohorts.warm.sessions >= 2 && cohorts.cold.ttfb && cohorts.warm.ttfb) {
    const gap = cohorts.cold.ttfb.p95 / Math.max(1, cohorts.warm.ttfb.p95);
    checks.push({
      name: 'Cold vs warm cohort',
      status: gap < 1.5 ? 'pass' : gap < 2.2 ? 'warn' : 'fail',
      value: `cold p95 ${formatMs(cohorts.cold.ttfb.p95)} vs warm ${formatMs(cohorts.warm.ttfb.p95)}`,
      detail: 'First-wave cold starts and CDN misses vs steady state.',
    });
  }
  if (input.endpointOnset && Object.keys(input.endpointOnset).length && top) {
    const onset = input.endpointOnset[top.endpoint];
    if (onset) {
      checks.push({
        name: 'Error onset',
        status: onset.active > 0 && onset.active < summary.peakActive ? 'warn' : 'info',
        value: `~${onset.active} concurrent visitors`,
        detail: `${top.endpoint} first failed ${onset.second}s into the run.`,
      });
    }
  }
  return checks;
}

export function computeVerdict(input: DiagnosticsInput): Verdict {
  const { summary, errors, devices } = input;
  if (input.aborted && /user/i.test(input.abortReason ?? '')) return 'inconclusive';
  if (input.targetBlocked) return 'inconclusive';
  if (summary.sessions === 0 && summary.protocolIterations === 0) return 'inconclusive';
  if (summary.requests === 0) return 'inconclusive';

  // Even one mobile-emulated sample over 4s is a real signal on a 40s/800KB page; never hide it because n=1.
  const hasMobile = devices.mobile.sessions >= 1;
  const top = topEndpoint(input);
  const fail =
    summary.pageSuccessRate < 0.95 ||
    summary.requestFailureRate > 0.05 ||
    (summary.ttfb != null && summary.ttfb.p95 > 2500) ||
    (hasMobile && summary.lcpMobile != null && summary.lcpMobile.p75 > 4000) ||
    (top != null && top.requests >= 10 && top.failureRate >= 0.8 && top.failures >= 5) ||
    (input.aborted && !/user/i.test(input.abortReason ?? '') && summary.requestFailureRate > 0.05);
  if (fail) return 'fail';

  const caveat =
    summary.requestFailureRate > 0.01 ||
    (summary.ttfb != null && summary.ttfb.p95 > 1200) ||
    (hasMobile && summary.lcpMobile != null && summary.lcpMobile.p75 > 2500) ||
    (summary.lcpDesktop != null && summary.lcpDesktop.p75 > 2000) ||
    (summary.clsAll != null && summary.clsAll.p75 > 0.1) ||
    (top != null && top.requests >= 10 && top.failureRate >= 0.25) ||
    (summary.concurrencyRise != null && summary.concurrencyRise >= 2.5) ||
    (input.cohorts.cold.ttfb != null && input.cohorts.warm.ttfb != null && input.cohorts.cold.ttfb.p95 > Math.max(900, input.cohorts.warm.ttfb.p95 * 1.5)) ||
    errors.jsErrors >= 3 ||
    input.aborted;
  return caveat ? 'caveats' : 'pass';
}

function endpointFinding(input: DiagnosticsInput, ep: EndpointReport): Finding {
  const { summary } = input;
  const statuses = Object.entries(ep.statuses).filter(([, c]) => c > 0);
  const has429 = (ep.statuses['429'] ?? 0) > 0;
  const has5xx = Object.keys(ep.statuses).some((s) => Number(s) >= 500 && (ep.statuses[s] ?? 0) > 0);
  const onset = input.endpointOnset[ep.endpoint];
  const severity: Severity = ep.failureRate >= 0.5 || (has5xx && ep.failures >= 5) ? 'high' : ep.failureRate >= 0.25 ? 'medium' : 'low';
  const isPage = ep.endpoint === '/' || ep.endpoint === '';
  const statusText = statusBreakdown(ep.statuses);

  let cause: string;
  if (has429 && has5xx) cause = 'a rate limit followed by server errors';
  else if (has429) cause = 'rate limiting or a quota';
  else if (has5xx) cause = 'server errors — often a database connection pool, function concurrency limit, or upstream timeout';
  else cause = 'repeated request failures';

  const onsetPhrase = onset ? ` First failure at ~${onset.active} concurrent visitors (${onset.second}s into the run).` : '';
  const body = isPage
    ? `${ep.failures} of ${ep.requests} page requests failed (${formatPercent(ep.failureRate)}), with ${statusText || 'errors'}. Visitors may have seen an error or a blank page.${onsetPhrase}`
    : `Every visitor session calls this endpoint on load. ${ep.failures} of ${ep.requests} calls failed (${formatPercent(ep.failureRate)}): ${statusText || 'errors'}. The page still rendered, but the feature relying on it was broken for most visitors.${onsetPhrase}`;

  let fix: string;
  let prompt: string;
  if (has429 && !has5xx) {
    fix = `Add a short (30–60s) cache or shared store for ${ep.endpoint}, add a jittered retry and a graceful fallback UI, and raise or queue around the limit that starts at ~${onset?.active ?? 'peak'} concurrent visitors.`;
    prompt = `Add a 30–60s cache and a jittered retry + fallback UI to ${ep.endpoint}. It returns 429 under load. Move the upstream call off the critical path or queue it, and add a test that simulates ${Math.max(40, summary.peakActive)} concurrent requests.`;
  } else if (has5xx) {
    fix = `Check what ${ep.endpoint} calls: database connection pool (use a pooler / raise the limit), serverless function concurrency, or upstream timeouts. Add a cache or fallback, a bounded retry with jitter, and a concurrency test.`;
    prompt = `Fix ${ep.endpoint}, which returns ${statusText || '5xx'} when ~${onset?.active ?? 'peak'} visitors load the page concurrently. Add a short cache and graceful fallback, make retries idempotent with jitter, and check the database connection pool / serverless concurrency limit. Add an automated test for ${Math.max(40, summary.peakActive)} concurrent requests.`;
  } else {
    fix = `Add a short cache, retry with jitter and a graceful fallback for ${ep.endpoint}; verify its upstream quota and error handling.`;
    prompt = `Harden ${ep.endpoint}, which failed ${ep.failures} times under a ${summary.peakActive}-visitor load test. Add a cache/fallback, jittered retry, and a test that reproduces the failure.`;
  }

  return {
    id: `endpoint-${ep.endpoint}`,
    severity,
    category: isPage ? 'availability' : 'api',
    title: isPage ? `Stop page requests from failing under load` : `Stop \`${ep.endpoint}\` from failing under load`,
    body: `${body} Root cause looks like ${cause}.`,
    evidence: [
      `${ep.failures} / ${ep.requests} calls failed${ep.requests ? ` (${formatPercent(ep.failureRate)})` : ''}${statusText ? ` · ${statusText}` : ''}`,
      ...(onset ? [`First failure at ~${onset.active} concurrent visitors · ${onset.second}s into the run`] : []),
      `Affected all regions` + (summary.uniqueIps > 0 ? ` · ${summary.uniqueIps} source IPs` : ''),
    ],
    fix,
    prompt,
    expected: `${isPage ? 'Page' : 'Endpoint'} failure rate → <1% under the same load`,
    effort: '1–2 hours',
    owner: isPage ? 'infra' : 'API',
  };
}

export function buildFindings(input: DiagnosticsInput): Finding[] {
  const { summary, errors, devices, cohorts, resources } = input;
  const findings: Finding[] = [];
  const top = topEndpoint(input);

  if (input.targetBlocked) {
    findings.push({
      id: 'blocked',
      severity: 'high',
      category: 'blocked',
      title: 'The target blocked the test (WAF or bot protection)',
      body: `Many page loads were rejected before they reached your app (${input.blockedReason ?? '403/429/challenge responses'}). That usually means a firewall or bot-protection rule, not an application failure. The report cannot tell you how fast your site is until the traffic is allowed through.`,
      evidence: [
        `Page success rate ${formatPercent(summary.pageSuccessRate)} across ${summary.sessions} browser sessions`,
        'Datacenter source IPs and automated browsers are commonly challenged',
      ],
      fix: 'Allowlist the LoadParty User-Agent or the X-LoadParty-Run header at your edge, or run the test from probes your WAF allows; then re-run. We never attempt to evade bot protection.',
      prompt: 'Allow requests from LoadPartyBot and the X-LoadParty-Run header at our WAF/CDN for the duration of a load test, then re-run the load test.',
      expected: 'A valid performance measurement',
      effort: '10 minutes',
      owner: 'platform',
    });
  }

  if (top && top.failures >= 3 && top.failureRate >= 0.2) {
    findings.push(endpointFinding(input, top));
  } else if (summary.pageSuccessRate < 0.95 && summary.sessions >= 5 && !input.targetBlocked) {
    findings.push({
      id: 'page-failures',
      severity: 'high',
      category: 'availability',
      title: 'The page failed to load for some visitors',
      body: `${summary.sessions - Math.round(summary.pageSuccessRate * summary.sessions)} of ${summary.sessions} browser sessions could not load the main page. This is a launch blocker: those visitors saw an error instead of your site.`,
      evidence: [`Page success rate ${formatPercent(summary.pageSuccessRate)}`, `Failed requests ${summary.failedRequests}/${summary.requests}`],
      fix: 'Inspect the failing status codes and server logs. Check cold starts, rate limits, and whether your host is throttling or rejecting the probes.',
      prompt: 'Investigate why the main page fails to load under concurrent traffic. Check server logs, host rate limits, and cold starts, and add a health test.',
      expected: 'Page availability → >99%',
      effort: '1–3 hours',
      owner: 'infra',
    });
  }

  const mobileLcp = summary.lcpMobile;
  if (devices.mobile.sessions >= 1 && mobileLcp && mobileLcp.p75 > 2500) {
    const lcpEl = resources.lcpElements[0];
    const image = isImageElement(lcpEl?.tag, lcpEl?.label);
    const bytes = lcpEl?.bytes;
    const heavy = image && (bytes ?? 0) >= 250_000;
    const severity: Severity = mobileLcp.p75 > 3000 || (bytes ?? 0) >= 500_000 ? 'high' : 'medium';
    const label = lcpEl?.label ?? 'the largest element';
    const sizeText = bytes ? ` (${formatBytes(bytes)})` : '';
    const title = heavy
      ? `Replace the ${bytes ? formatBytes(bytes) + ' ' : ''}hero image with responsive AVIF/WebP`
      : `Improve mobile LCP (${formatMs(mobileLcp.p75)})`;
    findings.push({
      id: 'mobile-lcp',
      severity,
      category: 'frontend',
      title,
      body: `The mobile LCP element is ${label}${sizeText}. On Slow 4G it lands at ${formatMs(mobileLcp.p75)}; desktop LCP is ${formatMs(summary.lcpDesktop?.p75)}. ${summary.clsAll ? `CLS is ${summary.clsAll.p75.toFixed(2)}, so this is primarily ${heavy ? 'image weight' : 'render timing'}.` : ''}`,
      evidence: [
        `Mobile LCP p75 ${formatMs(mobileLcp.p75)} (target <2.5s) · ${devices.mobile.sessions} mobile sessions`,
        `Desktop LCP p75 ${formatMs(summary.lcpDesktop?.p75)} · LCP element: ${label}${sizeText}`,
        `Page weight median ${formatBytes(summary.bytesMedian)}`,
      ],
      fix: heavy
        ? `Export AVIF/WebP at 960/1440/1920w with srcset + sizes, add fetchpriority="high" and preload the hero, keep width/height set, and target <200 KB on mobile. Do not lazy-load the LCP image.`
        : `Find what delays the LCP element: preload it, remove render-blocking CSS/JS, defer non-critical scripts, and check fonts. Target <2.5s on Slow 4G.`,
      prompt: heavy
        ? `Optimize ${label} for mobile: export AVIF/WebP at 960/1440/1920w, use srcset + sizes, add fetchpriority="high" and a preload hint, keep width/height set. Target <200 KB on mobile; do not lazy-load the LCP image.`
        : `Improve mobile LCP (currently ${formatMs(mobileLcp.p75)}). Identify the LCP element (${label}), preload it, remove render-blocking resources, and defer non-critical JS. Target <2.5s on Slow 4G.`,
      expected: heavy ? `Mobile LCP ${formatMs(mobileLcp.p75)} → ~1.8–2.4s` : 'Mobile LCP → <2.5s',
      effort: heavy ? '30–60 min' : '1–2 hours',
      owner: 'frontend',
    });
  }

  if (
    cohorts.cold.sessions >= 2 &&
    cohorts.warm.sessions >= 5 &&
    cohorts.cold.ttfb &&
    cohorts.warm.ttfb &&
    cohorts.cold.ttfb.p95 > Math.max(800, cohorts.warm.ttfb.p95 * 1.4) &&
    cohorts.cold.ttfb.p95 - cohorts.warm.ttfb.p95 > 250
  ) {
    findings.push({
      id: 'cold-start',
      severity: 'medium',
      category: 'caching',
      title: 'Warm the first wave / cache HTML at the edge',
      body: `The first ${cohorts.cold.sessions} sessions (cold cohort) saw p95 TTFB ${formatMs(cohorts.cold.ttfb.p95)}; warm sessions saw ${formatMs(cohorts.warm.ttfb.p95)}. That is consistent with a function cold start or cache miss on the first wave — exactly when launch-day visitors arrive.`,
      evidence: [
        `Cold cohort p95 TTFB ${formatMs(cohorts.cold.ttfb.p95)} (${cohorts.cold.sessions} sessions) vs warm ${formatMs(cohorts.warm.ttfb.p95)} (${cohorts.warm.sessions} sessions)`,
        resources.cacheStatuses.length
          ? `HTML cache: ${resources.cacheStatuses.map((c) => `${c.label} × ${c.count}`).join(' · ')}`
          : 'HTML cache status not exposed by the server',
      ],
      fix: 'Cache the rendered HTML at the edge (short TTL + stale-while-revalidate), or keep the serverless function warm during launch. Add a warm-up request to your launch checklist, then run a second test.',
      prompt: 'Cache the rendered HTML at the edge (short TTL with stale-while-revalidate) or keep the serverless function warm during launch. Add a warm-up request before launch and re-run the load test.',
      expected: `Cold p95 ${formatMs(cohorts.cold.ttfb.p95)} → <${formatMs(Math.max(1200, cohorts.warm.ttfb.p95 * 1.2))}`,
      effort: '1 hour',
      owner: 'platform',
    });
  }

  if (
    summary.concurrencyRise != null &&
    summary.concurrencyRise >= 2.2 &&
    input.earlyP95 != null &&
    input.peakP95 != null &&
    input.peakP95 > 400
  ) {
    findings.push({
      id: 'ttfb-scaling',
      severity: 'medium',
      category: 'capacity',
      title: 'Origin slows down as visitors arrive',
      body: `p95 TTFB rose from ${formatMs(input.earlyP95)} at low concurrency to ${formatMs(input.peakP95)} near peak (${summary.concurrencyRise.toFixed(1)}×). The page gets slower the more people show up — a classic sign of origin, database or function concurrency limits rather than the CDN.`,
      evidence: [
        `p95 TTFB ${formatMs(input.earlyP95)} at low concurrency → ${formatMs(input.peakP95)} at peak (${summary.concurrencyRise.toFixed(1)}×)`,
        `Peak concurrent browser visitors ${summary.peakActive}`,
      ],
      fix: 'Check database connection pooling (use a pooler / raise the pool), serverless concurrency limits, and blocking upstream calls in HTML rendering. Cache dynamic fragments and add a queue or backpressure where appropriate.',
      prompt: 'Our p95 TTFB rises from ' + formatMs(input.earlyP95) + ' to ' + formatMs(input.peakP95) + ' under concurrent load. Audit the origin path: database connection pool, serverless concurrency limits, and blocking upstream calls. Add caching or pooling so HTML TTFB stays flat as concurrency increases.',
      expected: `p95 TTFB stays within 1.5× of baseline at peak`,
      effort: '1–4 hours',
      owner: 'backend',
    });
  }

  if (errors.jsErrors >= 3) {
    findings.push({
      id: 'js-errors',
      severity: errors.jsErrors >= 10 ? 'high' : 'medium',
      category: 'frontend',
      title: 'Fix JavaScript errors seen during the run',
      body: `${errors.jsErrors} uncaught JavaScript errors were captured across browser sessions. They may break interactions even when the page visually loads.`,
      evidence: errors.jsSamples.slice(0, 3).map((s) => `${s.message}${s.url ? ` (${s.url})` : ''}${s.count > 1 ? ` ×${s.count}` : ''}`),
      fix: 'Open the browser console, reproduce the first error, and add a guard for the failing object or API response. Re-run the test to confirm.',
      prompt: 'Fix the JavaScript errors captured during the load test: ' + errors.jsSamples.slice(0, 3).map((s) => s.message).join('; '),
      expected: '0 uncaught JS errors',
      effort: '30–60 min',
      owner: 'frontend',
    });
  }

  if (summary.clsAll && summary.clsAll.p75 > 0.1) {
    findings.push({
      id: 'cls',
      severity: summary.clsAll.p75 > 0.25 ? 'high' : 'medium',
      category: 'frontend',
      title: 'Fix layout shift (CLS)',
      body: `CLS p75 is ${summary.clsAll.p75.toFixed(2)} (target <0.10). Content moves as images, fonts or widgets load, which makes the page feel broken on mobile.`,
      evidence: [`CLS p75 ${summary.clsAll.p75.toFixed(2)} across ${summary.sessions} sessions`],
      fix: 'Reserve width/height or aspect-ratio for images, embeds and ad slots; preload fonts or use font-display: optional; avoid injecting banners above existing content.',
      prompt: `Reduce CLS from ${summary.clsAll.p75.toFixed(2)} to under 0.10. Set explicit width/height or aspect-ratio on images and embeds, reserve space for late-loading widgets, and stabilize fonts.`,
      expected: 'CLS → <0.10',
      effort: '1 hour',
      owner: 'frontend',
    });
  }

  const totalBytes = resources.byType.reduce((a, t) => a + t.bytes, 0);
  const thirdPartyBytes = resources.thirdParties.reduce((a, t) => a + t.bytes, 0);
  const thirdPartyShare = totalBytes > 0 ? Math.min(1, thirdPartyBytes / totalBytes) : 0;
  const mobileTbt = summary.tbtMobile?.p75 ?? null;
  if ((thirdPartyShare > 0.2 && thirdPartyBytes > 100_000) || (mobileTbt != null && mobileTbt > 300)) {
    const topThird = resources.thirdParties.slice(0, 3);
    findings.push({
      id: 'third-party',
      severity: 'low',
      category: 'third-party',
      title: 'Defer third-party scripts and trim main-thread work',
      body: `Third-party scripts account for ${formatPercent(thirdPartyShare)} of page weight${topThird.length ? ` (${topThird.map((t) => `${t.domain} ${formatBytes(t.bytes)}`).join(', ')})` : ''}. Mobile total blocking time p75 is ${mobileTbt != null ? formatMs(mobileTbt) : 'n/a'}.`,
      evidence: [
        ...(topThird.length ? [`Largest third parties: ${topThird.map((t) => `${t.domain} (${formatBytes(t.bytes)})`).join(', ')}`] : []),
        ...(mobileTbt != null ? [`Mobile TBT p75 ${formatMs(mobileTbt)}`] : []),
        ...(resources.byType.length ? [`JS bytes median: ${formatBytes(resources.byType.find((b) => b.type === 'script')?.bytes ?? 0)}`] : []),
      ],
      fix: 'Load chat/analytics widgets on interaction or idle, after LCP. Self-host fonts. Review tags and remove anything not needed before launch.',
      prompt: 'Defer non-critical third-party scripts until after LCP or user interaction, self-host fonts, and remove unused tags. Re-check mobile TBT and LCP.',
      expected: 'Lower mobile TBT and less main-thread contention',
      effort: '30–60 min',
      owner: 'frontend',
    });
  }

  if (input.regions.length >= 2) {
    const withTtfb = input.regions.filter((r) => r.p95TtfbMs != null);
    if (withTtfb.length >= 2) {
      const sorted = [...withTtfb].sort((a, b) => (a.p95TtfbMs ?? 0) - (b.p95TtfbMs ?? 0));
      const fastest = sorted[0]!;
      const slowest = sorted[sorted.length - 1]!;
      if ((slowest.p95TtfbMs ?? 0) > Math.max(800, (fastest.p95TtfbMs ?? 1) * 2)) {
        findings.push({
          id: 'region-gap',
          severity: 'low',
          category: 'region',
          title: `Slower responses from ${slowest.region.toUpperCase()}`,
          body: `${slowest.region.toUpperCase()} saw p95 TTFB ${formatMs(slowest.p95TtfbMs)} vs ${formatMs(fastest.p95TtfbMs)} in ${fastest.region.toUpperCase()}. If your audience is there, this is the first thing they will feel.`,
          evidence: [`${slowest.region.toUpperCase()} p95 ${formatMs(slowest.p95TtfbMs)} vs ${fastest.region.toUpperCase()} ${formatMs(fastest.p95TtfbMs)}`],
          fix: 'Enable edge caching near that region, move the origin closer, or add a regional read replica. Verify with a single-region test.',
          prompt: `Our ${slowest.region.toUpperCase()} p95 TTFB is ${formatMs(slowest.p95TtfbMs)} vs ${formatMs(fastest.p95TtfbMs)} in ${fastest.region.toUpperCase()}. Add edge caching or a closer origin/read replica for ${slowest.region.toUpperCase()} and re-test.`,
          expected: 'Regional p95 within 2× of the fastest region',
          effort: '1–2 hours',
          owner: 'infra',
        });
      }
    }
  }

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  const unique = new Map<string, Finding>();
  for (const f of findings) if (!unique.has(f.id)) unique.set(f.id, f);
  return [...unique.values()].sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 6);
}

export function verdictLabel(verdict: Verdict): string {
  switch (verdict) {
    case 'pass':
      return 'PASS';
    case 'caveats':
      return 'PASS WITH CAVEATS';
    case 'fail':
      return 'FAIL';
    default:
      return 'INCONCLUSIVE';
  }
}

export function endpointLabelFromUrl(url: string | undefined): string {
  return endpointOf(url, '/');
}
