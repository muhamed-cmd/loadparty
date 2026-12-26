import {grade, endpointGrade, pageGrade} from './policy.js';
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
    status: pageGrade(pageOk),
    value: `${Math.round(pageOk * summary.sessions)}/${summary.sessions} ${summary.browserVisitors > 0 ? 'sessions' : 'checks'} loaded`,
    detail: 'At least 95% of browser attempts must load the main document.',
  });
  const failRate = summary.requestFailureRate;
  checks.push({
    name: 'Request failures',
    status: grade('error',failRate),
    value: `${formatPercent(failRate)} (${summary.failedRequests} of ${summary.requests})`,
    detail: 'Approved request failures include HTTP errors, network failures and unsupported replay redirects. Failure limit 5%.',
  });
  if (summary.ttfb) {
    checks.push({
      name: 'p95 TTFB',
      status: grade('ttfb',summary.ttfb.p95),
      value: formatMs(summary.ttfb.p95),
      detail: `p50 ${formatMs(summary.ttfb.p50)} · p99 ${formatMs(summary.ttfb.p99)} · limit ≤1.2s under load`,
    });
  }
  if (summary.lcpMobile) {
    checks.push({
      name: 'Mobile LCP p75',
      status: grade('mobile',summary.lcpMobile.p75,summary.lcpMobile.count),
      value: formatMs(summary.lcpMobile.p75),
      detail: `limit ≤2.5s · ${devices.mobile.sessions} mobile-emulated sessions`,
    });
  }
  if (summary.lcpDesktop) {
    checks.push({
      name: 'Desktop LCP p75',
      status: grade('desktop',summary.lcpDesktop.p75),
      value: formatMs(summary.lcpDesktop.p75),
      detail: 'limit ≤2.0s',
    });
  }
  if (summary.clsAll) {
    checks.push({
      name: 'CLS p75',
      status: grade('cls',summary.clsAll.p75),
      value: summary.clsAll.p75.toFixed(2),
      detail: 'limit ≤0.10',
    });
  }
  const top = topEndpoint(input);
  if (top && top.requests >= 5) {
    checks.push({
      name: 'Worst endpoint',
      status: endpointGrade(top),
      value: `${top.endpoint} · ${formatPercent(top.failureRate)} failed`,
      detail: `${top.failures} of ${top.requests} calls failed${Object.keys(top.statuses).length ? ` (${statusBreakdown(top.statuses)})` : ''}`,
    });
  }
  if (cohorts.cold.sessions >= 2 && cohorts.warm.sessions >= 2 && cohorts.cold.ttfb && cohorts.warm.ttfb) {
    const gap = cohorts.cold.ttfb.p95 / Math.max(1, cohorts.warm.ttfb.p95);
    checks.push({
      name: 'Early vs later attempts',
      status: gap > 1.5 && cohorts.cold.ttfb.p95 > 900 ? 'warn' : 'pass',
      value: `early p95 ${formatMs(cohorts.cold.ttfb.p95)} vs later ${formatMs(cohorts.warm.ttfb.p95)}`,
      detail: 'Observational cohorts using fresh browser contexts.',
    });
  }
  if (input.endpointOnset && Object.keys(input.endpointOnset).length && top) {
    const onset = input.endpointOnset[top.endpoint];
    if (onset) {
      checks.push({
        name: 'Error onset',
        status: 'info',
        value: `~${onset.active} concurrent visitors`,
        detail: `${top.endpoint} first failed ${onset.second}s into the run.`,
      });
    }
  }
  if (summary.coverage && !summary.coverage.complete) checks.unshift({
    name:'Workload coverage',status:'info',value:'Incomplete',detail:summary.coverage.reasons.join(' ')
  });
  if (summary.coverage?.omittedRequests) checks.push({name:'Scope omissions',status:'warn',
    value:summary.coverage.omittedRequests+' requests excluded',detail:'Some page behaviour was outside the measured scope.'});
  if (summary.ttfb?.count) {
    const t = checks.find(c=>c.name === 'p95 TTFB')!;
    t.detail += ' · ' + summary.ttfb.count + ' browser samples · failure limit 2,500 ms';
  }
  if ((summary.lcpMobile?.count ?? 0)<2 && devices.mobile.sessions) checks.push({
    name:'Mobile coverage',status:'info',value:'Unavailable',detail:'Two qualified mobile observations are required.'
  });
  if (errors.jsErrors >= 3) checks.push({name:'JavaScript errors',status:'warn',value:String(errors.jsErrors)});
  if ((summary.concurrencyRise ?? 0)>=2.5) checks.push({name:'Latency rise',status:'warn',value:summary.concurrencyRise+'×'});
  return checks;
}

