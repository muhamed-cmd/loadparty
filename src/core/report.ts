import { BRAND } from './brand.js';
import { buildChecks, buildFindings, computeVerdict, statusPhrase, type DiagnosticsInput, type EndpointOnset } from './diagnoses.js';
import { domainOf, endpointOf, formatBytes, formatMs, formatPercent } from './format.js';
import { mean, p75, percentile, percentiles, ratio, round, sum } from './stats.js';
import type {
  BrowserSession,
  CohortReport,
  DeviceReport,
  EgressInfo,
  EgressReportItem,
  EndpointReport,
  ErrorBreakdownItem,
  ErrorReport,
  Finding,
  IpModeUsed,
  MethodReport,
  Percentiles,
  ProtocolSummary,
  Provenance,
  RawRunData,
  RegionReport,
  ReportRunInfo,
  ReportSummary,
  ReportTimePoint,
  ResolvedProfile,
  ResourcesReport,
  RunReport,
  RunStatus,
  SessionError,
  TestMode,
  Visibility,
} from './types.js';

export interface BuildReportInput {
  run: {
    id: string;
    slug: string;
    url: string;
    host: string;
    label?: string;
    profile: ResolvedProfile['name'];
    mode: TestMode;
    visibility: Visibility;
    sandbox?: boolean;
    startedAt: number;
    finishedAt: number;
    status: RunStatus;
    isDemo?: boolean;
  };
  profile: ResolvedProfile;
  raw: RawRunData[];
  regionLabels?: string[];
  warnings?: string[];
  aborted?: boolean;
  abortReason?: string;
  toolVersion?: string;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function capSamples(values: number[], cap = 5000): number[] {
  if (values.length <= cap) return values;
  const step = values.length / cap;
  const out: number[] = [];
  for (let i = 0; i < cap; i++) out.push(values[Math.floor(i * step)]!);
  return out;
}

function mergeProtocols(parts: (ProtocolSummary | null)[]): ProtocolSummary | null {
  const list = parts.filter((p): p is ProtocolSummary => !!p);
  if (!list.length) return null;
  const merged: ProtocolSummary = {
    iterations: 0,
    requests: 0,
    failed: 0,
    bytes: 0,
    htmlTtfbSamples: [],
    requestTtfbSamples: [],
    statusCounts: {},
    errors: [],
    endpoints: {},
  };
  for (const p of list) {
    merged.iterations += p.iterations;
    merged.requests += p.requests;
    merged.failed += p.failed;
    merged.bytes += p.bytes;
    merged.htmlTtfbSamples.push(...p.htmlTtfbSamples);
    merged.requestTtfbSamples.push(...p.requestTtfbSamples);
    for (const [k, v] of Object.entries(p.statusCounts)) merged.statusCounts[k] = (merged.statusCounts[k] ?? 0) + v;
    for (const e of p.errors) if (merged.errors.length < 400) merged.errors.push(e);
    for (const [ep, d] of Object.entries(p.endpoints)) {
      const target = (merged.endpoints[ep] ??= { requests: 0, failed: 0, statuses: {} });
      target.requests += d.requests;
      target.failed += d.failed;
      for (const [s, c] of Object.entries(d.statuses)) target.statuses[s] = (target.statuses[s] ?? 0) + c;
    }
  }
  merged.htmlTtfbSamples = capSamples(merged.htmlTtfbSamples);
  merged.requestTtfbSamples = capSamples(merged.requestTtfbSamples);
  return merged;
}

function mergeTimeSeries(raw: RawRunData[]): { buckets: Map<number, { active: number; requests: number; errors: number; ttfb: number[] }>; maxT: number } {
  const buckets = new Map<number, { active: number; requests: number; errors: number; ttfb: number[] }>();
  let maxT = 0;
  for (const job of raw) {
    const localMax = new Map<number, number>();
    for (const b of job.timeSeries) {
      const t = Math.max(0, Math.round(b.t));
      const cur = buckets.get(t) ?? { active: 0, requests: 0, errors: 0, ttfb: [] };
      cur.requests += b.requests;
      cur.errors += b.errors;
      cur.ttfb.push(...b.ttfb);
      buckets.set(t, cur);
      localMax.set(t, Math.max(localMax.get(t) ?? 0, b.active));
      maxT = Math.max(maxT, t);
    }
    // Each probe's active count at a second is its own; sum across probes. If duplicate seconds in a job, take max.
    for (const [t, active] of localMax) {
      const cur = buckets.get(t)!;
      cur.active += active;
    }
  }
  return { buckets, maxT };
}

function fallbackBuckets(sessions: BrowserSession[]): Map<number, { active: number; requests: number; errors: number; ttfb: number[] }> {
  const buckets = new Map<number, { active: number; requests: number; errors: number; ttfb: number[] }>();
  for (const s of sessions) {
    const t = Math.max(0, Math.round(s.startedSecond));
    const cur = buckets.get(t) ?? { active: 0, requests: 0, errors: 0, ttfb: [] };
    cur.active += 1;
    cur.requests += s.requests.total;
    cur.errors += s.requests.failed;
    if (s.metrics.ttfbMs != null) cur.ttfb.push(s.metrics.ttfbMs);
    buckets.set(t, cur);
  }
  return buckets;
}

function statusCountsFromSessions(sessions: BrowserSession[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const s of sessions) {
    for (const e of s.errors) {
      if (e.kind === 'http' && e.status) out[e.status] = (out[e.status] ?? 0) + 1;
    }
  }
  return out;
}

export function mergeEndpoints(sessions: BrowserSession[], protocol: ProtocolSummary | null): EndpointReport[] {
  const map = new Map<string, { requests: number; failures: number; statuses: Record<string, number> }>();
  const add = (ep: string, requests: number, failures: number, statuses: Record<string, number>) => {
    const key = ep || '/';
    const cur = map.get(key) ?? { requests: 0, failures: 0, statuses: {} };
    cur.requests += requests;
    cur.failures += failures;
    for (const [s, c] of Object.entries(statuses)) cur.statuses[s] = (cur.statuses[s] ?? 0) + c;
    map.set(key, cur);
  };
  for (const s of sessions) {
    for (const [ep, d] of Object.entries(s.requests.endpoints ?? {})) add(ep, d.requests, d.failed, d.statuses);
  }
  if (protocol) {
    for (const [ep, d] of Object.entries(protocol.endpoints)) add(ep, d.requests, d.failed, d.statuses);
  }
  return [...map.entries()]
    .map(([endpoint, d]) => ({
      endpoint,
      requests: d.requests,
      failures: d.failures,
      failureRate: ratio(d.failures, d.requests),
      statuses: d.statuses,
    }))
    .filter((e) => e.requests > 0 || e.failures > 0)
    .sort((a, b) => b.failures - a.failures || b.failureRate - a.failureRate || b.requests - a.requests)
    .slice(0, 12);
}

function buildErrorReport(
  sessions: BrowserSession[],
  protocol: ProtocolSummary | null,
  failedRequests: number,
  endpoints: EndpointReport[],
): ErrorReport {
  const statusCounts: Record<number, number> = {};
  const browserStatus = statusCountsFromSessions(sessions);
  for (const [s, c] of Object.entries(browserStatus)) statusCounts[Number(s)] = (statusCounts[Number(s)] ?? 0) + c;
  if (protocol) {
    for (const [s, c] of Object.entries(protocol.statusCounts)) {
      const n = Number(s);
      if (Number.isFinite(n) && n >= 400) statusCounts[n] = (statusCounts[n] ?? 0) + c;
    }
  }
  const breakdown: ErrorBreakdownItem[] = Object.entries(statusCounts)
    .map(([status, count]) => ({ status: Number(status), label: `${status} ${statusPhrase(Number(status))}`, count }))
    .sort((a, b) => b.count - a.count);
  let networkTimeout = 0;
  for (const s of sessions) for (const e of s.errors) if (e.kind === 'network' || e.kind === 'timeout') networkTimeout++;
  if (protocol) for (const e of protocol.errors) if (e.kind === 'network' || e.kind === 'timeout') networkTimeout++;
  if (networkTimeout > 0) breakdown.push({ label: 'Network / timeout', count: networkTimeout });
  const accounted = sum(breakdown.map((b) => b.count));
  if (failedRequests > accounted) breakdown.push({ label: 'Other failed requests', count: failedRequests - accounted });

  const jsMessages = new Map<string, { message: string; url?: string; count: number }>();
  let jsErrors = 0;
  for (const s of sessions) {
    for (const e of s.errors) {
      if (e.kind !== 'js') continue;
      jsErrors++;
      const key = `${e.message ?? 'Unknown error'}|${e.url ?? ''}`;
      const cur = jsMessages.get(key) ?? { message: (e.message ?? 'Unknown error').slice(0, 160), url: e.url, count: 0 };
      cur.count++;
      jsMessages.set(key, cur);
    }
  }
  return {
    failedRequests,
    jsErrors,
    breakdown,
    endpoints,
    jsSamples: [...jsMessages.values()].sort((a, b) => b.count - a.count).slice(0, 8),
  };
}

function deviceReport(sessions: BrowserSession[], device: 'desktop' | 'mobile'): DeviceReport {
  const list = sessions.filter((s) => s.device === device);
  const ttfb = list.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
  const lcp = list.map((s) => s.metrics.lcpMs).filter((v): v is number => v != null);
  const cls = list.map((s) => s.metrics.cls).filter((v): v is number => v != null);
  const tbt = list.map((s) => s.metrics.tbtMs).filter((v): v is number => v != null);
  const requests = sum(list.map((s) => s.requests.total));
  const failed = sum(list.map((s) => s.requests.failed));
  const uniqueVisitors = new Set(list.map((s) => s.visitorIndex)).size;
  return {
    sessions: list.length,
    visitors: uniqueVisitors,
    lcp: percentiles(lcp),
    cls: percentiles(cls, 3),
    tbt: percentiles(tbt),
    ttfb: percentiles(ttfb),
    pageSuccessRate: ratio(list.filter((s) => s.ok).length, list.length),
    requestFailureRate: ratio(failed, requests),
  };
}

function cohortReport(sessions: BrowserSession[], cohort: 'cold' | 'warm'): CohortReport {
  const list = sessions.filter((s) => s.cohort === cohort);
  const ttfb = list.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
  const lcp = list.map((s) => s.metrics.lcpMs).filter((v): v is number => v != null);
  const requests = sum(list.map((s) => s.requests.total));
  const failed = sum(list.map((s) => s.requests.failed));
  return {
    sessions: list.length,
    ttfb: percentiles(ttfb),
    lcp: percentiles(lcp),
    requestFailureRate: ratio(failed, requests),
  };
}

function aggregateResources(sessions: BrowserSession[]): ResourcesReport {
  const byType = new Map<string, { count: number; bytes: number }>();
  const third = new Map<string, { domain: string; count: number; bytes: number; timeMs: number }>();
  const slow = new Map<string, { item: BrowserSession['requests']['slowest'][number]; totalMs: number; count: number }>();
  const lcpMap = new Map<string, { label: string; count: number; bytes: number; bytesCount: number; tag?: string }>();
  const cache = new Map<string, number>();

  for (const s of sessions) {
    for (const [type, d] of Object.entries(s.requests.byType)) {
      const cur = byType.get(type) ?? { count: 0, bytes: 0 };
      cur.count += d.count;
      cur.bytes += d.bytes;
      byType.set(type, cur);
    }
    for (const t of s.requests.thirdParties) {
      const cur = third.get(t.domain) ?? { domain: t.domain, count: 0, bytes: 0, timeMs: 0 };
      cur.count += t.count;
      cur.bytes += t.bytes;
      cur.timeMs += t.timeMs;
      third.set(t.domain, cur);
    }
    for (const r of s.requests.slowest) {
      const key = `${r.type}|${r.url}`;
      const cur = slow.get(key) ?? { item: r, totalMs: 0, count: 0 };
      cur.totalMs += r.ms;
      cur.count++;
      if (r.ms > cur.item.ms) cur.item = r;
      slow.set(key, cur);
    }
    if (s.lcpElement) {
      const el = s.lcpElement;
      let label: string;
      if (el.url) {
        try {
          const u = new URL(el.url);
          label = `${el.tag} ${u.pathname}`;
        } catch {
          label = `${el.tag} ${el.url}`;
        }
      } else if (el.text) label = `${el.tag} “${el.text.slice(0, 40)}”`;
      else label = el.tag || 'unknown element';
      const cur = lcpMap.get(label) ?? { label, count: 0, bytes: 0, bytesCount: 0, tag: el.tag };
      cur.count++;
      if (el.sizeBytes != null) {
        cur.bytes += el.sizeBytes;
        cur.bytesCount++;
      }
      lcpMap.set(label, cur);
    }
    if (s.cache?.html) {
      const raw = String(s.cache.html).toUpperCase();
      const norm = /HIT|STALE|REVALIDATED/.test(raw) ? 'HIT' : /MISS|BYPASS|EXPIRED/.test(raw) ? 'MISS' : /DYNAMIC|PRERENDER/.test(raw) ? 'DYNAMIC' : raw.slice(0, 24);
      cache.set(norm, (cache.get(norm) ?? 0) + 1);
    }
  }

  const byTypeList = [...byType.entries()]
    .map(([type, d]) => ({ type, count: d.count, bytes: d.bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  const thirdList = [...third.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 10);
  const slowest = [...slow.values()]
    .map((v) => ({ ...v.item, ms: Math.round(v.totalMs / v.count), count: v.count }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 8);
  const lcpElements = [...lcpMap.values()]
    .map((e) => ({ label: e.label, count: e.count, bytes: e.bytesCount ? Math.round(e.bytes / e.bytesCount) : undefined, tag: e.tag }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
  const cacheStatuses = [...cache.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);

  return {
    byType: byTypeList,
    thirdParties: thirdList,
    slowest,
    lcpElements,
    cacheStatuses,
    pageWeightLabel: '',
  };
}

function mergeEgress(raw: RawRunData[], sessions: BrowserSession[]): EgressReportItem[] {
  const map = new Map<string, EgressReportItem>();
  const ensure = (ip: string, family: 'v4' | 'v6', verified: boolean, region: string, role: EgressReportItem['role'], source?: string) => {
    const cur = map.get(ip) ?? { ip, source, family, verified, regions: [], role, sessions: 0 };
    if (!cur.regions.includes(region)) cur.regions.push(region);
    cur.verified = cur.verified || verified;
    cur.source = cur.source ?? source;
    map.set(ip, cur);
  };
  for (const job of raw) {
    for (const e of job.egress) ensure(e.observedIp ?? e.source, e.observedIp?.includes(':') ? 'v6' : e.family, e.verified, e.region, e.role, e.source);
  }
  for (const s of sessions) {
    if (!s.egressIp) continue;
    const info = raw.flatMap((j) => j.egress).find((e) => e.observedIp === s.egressIp || e.source === s.egressIp || e.source === s.egressSource);
    ensure(s.egressIp, s.egressIp.includes(':') ? 'v6' : 'v4', info?.verified ?? false, s.region, info?.role ?? 'probe', info?.source ?? s.egressSource);
    map.get(s.egressIp)!.sessions++;
  }
  return [...map.values()].sort((a, b) => Number(b.verified) - Number(a.verified) || b.sessions - a.sessions || a.ip.localeCompare(b.ip));
}

export function buildReport(input: BuildReportInput): RunReport {
  const { profile } = input;
  const raw = input.raw;
  const allSessions = raw.flatMap((j) => j.browserSessions).sort((a, b) => a.startedAt - b.startedAt);
  const protocol = mergeProtocols(raw.map((j) => j.protocol));
  const mergedSeries = mergeTimeSeries(raw);
  let buckets = mergedSeries.buckets;
  let maxT = mergedSeries.maxT;
  if (!buckets.size && allSessions.length) {
    buckets = fallbackBuckets(allSessions);
    maxT = [...buckets.keys()].reduce((m, k) => (k > m ? k : m), 0);
  }
  for (let t = 0; t <= maxT; t++) if (!buckets.has(t)) buckets.set(t, { active: 0, requests: 0, errors: 0, ttfb: [] });

  const timeSeries: ReportTimePoint[] = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => {
      const p = percentiles(b.ttfb);
      return {
        t,
        active: b.active,
        rps: round(b.requests / 1, 1),
        p95TtfbMs: p ? p.p95 : null,
        errorRate: ratio(b.errors, b.requests),
      };
    });

  const seriesPeak = timeSeries.reduce((m, p) => (p.active > m ? p.active : m), 0);
  const peakActive = Math.max(allSessions.length > 0 ? 1 : 0, seriesPeak);
  const activeBuckets = [...buckets.entries()].filter(([, b]) => b.active > 0 && b.ttfb.length > 0);
  let earlyP95: number | null = null;
  let peakP95: number | null = null;
  let concurrencyRise: number | null = null;
  if (peakActive > 0 && activeBuckets.length >= 2) {
    const low = activeBuckets.filter(([, b]) => b.active <= Math.max(1, peakActive * 0.35));
    const high = activeBuckets.filter(([, b]) => b.active >= peakActive * 0.7);
    const lowTtfb = low.flatMap(([, b]) => b.ttfb);
    const highTtfb = high.flatMap(([, b]) => b.ttfb);
    const lp = percentiles(lowTtfb);
    const hp = percentiles(highTtfb);
    if (lp && hp && lp.p95 > 0) {
      earlyP95 = lp.p95;
      peakP95 = hp.p95;
      concurrencyRise = round(hp.p95 / lp.p95, 2);
    }
  }

  const endpointOnset: Record<string, EndpointOnset | undefined> = {};
  for (const s of allSessions) {
    for (const e of s.errors) {
      if (e.kind === 'js' || e.kind === 'console') continue;
      const ep = endpointOf(e.url, '/');
      if (endpointOnset[ep]) continue;
      const point = timeSeries.find((p) => p.t >= Math.round(s.startedSecond)) ?? timeSeries[Math.min(timeSeries.length - 1, Math.round(s.startedSecond))];
      if (point && point.active > 0) endpointOnset[ep] = { active: point.active, second: Math.round(s.startedSecond) };
    }
  }

  const endpoints = mergeEndpoints(allSessions, protocol);
  const browserRequests = sum(allSessions.map((s) => s.requests.total));
  const browserFailed = sum(allSessions.map((s) => s.requests.failed));
  const protocolRequests = protocol?.requests ?? 0;
  const protocolFailed = protocol?.failed ?? 0;
  const requests = browserRequests + protocolRequests;
  const failedRequests = browserFailed + protocolFailed;
  const requestFailureRate = ratio(failedRequests, requests);
  const sessions = allSessions.length;
  const cleanSessions = allSessions.filter((s) => s.ok && s.errors.length === 0 && s.requests.failed === 0).length;
  const pageSuccessRate = sessions > 0 ? ratio(allSessions.filter((s) => s.ok).length, sessions) : ratio(protocolRequests - protocolFailed, protocolRequests);

  const errors = buildErrorReport(allSessions, protocol, failedRequests, endpoints);
  const resources = aggregateResources(allSessions);
  resources.pageWeightLabel = resources.byType.length ? formatBytes(medianOf(allSessions.map((s) => s.requests.bytes))) : '—';

  const browserTtfb = allSessions.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
  const protocolHtml = protocol?.htmlTtfbSamples ?? [];
  const allTtfb = [...browserTtfb, ...protocolHtml];
  const ttfb = percentiles(allTtfb);
  const protocolTtfb = percentiles(protocolHtml);

  const lcpDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const lcpMobile = percentiles(allSessions.filter((s) => s.device === 'mobile').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const lcpAll = percentiles(allSessions.map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const clsDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const clsMobile = percentiles(allSessions.filter((s) => s.device === 'mobile').map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const clsAll = percentiles(allSessions.map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const tbtDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.tbtMs).filter((v): v is number => v != null));
  const tbtMobile = percentiles(allSessions.filter((s) => s.device === 'mobile').map((s) => s.metrics.tbtMs).filter((v): v is number => v != null));

  const devices = { desktop: deviceReport(allSessions, 'desktop'), mobile: deviceReport(allSessions, 'mobile') };
  const cohorts = { cold: cohortReport(allSessions, 'cold'), warm: cohortReport(allSessions, 'warm') };

  const egressItems = mergeEgress(raw, allSessions);
  const uniqueIps = egressItems.length;
  const verifiedIps = egressItems.filter((e) => e.verified).length;
  const ipFamilies = { v4: egressItems.filter((e) => e.family === 'v4').length, v6: egressItems.filter((e) => e.family === 'v6').length };

  // Regions.
  const regionNames: string[] = [];
  for (const j of raw) if (!regionNames.includes(j.region)) regionNames.push(j.region);
  for (const s of allSessions) if (!regionNames.includes(s.region)) regionNames.push(s.region);
  const regions: RegionReport[] = regionNames.map((region) => {
    const rSessions = allSessions.filter((s) => s.region === region);
    const rJobs = raw.filter((j) => j.region === region);
    const rProtocolSamples = rJobs.flatMap((j) => j.protocol?.htmlTtfbSamples ?? []);
    const rProtocolFailed = sum(rJobs.map((j) => j.protocol?.failed ?? 0));
    const rProtocolRequests = sum(rJobs.map((j) => j.protocol?.requests ?? 0));
    const rTtfb = [...rSessions.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null), ...rProtocolSamples];
    const rRequests = sum(rSessions.map((s) => s.requests.total)) + rProtocolRequests;
    const rFailed = sum(rSessions.map((s) => s.requests.failed)) + rProtocolFailed;
    const assignedBrowser = rJobs.reduce((a, j) => a + (j.visitorsAssigned ?? 0), 0);
    const assignedProtocol = rJobs.reduce((a, j) => a + (j.protocolVisitorsAssigned ?? 0), 0);
    const distinctVisitors = new Set(rSessions.map((s) => s.visitorIndex)).size;
    const rIps = [...new Set([...rSessions.map((s) => s.egressIp).filter((v): v is string => !!v), ...rJobs.flatMap((j) => j.egress.map((e) => e.observedIp ?? e.source))])];
    return {
      region: region.toUpperCase(),
      visitors: (assignedBrowser || distinctVisitors) + assignedProtocol,
      sessions: rSessions.length,
      pageSuccessRate: rSessions.length ? ratio(rSessions.filter((s) => s.ok).length, rSessions.length) : ratio(rProtocolRequests - rProtocolFailed, rProtocolRequests),
      p95TtfbMs: rTtfb.length ? percentile(rTtfb, 0.95) : null,
      p75LcpMobileMs: p75(rSessions.filter((s) => s.device === 'mobile').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null)),
      p75LcpDesktopMs: p75(rSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null)),
      p95Ttfb: percentiles(rTtfb),
      failedRequests: rFailed,
      requests: rRequests,
      requestFailureRate: ratio(rFailed, rRequests),
      ips: rIps,
    };
  });

  const summary: ReportSummary = {
    visitorsRequested: profile.visitors,
    browserVisitors: profile.browserVisitors,
    protocolVisitors: profile.protocolVisitors,
    protocolIterations: protocol?.iterations ?? 0,
    protocolRequests,
    sessions,
    pageSuccessRate,
    cleanSessions,
    requests,
    failedRequests,
    requestFailureRate,
    jsErrors: errors.jsErrors,
    ttfb,
    protocolTtfb,
    lcpDesktop,
    lcpMobile,
    lcpAll,
    clsAll,
    clsDesktop,
    clsMobile,
    tbtDesktop,
    tbtMobile,
    bytesMedian: medianOf(allSessions.map((s) => s.requests.bytes)),
    bytesP95: percentile(allSessions.map((s) => s.requests.bytes), 0.95) ?? 0,
    requestsPerSession: sessions ? round(browserRequests / sessions) : 0,
    uniqueIps,
    verifiedIps,
    coldP95TtfbMs: cohorts.cold.ttfb?.p95 ?? null,
    warmP95TtfbMs: cohorts.warm.ttfb?.p95 ?? null,
    peakActive,
    concurrencyRise,
  };

  // Blocked detection: main-doc 403/429 or challenge markers.
  const blockedSessions = allSessions.filter((s) => s.status === 403 || s.status === 429 || s.errors.some((e) => /challenge|captcha|cloudflare|just a moment|access denied|bot/i.test(e.message ?? '') || /challenge|captcha/i.test(e.url ?? '')));
  const targetBlocked = sessions >= 5 && blockedSessions.length / sessions >= 0.2;
  const blockedReason = targetBlocked ? `${blockedSessions.length} of ${sessions} page loads were rejected (HTTP 403/429 or challenge)` : undefined;

  const diagnosticsInput: DiagnosticsInput = {
    summary,
    timeSeries,
    regions,
    devices,
    cohorts,
    errors,
    resources,
    endpointOnset,
    targetBlocked,
    blockedReason,
    aborted: !!input.aborted,
    abortReason: input.abortReason,
    earlyP95,
    peakP95,
  };
  const verdict = computeVerdict(diagnosticsInput);
  const checks = buildChecks(diagnosticsInput);
  const findings: Finding[] = buildFindings(diagnosticsInput);

  // Provenance.
  let ipModeUsed: IpModeUsed = 'probe';
  const modeCounts = new Map<IpModeUsed, number>();
  for (const j of raw) modeCounts.set(j.ipModeUsed, (modeCounts.get(j.ipModeUsed) ?? 0) + 1);
  for (const [m, c] of modeCounts) {
    if (c === Math.max(...modeCounts.values())) {
      ipModeUsed = m;
      break;
    }
  }
  const warnings = [...new Set([...(input.warnings ?? []), ...raw.flatMap((j) => j.warnings), ...raw.flatMap((j) => j.errors ?? [])])];
  const provenanceNotes: string[] = [];
  if (profile.browserVisitors > 1 && uniqueIps < profile.browserVisitors) {
    const ipPhrase = verifiedIps === uniqueIps
      ? `${uniqueIps} verified source IP${uniqueIps === 1 ? '' : 's'}`
      : `${uniqueIps} source IP${uniqueIps === 1 ? '' : 's'} (${verifiedIps} verified)`;
    provenanceNotes.push(`${profile.browserVisitors} browser visitors shared ${ipPhrase}.`);
  }
  if (ipModeUsed === 'ipv6') {
    provenanceNotes.push('IPv6 addresses in one /64 share an ASN and geo and count as one client to Cloudflare-style rate limiters.');
  }
  if (profile.mode === 'crowd' && uniqueIps < profile.browserVisitors) {
    provenanceNotes.push(`Crowd run produced ${uniqueIps} unique IPs for ${profile.browserVisitors} visitors. Add more probes or an owned IPv4 pool for 1:1 unique IPv4s.`);
  }
  if (profile.protocolVisitors > 0) {
    provenanceNotes.push('Browser visitors supply Web Vitals; protocol visitors replay HTML/assets/APIs to add concurrency and error coverage.');
  }
  if (input.run.sandbox) provenanceNotes.push('Sandbox run for an unverified preview URL: limited to 5 visitors, 1 region, 30 seconds and a private report.');
  if (input.run.isDemo) provenanceNotes.push('Demo run against LoadParty’s own demo site with a deliberately fragile API and heavy hero image.');
  if (targetBlocked) provenanceNotes.push('The target rejected a meaningful share of page loads; verdict is inconclusive until the traffic is allowed.');
  if (input.aborted && input.abortReason) provenanceNotes.push(`Run ended early: ${input.abortReason}`);

  const provenance: Provenance = {
    ipMode: profile.ipMode,
    ipModeUsed,
    requestedVisitors: profile.visitors,
    browserVisitors: profile.browserVisitors,
    protocolVisitors: profile.protocolVisitors,
    uniqueIps,
    verifiedIps,
    ipFamilies,
    ips: egressItems,
    regions: regions.map((r) => r.region),
    mobileShare: profile.mobileShare,
    coldCohort: profile.coldCohort,
    throttling:
      profile.mobileShare > 0
        ? `${Math.round(profile.mobileShare * 100)}% of browser visitors are mobile-emulated (Slow 4G: 150ms RTT / 1.6 Mbps down, 4× CPU slowdown); desktop sessions are unthrottled.`
        : 'Desktop sessions only; unthrottled.',
    cacheNote: `First ${profile.coldCohort} browser session${profile.coldCohort === 1 ? '' : 's'} are the cold cohort; the rest are warm. The CDN was not purged; cache headers are reported.`,
    notes: provenanceNotes,
  };

  const targetJobs = raw.map((j) => j.target);
  const targetAddresses = [...new Set(targetJobs.flatMap((t) => t.addresses ?? []))];
  const methodNotes = [
    'Indicative single run: repeat or use a 3-run median for confident p95/p99 and before/after claims.',
    'Datacenter IPs, not residential visitors: analytics may filter this traffic and some WAFs may challenge it.',
    'Mobile is emulated (throttled CPU/network), not a real device; TBT/long tasks are a lab proxy for INP.',
    'Only the tested page and its subresources were exercised; no logins, forms or destructive actions were performed.',
  ];
  if (input.run.sandbox) methodNotes.push('Sandbox run: unverified preview host, limited scope.');
  if (input.run.isDemo) methodNotes.push('Demo run: target is LoadParty’s own demo site.');

  const method: MethodReport = {
    toolVersion: input.toolVersion ?? BRAND.version,
    profileName: profile.name,
    rampSeconds: profile.rampSeconds,
    holdSeconds: profile.holdSeconds,
    downSeconds: profile.downSeconds,
    startedAt: iso(input.run.startedAt),
    finishedAt: iso(input.run.finishedAt),
    totalDurationMs: Math.max(0, input.run.finishedAt - input.run.startedAt),
    abortReason: input.abortReason,
    targetUrl: raw[0]?.target.url ?? input.run.url,
    targetAddresses,
    hasIpv6: raw.some((j) => j.target.hasIpv6),
    probeRegions: [...new Set(raw.map((j) => j.region.toUpperCase()))],
    notes: methodNotes,
  };

  const screenshots: { desktop?: string; mobile?: string } = {};
  for (const j of raw) {
    if (!screenshots.desktop && j.screenshots?.desktop) screenshots.desktop = j.screenshots.desktop;
    if (!screenshots.mobile && j.screenshots?.mobile) screenshots.mobile = j.screenshots.mobile;
  }

  const runInfo: ReportRunInfo = {
    id: input.run.id,
    slug: input.run.slug,
    url: input.run.url,
    host: input.run.host,
    label: input.run.label,
    profile: input.run.profile,
    mode: input.run.mode,
    verdict,
    status: input.run.status,
    visibility: input.run.visibility,
    sandbox: !!input.run.sandbox,
    startedAt: iso(input.run.startedAt),
    finishedAt: iso(input.run.finishedAt),
    durationMs: Math.max(0, input.run.finishedAt - input.run.startedAt),
    regionLabels: input.regionLabels ?? regions.map((r) => r.region),
    aborted: !!input.aborted,
    abortReason: input.abortReason,
    isDemo: input.run.isDemo,
  };

  return {
    version: BRAND.reportVersion,
    generatedAt: new Date().toISOString(),
    run: runInfo,
    summary,
    timeSeries,
    regions,
    devices,
    cohorts,
    errors,
    resources,
    findings,
    checks,
    provenance,
    method,
    screenshots,
    warnings,
  };
}

function medianOf(values: number[]): number {
  if (!values.length) return 0;
  return percentile(values, 0.5) ?? 0;
}

export { mean, formatMs, formatPercent, formatBytes, domainOf };
