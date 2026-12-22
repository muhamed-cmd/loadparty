/**
 * HTTP protocol engine (record/replay) for hybrid and http modes.
 *
 * Recording performs one real (unmeasured) browser visit to capture the GET
 * request graph. Replay uses Node http/https with direct source binding or a
 * BYOP proxy; each virtual user fetches the HTML then subresources with
 * per-host concurrency.
 */
import net from 'node:net';
import type { Browser } from 'playwright';
import { isSameSiteHost } from '../core/net-safety.js';
import type {
  JobSpec,
  ProtocolSummary,
  Scenario,
  ScenarioRequest,
  SessionError,
} from '../core/types.js';
import { DESKTOP_UA, installBrowserSafetyGuard } from './browser.js';
import { protocolViaFor, type EgressEntry, type EgressPlan, type TargetInfo } from './egress.js';
import { pickPersona } from './persona.js';
import { RunState } from './state.js';
import { endpointPath, isBlockedHostname, isPrivateAddress, normalizeIp, requestVia, sleep, type ViaOptions } from './support.js';

const RECORD_HEADERS = [
  'accept',
  'accept-encoding',
  'accept-language',
  'user-agent',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'referer',
  'origin',
  'content-type',
  'cache-control',
  'upgrade-insecure-requests',
];

const HTML_HEADERS: Record<string, string> = {
  'user-agent': DESKTOP_UA,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
  'accept-encoding': 'gzip, deflate, br',
};

const SUBRESOURCE_ACCEPT: Record<string, string> = {
  script: '*/*',
  style: 'text/css,*/*;q=0.1',
  image: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
  font: 'application/font-woff2;q=1.0,*/*;q=0.1',
  xhr: 'application/json, text/plain, */*',
  fetch: '*/*',
};

function subsetHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of RECORD_HEADERS) {
    const v = headers[key];
    if (v != null) out[key] = v;
  }
  return out;
}

function isReplayableRequestUrl(rawUrl: string, allowPrivateTargets: boolean): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (!allowPrivateTargets) {
    const stripped = normalizeIp(u.hostname);
    if (isBlockedHostname(stripped)) return false;
    if (net.isIP(stripped) && isPrivateAddress(stripped)) return false;
  }
  return true;
}

