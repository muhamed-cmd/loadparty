import net from 'node:net';
import { canonicalizeIp } from './net-safety.js';
import { addTiming, histogramStats } from './stats.js';
import { endpointGrade } from './policy.js';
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
    const hist = merged.htmlHistogram ??= {} as Record<string,number>;
    if (p.htmlHistogram) {
      for (const [k,v] of Object.entries(p.htmlHistogram)) hist[k] = (hist[k] ?? 0) + v;
    } else for (const ms of p.htmlTtfbSamples) addTiming(hist,ms);
    for (const [k, v] of Object.entries(p.statusCounts)) merged.statusCounts[k] = (merged.statusCounts[k] ?? 0) + v;
    for (const e of p.errors) if (merged.errors.length < 400) merged.errors.push(e);
    for (const [ep, d] of Object.entries(p.endpoints)) {
      const target = (merged.endpoints[ep] ??= { requests: 0, failed: 0, statuses: {} });
      target.requests += d.requests;
      target.failed += d.failed;
      for (const [s, c] of Object.entries(d.statuses)) target.statuses[s] = (target.statuses[s] ?? 0) + c;
    }
  }
  return merged;
}

interface Bucket { active: number; browser: number; replay: number; inFlight: number; requests: number; errors: number; ttfb: number[] }
function emptyBucket(): Bucket {
  return { active: 0, browser: 0, replay: 0, inFlight: 0, requests: 0, errors: 0, ttfb: [] };
}

function mergeTimeSeries(raw: RawRunData[]) {
  const buckets = new Map<number, Bucket>();
  const epoch = Math.min(...raw.map(j=>j.startedAt));
  let maxT = 0;
  for (const job of raw) {
    const local = new Map<number,Bucket>();
    for (const b of job.timeSeries) {
      const t = Math.round((job.startedAt - epoch) / 1000 + b.t);
      if (!Number.isSafeInteger(t) || t < 0 || t > 7200) continue;
      const cur = local.get(t) ?? emptyBucket();
      cur.requests += b.requests;
      cur.errors += b.errors;
      for (const v of b.ttfb) if (Number.isFinite(v) && v >= 0) cur.ttfb.push(v);
      if (b.active >= cur.active) {
        cur.active = b.active;
        cur.browser = b.browserActive ?? b.active;
        cur.replay = b.replayActive ?? 0;
        cur.inFlight = b.inFlight ?? 0;
      }
      local.set(t,cur);
      maxT = Math.max(maxT,t);
    }
    for (const [t,point] of local) {
      const cur = buckets.get(t) ?? emptyBucket();
      for (const k of ['active','browser','replay','inFlight','requests','errors'] as const) cur[k] += point[k];
      for (const v of point.ttfb) cur.ttfb.push(v);
      buckets.set(t,cur);
    }
  }
  return { buckets, maxT };
}

function mobileQualified(s: BrowserSession): boolean {
  const c = s.mobileControls;
  return s.device === 'mobile' && !!(c?.device && c.cpu && c.network);
}