export function computeVerdict(input: DiagnosticsInput): Verdict {
  const { summary, errors, devices } = input;
  if (input.aborted && /user/i.test(input.abortReason ?? '')) return 'inconclusive';
  if (input.targetBlocked) return 'inconclusive';
  if (summary.sessions === 0 && summary.protocolIterations === 0) return 'inconclusive';
  if (summary.requests === 0) return 'inconclusive';

  if (summary.coverage && !summary.coverage.complete) return 'inconclusive';
  const checks = buildChecks(input);
  if (checks.some(c=>c.status==='fail') || errors.endpoints.some(e=>endpointGrade(e)==='fail')) return 'fail';
  return checks.some(c=>c.status==='warn') || errors.endpoints.some(e=>endpointGrade(e)==='warn') || input.aborted ? 'caveats' : 'pass';
}

function endpointFinding(input: DiagnosticsInput, ep: EndpointReport): Finding {
  const onset = input.endpointOnset[ep.endpoint];
  const evidence = [ep.failures+' / '+ep.requests+' calls failed · '+statusBreakdown(ep.statuses)];
  if (onset) evidence.push('First observed failure at '+onset.second+'s with approximately '+onset.active+' active visitors.');
  if (ep.affectedBrowserVisitors) evidence.push(ep.affectedBrowserVisitors+' browser visitors in '+ep.affectedRegions?.join(', ')+'.');
  const message = ep.statuses['429'] ? 'HTTP 429 indicates throttling. Check which service issued it.'
    : Object.keys(ep.statuses).some(v=>Number(v)>=500) ? 'Server errors were observed. Inspect upstream and application traces.' : 'Inspect the failed request traces.';
  return {id:'endpoint-'+ep.endpoint, severity:ep.failureRate >= .5 ? 'high':'medium', category:'api',
    title:'Stop failures on '+ep.endpoint, body:formatPercent(ep.failureRate)+' of measured calls failed. '+message,
    evidence, fix:'Check the failing route against server logs. Only cache public responses and retry operations proven safe to repeat.',
    prompt:'Review the recorded endpoint failures and their status codes. Identify the cause in logs before changing caching or retries. Add a regression test.',
    owner:'API'};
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
      title: 'Main-document access was denied or challenged',
      body: input.blockedReason ?? 'The main document was unavailable. The layer responsible is unknown.',
      evidence: [summary.sessions+' browser attempts observed.'],
      fix: 'Confirm authorisation and inspect origin and edge logs. A user agent or run header is not authentication.',
      prompt: 'Check the main-document response and logs for the authorised test window. Keep access controls in place.',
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
  if (mobileLcp && mobileLcp.count >= 2 && mobileLcp.p75 > 2500) {
    const lcpEl = resources.mobileLcpElements?.[0];
    const image = isImageElement(lcpEl?.tag, lcpEl?.label);
    const bytes = lcpEl?.bytes;
    const heavy = image && (bytes ?? 0) >= 250_000;
    const severity: Severity = mobileLcp.p75 > 3000 || (bytes ?? 0) >= 500_000 ? 'high' : 'medium';
    const label = lcpEl?.label ?? 'unknown';
    const sizeText = bytes ? ` (${formatBytes(bytes)})` : '';
    const title = heavy
      ? `Replace the ${bytes ? formatBytes(bytes) + ' ' : ''}hero image with responsive AVIF/WebP`
      : `Improve mobile LCP (${formatMs(mobileLcp.p75)})`;
    findings.push({
      id: 'mobile-lcp',
      severity,
      category: 'frontend',
      title,
      body: `The most frequent recorded mobile LCP element is ${label}${sizeText}. Mobile LCP p75 was ${formatMs(mobileLcp.p75)} and desktop LCP p75 was ${formatMs(summary.lcpDesktop?.p75)}. Trace the critical path before attributing the delay.`,
      evidence: [
        `Mobile LCP p75 ${formatMs(mobileLcp.p75)} (limit ≤2.5s) · ${devices.mobile.sessions} mobile sessions`,
        `Desktop LCP p75 ${formatMs(summary.lcpDesktop?.p75)} · LCP element: ${label}${sizeText}`,
        `Page weight median ${formatBytes(summary.bytesMedian)}`,
      ],
      fix: heavy
        ? `Export AVIF/WebP at 960/1440/1920w with srcset + sizes, add fetchpriority="high" and preload the hero, keep width/height set, and limit ≤200 KB on mobile. Do not lazy-load the LCP image.`
        : `Find what delays the LCP element: preload it, remove render-blocking CSS/JS, defer non-critical scripts, and check fonts. Target <2.5s on Slow 4G.`,
      prompt: heavy
        ? `Optimize ${label} for mobile: export AVIF/WebP at 960/1440/1920w, use srcset + sizes, add fetchpriority="high" and a preload hint, keep width/height set. Target <200 KB on mobile; do not lazy-load the LCP image.`
        : `Improve mobile LCP (currently ${formatMs(mobileLcp.p75)}). Identify the LCP element (${label}), preload it, remove render-blocking resources, and defer non-critical JS. Target <2.5s on Slow 4G.`,
      expected: 'Re-measure against the 2.5 s mobile LCP target.',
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
      title: 'Investigate the gap between early and later attempts',
      body: 'Earlier attempts were slower than later attempts. Compare matching devices and regions before attributing the gap to caching.',
      evidence: [
        `Early p95 TTFB ${formatMs(cohorts.cold.ttfb.p95)} (${cohorts.cold.sessions} sessions) vs later ${formatMs(cohorts.warm.ttfb.p95)} (${cohorts.warm.sessions} sessions)`,
        resources.cacheStatuses.length
          ? `HTML cache: ${resources.cacheStatuses.map((c) => `${c.label} × ${c.count}`).join(' · ')}`
          : 'HTML cache status not exposed by the server',
      ],
      fix: 'Inspect cache and timing headers for matching regions and devices. Only cache responses confirmed safe to share.',
      prompt: 'Check response timings by device, region and cache header without assuming a cold start.',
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
      title: 'Browser latency rose at higher measured load',
      body: `p95 TTFB rose from ${formatMs(input.earlyP95)} at low concurrency to ${formatMs(input.peakP95)} near peak (${summary.concurrencyRise.toFixed(1)}×). Check worker saturation, network, cache and origin traces separately before assigning a cause.`,
      evidence: [
        `p95 TTFB ${formatMs(input.earlyP95)} at low concurrency → ${formatMs(input.peakP95)} at peak (${summary.concurrencyRise.toFixed(1)}×)`,
        `Peak active visitors ${summary.peakActive}`,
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
      body: `CLS p75 is ${summary.clsAll.p75.toFixed(2)} (limit ≤0.10). Content moves as images, fonts or widgets load, which makes the page feel broken on mobile.`,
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
      title: 'Review resource weight and observed main-thread work',
      body: `Recorded third-party resources account for ${formatPercent(thirdPartyShare)} of page weight${topThird.length ? ` (${topThird.map((t) => `${t.domain} ${formatBytes(t.bytes)}`).join(', ')})` : ''}. Mobile total blocking time p75 is ${mobileTbt != null ? formatMs(mobileTbt) : 'n/a'}.`,
      evidence: [
        ...(topThird.length ? [`Largest third parties: ${topThird.map((t) => `${t.domain} (${formatBytes(t.bytes)})`).join(', ')}`] : []),
        ...(mobileTbt != null ? [`Mobile TBT p75 ${formatMs(mobileTbt)}`] : []),
        ...(resources.byType.length ? [`JS bytes across attempts: ${formatBytes(resources.byType.find((b) => b.type === 'script')?.bytes ?? 0)}`] : []),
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

  const reasons = summary.coverage?.reasons ?? [];
  if (reasons.length) findings.unshift({
    id:'coverage',severity:'high',category:'capacity',title:'Repeat the incomplete measurement',
    body:'The workload or evidence did not match the accepted plan.', evidence:reasons,
    fix:'Review the probe coverage and job outcomes before accepting any launch verdict.',
    prompt:'Investigate missing observations before changing the target application.'
  });
  for (const check of buildChecks(input).filter(c=>c.status==='fail')) {
    if (check.name==='Worst endpoint' && findings.some(f=>f.id.startsWith('endpoint-'))) continue;
    findings.push({ id:'limit-'+check.name, severity:'high', category:'availability',
      title:check.name+' exceeded the failure limit', body:'One synthetic run cannot establish the cause.',
      evidence:[check.value,check.detail ?? '',summary.sessions+' browser attempts.'],
      fix:'Compare a repeated measurement with origin logs, network timing and worker resource use.',
      prompt:'Investigate '+check.name+' using the request traces and server logs. Confirm the result with a controlled repeat.' });
  }
  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  const unique = new Map<string, Finding>();
  for (const f of findings) if (!unique.has(f.id)) unique.set(f.id, f);
  return [...unique.values()].sort((a, b) => order[a.severity] - order[b.severity]);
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