export async function recordScenario(
  browser: Browser,
  job: JobSpec,
  target: TargetInfo,
  log: (m: string) => void,
): Promise<Scenario | null> {
  const allowPrivate = !!job.allowPrivateTargets;
  let browserVersion: string | undefined;
  try {
    browserVersion = browser.version();
  } catch {
    browserVersion = undefined;
  }
  const persona = pickPersona({ region: job.region, device: 'desktop', seed: `${job.runId}:protocol`, browserVersion });
  const context = await browser.newContext({
    acceptDownloads: false,
    viewport: persona.viewport,
    screen: persona.screen,
    deviceScaleFactor: persona.deviceScaleFactor,
    locale: persona.locale,
    timezoneId: persona.timezoneId,
    userAgent: persona.userAgent,
    extraHTTPHeaders: { 'Accept-Language': persona.acceptLanguage },
  });
  try {
    const page = await context.newPage();
    if (!allowPrivate) {
      await installBrowserSafetyGuard(context, page.mainFrame(), target.host, new Map(), !!job.allowCrossSiteRedirects);
    }
    const requests: ScenarioRequest[] = [];
    let start = 0;
    page.on('request', (req) => {
      if (requests.length >= 250) return;
      if (req.method() !== 'GET') return;
      if (!isReplayableRequestUrl(req.url(), allowPrivate)) return;
      const now = Date.now();
      if (start === 0) start = now;
      requests.push({
        url: req.url(),
        method: 'GET',
        resourceType: req.resourceType(),
        headers: subsetHeaders(req.headers()),
        startOffsetMs: Math.round(now - start),
      });
    });
    try {
      await page.goto(target.url, { waitUntil: 'load', timeout: 30_000 });
      await sleep(1_500);
    } catch (err) {
      log(`scenario recording failed: ${(err as Error).message}`);
      return null;
    }
    if (!requests.length) {
      log('scenario recording captured no HTTP(S) GET requests; skipping protocol replay');
      return null;
    }
    return {
      targetUrl: target.url,
      recordedAt: new Date().toISOString(),
      durationMs: Date.now() - start,
      requests: requests.slice(0, 250),
      note: 'GET-only recording; no cookies or auth headers stored.',
      browserVersion,
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

interface FetchResult {
  status: number;
  bytes: number;
  ttfbMs: number;
  finalUrl: string;
  error?: string;
}

async function fetchHtml(
  url: string,
  targetHost: string,
  via: ViaOptions,
  runHeaders: Record<string, string>,
  allowPrivateTargets: boolean,
): Promise<FetchResult> {
  let current = url;
  let totalBytes = 0;
  let ttfbMs = 0;
  let lastStatus = 0;
  for (let i = 0; i < 6; i++) {
    const res = await requestVia(current, {
      method: 'GET',
      headers: { ...HTML_HEADERS, ...runHeaders },
      via,
      timeoutMs: 30_000,
      allowPrivateTargets,
    });
    lastStatus = res.status;
    totalBytes += res.bytes;
    ttfbMs = res.ttfbMs;
    const location = res.headers['location'];
    if (res.status >= 300 && res.status < 400 && location) {
      const next = new URL(location, current);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new Error(`Redirected to unsupported protocol ${next.protocol}`);
      }
      if (!allowPrivateTargets) {
        const stripped = normalizeIp(next.hostname);
        if (isBlockedHostname(stripped) || (net.isIP(stripped) && isPrivateAddress(stripped))) {
          throw new Error(`Redirected to private/blocked target ${next.hostname}`);
        }
        if (!isSameSiteHost(targetHost, next.hostname)) {
          throw new Error(`Redirected off verified host (${targetHost} -> ${next.hostname})`);
        }
      }
      current = next.toString();
      continue;
    }
    return {
      status: res.status,
      bytes: totalBytes,
      ttfbMs,
      finalUrl: current,
      error: res.status >= 400 ? `HTTP ${res.status}` : undefined,
    };
  }
  return { status: lastStatus, bytes: totalBytes, ttfbMs, finalUrl: current, error: 'too many redirects' };
}

export interface ProtocolLoopOptions {
  job: JobSpec;
  target: TargetInfo;
  scenario: Scenario | null;
  plan: EgressPlan;
  state: RunState;
  log: (m: string) => void;
}

export async function runProtocolLoop(opts: ProtocolLoopOptions): Promise<ProtocolSummary> {
  const { job, target, scenario, plan, state } = opts;
  const allowPrivateTargets = !!job.allowPrivateTargets;
  const summary: ProtocolSummary = {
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
  const protocolVUs = Math.max(0, job.protocolVisitors);
  if (!protocolVUs || !scenario) return summary;

  const replayPersona = pickPersona({
    region: job.region,
    device: 'desktop',
    seed: `${job.runId}:protocol`,
    browserVersion: scenario.browserVersion,
  });
  const runHeaders: Record<string, string> = {
    'user-agent': replayPersona.userAgent,
    'accept-language': replayPersona.acceptLanguage,
  };
  const subresources = scenario.requests.filter((r) => {
    if (!isReplayableRequestUrl(r.url, allowPrivateTargets)) return false;
    try {
      return (
        new URL(r.url).pathname !== new URL(scenario.targetUrl).pathname ||
        new URL(r.url).hostname !== new URL(scenario.targetUrl).hostname
      );
    } catch {
      return false;
    }
  });

  let egressCursor = 0;
  const pickEgress = (): EgressEntry => {
    const entry = plan.entries[egressCursor % Math.max(1, plan.entries.length)] ?? {
      info: { source: 'probe-direct', family: 'v4', verified: false, region: job.region, role: 'probe' },
      kind: 'direct',
    };
    egressCursor++;
    return entry;
  };

  const bumpStatus = (status: number): void => {
    summary.statusCounts[String(status)] = (summary.statusCounts[String(status)] ?? 0) + 1;
  };
  const bumpEndpoint = (url: string, status: number): void => {
    const path = endpointPath(url);
    const ep = (summary.endpoints[path] ??= { requests: 0, failed: 0, statuses: {} });
    ep.requests++;
    if (status >= 400) ep.failed++;
    ep.statuses[String(status)] = (ep.statuses[String(status)] ?? 0) + 1;
  };
  const addError = (err: SessionError): void => {
    if (summary.errors.length < 400) summary.errors.push(err);
  };

  const fetchSubresource = async (r: ScenarioRequest, via: ViaOptions): Promise<void> => {
    const headers: Record<string, string> = {
      accept: SUBRESOURCE_ACCEPT[r.resourceType] ?? '*/*',
      'accept-encoding': 'gzip, deflate, br',
      'accept-language': 'en-US,en;q=0.9',
      'user-agent': DESKTOP_UA,
      ...r.headers,
      ...runHeaders,
    };
    try {
      const res = await requestVia(r.url, {
        method: 'GET',
        headers,
        via,
        timeoutMs: 20_000,
        allowPrivateTargets,
      });
      summary.requests++;
      summary.bytes += res.bytes;
      summary.requestTtfbSamples.push(res.ttfbMs);
      bumpStatus(res.status);
      bumpEndpoint(r.url, res.status);
      if (res.status >= 400) {
        summary.failed++;
        addError({ kind: 'http', status: res.status, url: r.url });
      }
      state.recordRequest(res.status >= 400);
    } catch (err) {
      summary.requests++;
      summary.failed++;
      addError({ kind: 'network', url: r.url, message: (err as Error).message });
      state.recordRequest(true);
    }
  };

  const fetchHost = async (reqs: ScenarioRequest[], via: ViaOptions): Promise<void> => {
    const ordered = [...reqs].sort((a, b) => a.startOffsetMs - b.startOffsetMs);
    let idx = 0;
    const workers: Promise<void>[] = [];
    const concurrency = Math.max(1, Math.min(4, ordered.length));
    for (let w = 0; w < concurrency; w++) {
      workers.push(
        (async () => {
          while (idx < ordered.length && !state.aborted) {
            const r = ordered[idx++]!;
            await fetchSubresource(r, via);
          }
        })(),
      );
    }
    await Promise.all(workers);
  };

  const runIteration = async (entry: EgressEntry): Promise<void> => {
    const via = protocolViaFor(entry);
    let html: FetchResult;
    try {
      html = await fetchHtml(scenario.targetUrl, target.host, via, runHeaders, allowPrivateTargets);
    } catch (err) {
      summary.iterations++;
      summary.requests++;
      summary.failed++;
      addError({ kind: 'network', url: scenario.targetUrl, message: (err as Error).message });
      state.recordRequest(true);
      return;
    }
    summary.iterations++;
    summary.requests++;
    summary.bytes += html.bytes;
    summary.htmlTtfbSamples.push(html.ttfbMs);
    bumpStatus(html.status);
    bumpEndpoint(html.finalUrl, html.status);
    if (html.status >= 400) {
      summary.failed++;
      addError({ kind: 'http', status: html.status, url: html.finalUrl });
    }
    state.recordRequest(html.status >= 400);
    state.recordHtmlTtfb(html.ttfbMs);

    // Group subresources by host and fetch with per-host concurrency ~4.
    const byHost = new Map<string, ScenarioRequest[]>();
    for (const r of subresources) {
      let host: string;
      try {
        host = new URL(r.url).hostname;
      } catch {
        continue;
      }
      const list = byHost.get(host) ?? [];
      list.push(r);
      byHost.set(host, list);
    }
    await Promise.all([...byHost.values()].map((reqs) => fetchHost(reqs, via)));
  };

  async function protocolWorker(vuIndex: number): Promise<void> {
    const startDelay = job.profile.rampSeconds * (vuIndex / Math.max(1, protocolVUs)) * 1000;
    await state.sleepUntil(state.t0 + startDelay);
    const holdEnd = state.t0 + (job.profile.rampSeconds + job.profile.holdSeconds) * 1000;
    while (!state.aborted && Date.now() < holdEnd && Date.now() < state.deadlineAt) {
      await runIteration(pickEgress());
      if (state.aborted) break;
      const thinkMin = job.profile.thinkMinSeconds * 1000;
      const thinkMax = job.profile.thinkMaxSeconds * 1000;
      const thinkMs = thinkMin + Math.random() * Math.max(0, thinkMax - thinkMin);
      await state.sleep(Math.min(thinkMs, Math.max(0, holdEnd - Date.now())));
    }
  }

  const workers: Promise<void>[] = [];
  for (let j = 0; j < protocolVUs; j++) workers.push(protocolWorker(j));
  await Promise.all(workers);
  return summary;
}