function coverage(input: BuildReportInput, attempts: BrowserSession[]): NonNullable<ReportSummary['coverage']> {
  const { profile, raw } = input;
  const reasons: string[] = [];
  const ids = new Set(attempts.map(s=>s.visitorIndex));
  const finished = new Set(attempts.filter(s=>s.requests.total > 0).map(s=>s.visitorIndex));
  const groups = new Map<string,BrowserSession[]>();
  for (const s of attempts) {
    const key = s.visitorIndex + '/' + s.sessionIndex;
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key,group);
  }
  const browserAssigned = sum(raw.map(j=>j.browserVisitorsAssigned ?? ((j.visitorsAssigned ?? 0) - (j.protocolVisitorsAssigned ?? 0))));
  const replayAssigned = sum(raw.map(j=>j.protocolVisitorsAssigned ?? 0));
  const replayStarted = sum(raw.map(j=>new Set(j.protocol?.visitorIds ?? []).size));
  const replayCompleted = sum(raw.map(j=>new Set(j.protocol?.completedVisitorIds ?? []).size));
  for (const j of raw) {
    const replay = j.protocolVisitorsAssigned ?? 0;
    const count = j.browserVisitorsAssigned ?? ((j.visitorsAssigned ?? 0) - replay);
    const okIds = (ids:number[]) => ids.length===replay && new Set(ids).size===replay && ids.every(i=>Number.isSafeInteger(i)&&i>=0&&i<replay);
    if (new Set(j.browserSessions.map(s=>s.visitorIndex)).size!==count || !okIds(j.protocol?.visitorIds ?? []) ||
        !okIds(j.protocol?.completedVisitorIds ?? []) || j.visitorsAssigned!==count+replay) {
      reasons.push('Allocation or delivery evidence is inconsistent within '+j.region+'.');
    }
  }
  if (new Set(raw.map(j=>j.jobId)).size !== raw.length || new Set(attempts.map(s=>s.id)).size !== attempts.length ||
      [...groups.values()].some(g=>g.length > 2 || (g.length===2 && g[1]!.attempts !== 2))) reasons.push('Duplicate job or attempt identifiers.');
  if (browserAssigned !== profile.browserVisitors || ids.size !== profile.browserVisitors || finished.size !== profile.browserVisitors ||
      [...ids].some(i=>!Number.isInteger(i) || i<0 || i>=profile.browserVisitors)) reasons.push('Browser visitor coverage is incomplete.');
  if (replayAssigned !== profile.protocolVisitors || replayStarted !== replayAssigned || replayCompleted !== replayAssigned ||
      raw.some(j=>(j.protocolVisitorsAssigned ?? 0) > (j.protocol?.iterations ?? 0) || (j.protocolVisitorsAssigned ?? 0) > (j.protocol?.requests ?? 0))) reasons.push('Replay coverage is incomplete.');
  if (raw.some(j=>j.errors.length || !j.timeSeries.length)) reasons.push('A probe reported missing telemetry or runtime errors.');
  if (raw.length > 1 && (raw.some(j=>!j.synced) || Math.max(...raw.map(j=>j.startedAt))-Math.min(...raw.map(j=>j.startedAt)) > 250)) reasons.push('Probe synchronisation is unconfirmed.');
  if (input.regionLabels?.some(label=>!raw.some(j=>j.region.toUpperCase()===label.toUpperCase()))) reasons.push('At least one requested region is missing.');
  if (raw.some(j=>j.aborted) || input.aborted || input.run.status !== 'completed') reasons.push('Run did not complete normally.');
  if (attempts.length && !attempts.some(s=>Number.isFinite(s.metrics.ttfbMs))) reasons.push('No browser document timing.');
  return { complete: !reasons.length, reasons, browserAssigned, replayAssigned, browserStarted: ids.size,
    browserCompleted: finished.size, replayStarted, replayCompleted, attempts: attempts.length,
    firstTrySuccesses: [...groups.values()].filter(g=>g[0]?.ok).length,
    eventualSuccesses: [...groups.values()].filter(g=>g.some(s=>s.ok)).length, logicalSessions: groups.size,
    omittedRequests: sum(raw.map(j=>(j.omittedRequests ?? 0)+(j.protocol?.omittedRequests ?? 0))) };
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
  const affected = new Map<string,{regions:Set<string>; visitors:Set<number>}>();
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
    for (const [ep,d] of Object.entries(s.requests.endpoints ?? {})) {
      add(ep,d.requests,d.failed,d.statuses);
      if (d.failed) {
        const group = affected.get(ep) ?? {regions:new Set<string>(),visitors:new Set<number>()};
        group.regions.add(s.region);
        group.visitors.add(s.visitorIndex);
        affected.set(ep,group);
      }
    }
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
    .map(ep=>({...ep,affectedRegions:[...(affected.get(ep.endpoint)?.regions ?? [])],
      affectedBrowserVisitors:affected.get(ep.endpoint)?.visitors.size ?? 0}))
    .sort((a,b)=>{
      const priority = {fail:3,warn:2,pass:1,info:0};
      return priority[endpointGrade(b)] - priority[endpointGrade(a)] || b.failures-a.failures || b.failureRate-a.failureRate;
    });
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
      if (Number.isFinite(n) && n >= 300) statusCounts[n] = (statusCounts[n] ?? 0) + c;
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
  const lcp = list.filter(s=>s.device !== 'mobile' || mobileQualified(s)).map((s) => s.metrics.lcpMs).filter((v): v is number => v != null);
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
  const groups = new Map<string,BrowserSession[]>();
  for (const s of list) {
    const key = s.region+'|'+s.device;
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key,group);
  }
  const strata = [...groups.values()].map(g=>({region:g[0]!.region,device:g[0]!.device,sessions:g.length,
    p95Ms:percentile(g.flatMap(s=>s.metrics.ttfbMs==null?[]:[s.metrics.ttfbMs]),.95)}));
  const ttfb = list.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
  const lcp = list.filter(s=>s.device !== 'mobile' || mobileQualified(s)).map((s) => s.metrics.lcpMs).filter((v): v is number => v != null);
  const requests = sum(list.map((s) => s.requests.total));
  const failed = sum(list.map((s) => s.requests.failed));
  return {
    sessions: list.length, strata,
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
    if (!s.cache?.html) cache.set('UNKNOWN',(cache.get('UNKNOWN') ?? 0)+1);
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

function mergeEgress(raw: RawRunData[], _sessions: BrowserSession[]): EgressReportItem[] {
  const map = new Map<string,EgressReportItem>();
  for (const job of raw) {
    for (const s of job.browserSessions) {
      if (!s.requests.total || !s.egressIp || !net.isIP(s.egressIp)) continue;
      const ip = canonicalizeIp(s.egressIp);
      const info = job.egress.find(e=>e.observedIp && canonicalizeIp(e.observedIp) === ip &&
        (!s.egressSource || e.source === s.egressSource));
      const item: EgressReportItem = map.get(ip) ?? { ip, family: net.isIPv6(ip)?'v6':'v4',
        role:info?.role ?? 'probe', verified:false, sessions:0, regions:[] };
      item.verified ||= Boolean(info?.verified);
      item.sessions++;
      if (!item.regions.includes(s.region)) item.regions.push(s.region);
      map.set(ip,item);
    }
  }
  return [...map.values()].sort((a,b)=>b.sessions-a.sessions || a.ip.localeCompare(b.ip));
}

export function buildReport(input: BuildReportInput): RunReport {
  const { profile } = input;
  const raw = input.raw;
  const allSessions = raw.flatMap((j) => j.browserSessions).sort((a, b) => a.startedAt - b.startedAt);
  const protocol = mergeProtocols(raw.map((j) => j.protocol));
  const mergedSeries = mergeTimeSeries(raw);
  const {buckets, maxT} = mergedSeries;
  const ledger = coverage(input,allSessions);
  for (let t = 0; t <= maxT; t++) if (!buckets.has(t)) buckets.set(t, emptyBucket());

  const timeSeries: ReportTimePoint[] = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => {
      const p = percentiles(b.ttfb);
      return {
        t,
        active: b.active, browserActive: b.browser, replayActive: b.replay, inFlight: b.inFlight, samples: b.ttfb.length,
        rps: round(b.requests / 1, 1),
        p95TtfbMs: p ? p.p95 : null,
        errorRate: ratio(b.errors, b.requests),
      };
    });

  const seriesPeak = timeSeries.reduce((m, p) => (p.active > m ? p.active : m), 0);
  const peakActive = seriesPeak;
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

  const endpointOnset: DiagnosticsInput['endpointOnset'] = Object.create(null);
  const epoch = Math.min(...raw.map(j=>j.startedAt));
  for (const e of [...allSessions.flatMap(s=>s.errors), ...(protocol?.errors ?? [])]) {
    if (e.kind==='js' || e.kind==='console' || e.atMs == null) continue;
    const ep = e.endpoint ?? endpointOf(e.url,'/');
    const second = Math.max(0,Math.floor((e.atMs-epoch)/1000));
    const active = raw.length === 1 ? e.active ?? buckets.get(second)?.active : buckets.get(second)?.active;
    if (active && second < (endpointOnset[ep]?.second ?? Infinity)) endpointOnset[ep] = {active,second};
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
  resources.mobileLcpElements = aggregateResources(allSessions.filter(mobileQualified)).lcpElements;
  resources.unknownSizes = sum(allSessions.map(s=>s.requests.unknownBytes ?? 0));
  const weights = (device: BrowserSession['device']) => {
    const known = allSessions.filter(s=>s.device===device && !s.requests.unknownBytes && Object.keys(s.requests.byType).length);
    return {bytesMedian: percentile(known.map(s=>s.requests.bytes),.5),mediansByType:Object.fromEntries(resources.byType.map(b=>[b.type,percentile(known.map(s=>s.requests.byType[b.type]?.bytes ?? 0),.5)]))};
  };
  resources.byDevice = {desktop:weights('desktop'),mobile:weights('mobile')};
  resources.pageWeightLabel = formatBytes(resources.byDevice.desktop.bytesMedian);

  const browserTtfb = allSessions.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
  const ttfb = percentiles(browserTtfb);
  const protocolTtfb = histogramStats(protocol?.htmlHistogram ?? {});

  const lcpDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const lcpMobile = percentiles(allSessions.filter(mobileQualified).map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const lcpAll = percentiles(allSessions.map((s) => s.metrics.lcpMs).filter((v): v is number => v != null));
  const clsDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const clsMobile = percentiles(allSessions.filter(mobileQualified).map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const clsAll = percentiles(allSessions.map((s) => s.metrics.cls).filter((v): v is number => v != null), 3);
  const tbtDesktop = percentiles(allSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.tbtMs).filter((v): v is number => v != null));
  const tbtMobile = percentiles(allSessions.filter(mobileQualified).map((s) => s.metrics.tbtMs).filter((v): v is number => v != null));

  const devices = { desktop: deviceReport(allSessions, 'desktop'), mobile: deviceReport(allSessions, 'mobile') };
  const ordered = allSessions.filter(s=>s.attempts!==2).sort((a,b)=>a.startedAt-b.startedAt || a.visitorIndex-b.visitorIndex);
  const early = new Set(ordered.slice(0,profile.coldCohort).map(s=>s.id));
  const cohortSessions = ordered.map(s=>({...s,cohort:early.has(s.id)?'cold' as const:'warm' as const}));
  const cohorts = { cold: cohortReport(cohortSessions, 'cold'), warm: cohortReport(cohortSessions, 'warm') };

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

    const rProtocolFailed = sum(rJobs.map((j) => j.protocol?.failed ?? 0));
    const rProtocolRequests = sum(rJobs.map((j) => j.protocol?.requests ?? 0));
    const rTtfb = rSessions.map((s) => s.metrics.ttfbMs).filter((v): v is number => v != null);
    const rRequests = sum(rSessions.map((s) => s.requests.total)) + rProtocolRequests;
    const rFailed = sum(rSessions.map((s) => s.requests.failed)) + rProtocolFailed;
    const assignedBrowser = rJobs.reduce((a, j) => a + (j.browserVisitorsAssigned ?? ((j.visitorsAssigned ?? 0) - (j.protocolVisitorsAssigned ?? 0))), 0);
    const assignedProtocol = rJobs.reduce((a, j) => a + (j.protocolVisitorsAssigned ?? 0), 0);

    const rIps = egressItems.filter(e=>e.regions.includes(region)).map(e=>e.ip);
    return {
      region: region.toUpperCase(),
      visitors: assignedBrowser + assignedProtocol,
      browserAssigned:assignedBrowser, replayAssigned:assignedProtocol,
      browserCompleted:new Set(rSessions.filter(s=>s.requests.total>0).map(s=>s.visitorIndex)).size,
      replayCompleted:sum(rJobs.map(j=>new Set(j.protocol?.completedVisitorIds ?? []).size)),
      sessions: rSessions.length,
      pageSuccessRate: rSessions.length ? ratio(rSessions.filter((s) => s.ok).length, rSessions.length) : ratio(rProtocolRequests - rProtocolFailed, rProtocolRequests),
      p95TtfbMs: rTtfb.length ? percentile(rTtfb, 0.95) : null,
      p75LcpMobileMs: p75(rSessions.filter(mobileQualified).map((s) => s.metrics.lcpMs).filter((v): v is number => v != null)),
      p75LcpDesktopMs: p75(rSessions.filter((s) => s.device === 'desktop').map((s) => s.metrics.lcpMs).filter((v): v is number => v != null)),
      p95Ttfb: percentiles(rTtfb),
      failedRequests: rFailed,
      requests: rRequests,
      requestFailureRate: ratio(rFailed, rRequests),
      ips: rIps,
    };
  });

  const summary: ReportSummary = {
    coverage: ledger, lowP95: earlyP95, peakP95,
    browserPeak: Math.max(0,...timeSeries.map(p=>p.browserActive ?? 0)),
    replayPeak: Math.max(0,...timeSeries.map(p=>p.replayActive ?? 0)),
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

  const challenged = allSessions.filter(s=>s.challengeConfirmed).length;
  const denied = allSessions.filter(s=>s.status===403 || s.challengeConfirmed).length;
  const targetBlocked = sessions >= 5 && denied / sessions >= .2;
  const blockedReason = targetBlocked ? denied+' main documents denied or challenged ('+challenged+' confirmed challenges)' : undefined;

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
  warnings.push(...ledger.reasons);
  if (ledger.omittedRequests) warnings.push(ledger.omittedRequests+' requests omitted by scope or recording limits.');
  const degraded = allSessions.filter(s=>s.device==='mobile' && !mobileQualified(s)).length;
  if (degraded) warnings.push(degraded+' mobile attempts lacked verified controls and were excluded from mobile timing budgets.');
  if (allSessions.some(s=>s.status===429)) warnings.push('Main-document HTTP 429 indicates throttling. Its source is unknown.');
  const provenanceNotes: string[] = ['IP observations come from an echo service. Only target-side logs can confirm source addresses.'];
  if (egressItems.some(e=>e.ip.startsWith('127.') || e.ip==='::1')) provenanceNotes.push('Local loopback observations do not establish public egress.');
  if (new Set(allSessions.map(s=>s.visitorIndex)).size < new Set(allSessions.map(s=>s.visitorIndex+'|'+s.egressIp)).size)
    provenanceNotes.push('A visitor changed source between attempts. Counts are per observed session.');
  if (ledger.browserStarted > 1 && uniqueIps < ledger.browserStarted) {
    const ipPhrase = verifiedIps === uniqueIps
      ? `${uniqueIps} verified source IP${uniqueIps === 1 ? '' : 's'}`
      : `${uniqueIps} source IP${uniqueIps === 1 ? '' : 's'} (${verifiedIps} verified)`;
    provenanceNotes.push(`${ledger.browserStarted} browser visitors used ${ipPhrase}.`);
  }
  if (ipModeUsed === 'ipv6') {
    provenanceNotes.push('IPv6 addresses in one /64 share an ASN and geo and count as one client to Cloudflare-style rate limiters.');
  }
  if (profile.mode === 'crowd' && uniqueIps < profile.browserVisitors) {
    provenanceNotes.push('The recorded evidence cannot establish a distinct source for each planned visitor.');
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
    mobileShare: devices.mobile.sessions / Math.max(1,sessions),
    coldCohort: cohorts.cold.sessions,
    throttling: allSessions.filter(mobileQualified).length + ' of ' + devices.mobile.sessions + ' mobile attempts applied device, 4× CPU and network controls. Desktop sessions use no throttling.',
    cacheNote: 'Early and later attempts use fresh contexts. Routing affects browser cache behaviour. CDN cache state is uncontrolled.',
    notes: provenanceNotes,
  };

  const targetJobs = raw.map((j) => j.target);
  const targetAddresses = [...new Set(targetJobs.flatMap((t) => t.addresses ?? []))];
  const methodNotes = [
    'Indicative single run: repeat or use a 3-run median for confident p95/p99 and before/after claims.',
    'Datacenter IPs, not residential visitors: analytics may filter this traffic and some WAFs may challenge it.',
    'Mobile is emulated (throttled CPU/network), not a real device; TBT/long tasks are a lab proxy for INP.',
    'Only authorised same-origin GET requests are permitted. Browser timings include navigation overhead. Replay timings are separate.',
    'Blocking time sums long-task excess over 50 ms from navigation to collection.',
    'Replay respects captured offsets, skips disallowed requests and does not execute scripts.',
  ];
  if (input.run.sandbox) methodNotes.push('Sandbox run: unverified preview host, limited scope.');
  if (input.run.isDemo) methodNotes.push('Demo run: target is LoadParty’s own demo site.');

  const method: MethodReport = {
    toolVersion: input.toolVersion ?? BRAND.version,
    profileName: profile.name,
    rampSeconds: profile.rampSeconds,
    holdSeconds: profile.holdSeconds,
    downSeconds: 0,
    startedAt: iso(input.run.startedAt),
    finishedAt: iso(input.run.finishedAt),
    totalDurationMs: Math.max(0, input.run.finishedAt - input.run.startedAt),
    abortReason: input.abortReason,
    targetUrl: (raw[0]?.target.url ?? input.run.url).split(/[?#]/)[0]!,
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
    url: input.run.url.split(/[?#]/)[0]!,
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
