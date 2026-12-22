/**
 * Real-browser visitor loop. One shared Chromium; one isolated context per
 * session; per-session Web Vitals + resource timing via addInitScript plus
 * Playwright request/response events.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, BrowserContextOptions, Frame, Page, Request, Response } from 'playwright';
import { newId } from '../core/format.js';
import { isSameSiteHost } from '../core/net-safety.js';
import type { BrowserSession, Cohort, DeviceClass, JobSpec, ResourceItem, SessionError } from '../core/types.js';
import type { EgressEntry, EgressPlan, TargetInfo } from './egress.js';
import { pickPersona, userAgentOverride, type BrowserPersona } from './persona.js';
import { RunState } from './state.js';
import { endpointPath, hostOf, isBlockedHostname, isPrivateAddress, normalizeIp } from './support.js';

export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export const CHROMIUM_ARGS = [
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-blink-features=AutomationControlled',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

export function isMobileVisitor(globalIndex: number, mobileShare: number): boolean {
  return Math.floor((globalIndex + 1) * mobileShare) > Math.floor(globalIndex * mobileShare);
}

const TRANSIENT_NAV_ERROR =
  /timeout|ERR_TIMED_OUT|ERR_CONNECTION_(RESET|CLOSED|REFUSED|TIMED_OUT|ABORTED|FAILED)|ERR_NETWORK_CHANGED|ERR_EMPTY_RESPONSE|ERR_HTTP2_|ERR_QUIC_|ERR_SSL_PROTOCOL_ERROR|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED|ECONNRESET|socket hang up/i;

/**
 * True when a session never received a main-document response because of a transient
 * network/timeout problem. HTTP error responses (4xx/5xx) and safety-guard blocks are real
 * results and are never retried.
 */
export function isTransientFailure(session: Pick<BrowserSession, 'ok' | 'status' | 'errors' | 'error'>): boolean {
  if (session.ok || session.status != null) return false;
  const messages = [session.error ?? '', ...session.errors.map((e) => `${e.kind}:${e.message ?? ''}`)];
  if (messages.some((m) => /ERR_ACCESS_DENIED|ERR_BLOCKED_BY/i.test(m))) return false;
  return messages.some((m) => TRANSIENT_NAV_ERROR.test(m)) || session.errors.some((e) => e.kind === 'timeout');
}

const NAV_TIMEOUT_MS = 30_000;
const SETTLE_MAX_MS = 12_000;
const SETTLE_QUIET_MS = 1_500;

const INIT_SCRIPT = `(() => {
  const win = window;
  if (win.__loadpartyInit) return;
  win.__loadpartyInit = true;
  try {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined, configurable: true });
  } catch (e) {}
  const state = { fcp: null, lcp: null, lcpElement: null, cls: 0, longTasks: 0, tbt: 0, ttfbMs: null, domContentLoadedMs: null, loadMs: null };
  function readNavigationTiming() {
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        if (nav.responseStart > 0) {
          state.ttfbMs = Math.max(1, Math.round(nav.responseStart - nav.startTime));
        }
        if (nav.domContentLoadedEventEnd > 0) {
          state.domContentLoadedMs = Math.max(0, Math.round(nav.domContentLoadedEventEnd - nav.startTime));
        }
        if (nav.loadEventEnd > 0) {
          state.loadMs = Math.max(0, Math.round(nav.loadEventEnd - nav.startTime));
        }
      }
    } catch (e) {}
  }
  readNavigationTiming();
  function lcpInfo(entry) {
    const info = { tag: null, url: null, text: null, sizeBytes: null };
    try {
      if (entry.url) info.url = entry.url;
      const el = entry.element;
      if (el) {
        info.tag = el.tagName ? el.tagName.toLowerCase() : null;
        if (!info.url && el.src) info.url = el.src;
        if (el.textContent && el.tagName && /^(P|H1|H2|H3|H4|H5|H6|DIV|SPAN|BUTTON|A|LI|BLOCKQUOTE|TD|TH|FIGCAPTION)$/i.test(el.tagName)) {
          info.text = String(el.textContent).trim().replace(/\\s+/g, ' ').slice(0, 80);
        }
      }
      if (entry.size) info.sizeBytes = Math.round(entry.size);
    } catch (e) {}
    return info;
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'paint' && e.name === 'first-contentful-paint' && state.fcp == null) state.fcp = Math.round(e.startTime);
      }
    }).observe({ type: 'paint', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'largest-contentful-paint') { state.lcp = Math.round(e.startTime); state.lcpElement = lcpInfo(e); }
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
  try {
    let clsValue = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'layout-shift' && !e.hadRecentInput) clsValue += e.value;
      }
      state.cls = clsValue;
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) {}
  try {
    let tbtRaw = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'longtask') {
          state.longTasks++;
          const blocking = e.duration - 50;
          if (blocking > 0) tbtRaw += blocking;
        }
      }
      state.tbt = Math.round(tbtRaw);
    }).observe({ type: 'longtask', buffered: true });
  } catch (e) {}
  win.__loadparty = state;
  win.__loadpartyCollect = function () {
    readNavigationTiming();
    const resources = [];
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) resources.push({ name: nav.name, initiatorType: 'navigation', transferSize: nav.transferSize || 0, encodedBodySize: nav.encodedBodySize || 0, duration: Math.round(nav.duration), responseStatus: nav.responseStatus || 0, startTime: 0 });
      for (const e of performance.getEntriesByType('resource')) {
        resources.push({ name: e.name, initiatorType: e.initiatorType || 'other', transferSize: e.transferSize || 0, encodedBodySize: e.encodedBodySize || 0, duration: Math.round(e.duration), responseStatus: e.responseStatus || 0, startTime: Math.round(e.startTime) });
      }
    } catch (e) {}
    return { state: win.__loadparty, resources };
  };
})();`;

type NormalizedType = 'document' | 'script' | 'style' | 'image' | 'font' | 'xhr' | 'fetch' | 'other';

function normalizeType(initiator: string): NormalizedType {
  const t = (initiator || '').toLowerCase();
  if (t === 'navigation' || t === 'document') return 'document';
  if (t === 'img' || t === 'image' || t === 'input') return 'image';
  if (t === 'script') return 'script';
  if (t === 'css' || t === 'link' || t === 'style') return 'style';
  if (t === 'font') return 'font';
  if (t === 'xmlhttprequest' || t === 'xhr') return 'xhr';
  if (t === 'fetch' || t === 'beacon' || t === 'ping') return 'fetch';
  return 'other';
}

interface InPageResource {
  name: string;
  initiatorType: string;
  transferSize: number;
  encodedBodySize: number;
  duration: number;
  responseStatus: number;
  startTime: number;
}

interface InPageState {
  fcp: number | null;
  lcp: number | null;
  lcpElement: { tag: string | null; url: string | null; text: string | null; sizeBytes: number | null } | null;
  cls: number;
  longTasks: number;
  tbt: number;
  ttfbMs: number | null;
  domContentLoadedMs: number | null;
  loadMs: number | null;
}

class SessionCollector {
  total = 0;
  failedHttp = 0;
  failedNetwork = 0;
  mainStatus: number | null = null;
  mainHeaders: Record<string, string> = {};
  errors: SessionError[] = [];
  endpoints = new Map<string, { requests: number; failed: number; statuses: Map<string, number> }>();
  statusByUrl = new Map<string, number>();

  constructor(
    readonly targetHost: string,
    readonly mainFrame: Frame,
  ) {}

  onRequest(_req: Request): void {
    this.total++;
  }

  onResponse(res: Response): void {
    const req = res.request();
    const status = res.status();
    const url = res.url();
    this.statusByUrl.set(url, status);
    let isMainNav = false;
    try {
      isMainNav = req.isNavigationRequest() && req.frame() === this.mainFrame;
    } catch {
      isMainNav = false;
    }
    if (isMainNav) {
      this.mainStatus = status;
      this.mainHeaders = Object.fromEntries(Object.entries(res.headers()).map(([k, v]) => [k.toLowerCase(), v]));
    }
    const path = endpointPath(url);
    const ep = this.endpoints.get(path) ?? { requests: 0, failed: 0, statuses: new Map() };
    ep.requests++;
    if (status >= 400) ep.failed++;
    ep.statuses.set(String(status), (ep.statuses.get(String(status)) ?? 0) + 1);
    this.endpoints.set(path, ep);
    const host = hostOf(url);
    if (host && host !== this.targetHost) this.thirdHostCount(host);
    if (status >= 400) {
      this.failedHttp++;
      this.pushError({ kind: 'http', status, url });
    }
  }

  onRequestFailed(req: Request): void {
    this.failedNetwork++;
    this.pushError({ kind: 'network', url: req.url(), message: req.failure()?.errorText ?? 'request failed' });
  }

  onPageError(err: Error): void {
    this.pushError({ kind: 'js', message: err.message });
  }

  onConsole(text: string): void {
    this.pushError({ kind: 'console', message: text.slice(0, 200) });
  }

  private thirdHosts = new Map<string, number>();
  private thirdHostCount(host: string): void {
    this.thirdHosts.set(host, (this.thirdHosts.get(host) ?? 0) + 1);
  }
  get thirdHostMap(): Map<string, number> {
    return this.thirdHosts;
  }

  pushError(err: SessionError): void {
    if (this.errors.length < 50) this.errors.push(err);
  }
}

export async function isPublicHostCached(
  hostname: string,
  cache: Map<string, Promise<boolean>>,
): Promise<boolean> {
  const clean = normalizeIp(hostname).toLowerCase().replace(/\.$/, '');
  if (!clean || isBlockedHostname(clean)) return false;
  if (net.isIP(clean)) return !isPrivateAddress(clean);
  let pending = cache.get(clean);
  if (!pending) {
    pending = dns
      .lookup(clean, { all: true, verbatim: true })
      .then((addrs) => addrs.length > 0 && !addrs.some((a) => isPrivateAddress(a.address)))
      .catch(() => false);
    cache.set(clean, pending);
  }
  return pending;
}

export async function installBrowserSafetyGuard(
  context: BrowserContext,
  mainFrame: Frame,
  targetHost: string,
  hostCache: Map<string, Promise<boolean>>,
  allowCrossSiteRedirects = false,
): Promise<void> {
  await context.route('**/*', async (route) => {
    const req = route.request();
    const rawUrl = req.url();
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('about:')) {
      await route.continue().catch(() => undefined);
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      await route.abort('accessdenied').catch(() => undefined);
      return;
    }
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
      await route.abort('accessdenied').catch(() => undefined);
      return;
    }
    let isMainNav = false;
    try {
      isMainNav = req.isNavigationRequest() && req.frame() === mainFrame;
    } catch {
      isMainNav = false;
    }
    if (!allowCrossSiteRedirects && isMainNav && !isSameSiteHost(targetHost, parsed.hostname)) {
      await route.abort('accessdenied').catch(() => undefined);
      return;
    }
    const safe = await isPublicHostCached(parsed.hostname, hostCache);
    if (!safe) {
      await route.abort('accessdenied').catch(() => undefined);
      return;
    }
    await route.continue().catch(() => undefined);
  });
}

function finalizeSession(
  rec: BrowserSession,
  collected: { state: InPageState; resources: InPageResource[] } | undefined,
  collector: SessionCollector,
  fatal: boolean,
): void {
  const resources = collected?.resources ?? [];
  const st = collected?.state;

  rec.status = collector.mainStatus;
  rec.ok = collector.mainStatus != null && collector.mainStatus < 400 && !fatal;

  if (st) {
    rec.metrics = {
      ttfbMs: st.ttfbMs ?? undefined,
      fcpMs: st.fcp ?? undefined,
      lcpMs: st.lcp ?? undefined,
      cls: st.cls != null ? Math.round(st.cls * 10000) / 10000 : undefined,
      tbtMs: st.tbt != null ? Math.round(st.tbt) : undefined,
      longTasks: st.longTasks || undefined,
      domContentLoadedMs: st.domContentLoadedMs ?? undefined,
      loadMs: st.loadMs ?? undefined,
    };
    if (st.lcpElement && (st.lcpElement.tag || st.lcpElement.url)) {
      rec.lcpElement = {
        tag: st.lcpElement.tag ?? 'unknown',
        url: st.lcpElement.url ?? undefined,
        text: st.lcpElement.text ?? undefined,
        sizeBytes: st.lcpElement.sizeBytes ?? undefined,
      };
    }
  }

  const byType = new Map<string, { count: number; bytes: number }>();
  let bytes = 0;
  const third = new Map<string, { count: number; bytes: number; timeMs: number }>();
  const slow: ResourceItem[] = [];

  for (const r of resources) {
    const type = normalizeType(r.initiatorType);
    const size = r.encodedBodySize || r.transferSize || 0;
    const t = byType.get(type) ?? { count: 0, bytes: 0 };
    t.count++;
    t.bytes += size;
    byType.set(type, t);
    bytes += size;
    const host = hostOf(r.name);
    if (host && host !== collector.targetHost && r.initiatorType !== 'navigation') {
      const entry = third.get(host) ?? { count: 0, bytes: 0, timeMs: 0 };
      entry.count++;
      entry.bytes += size;
      entry.timeMs += r.duration || 0;
      third.set(host, entry);
    }
    const status = r.responseStatus || collector.statusByUrl.get(r.name) || 0;
    slow.push({ url: r.name, type, status, ms: r.duration || 0, bytes: size });
  }
  slow.sort((a, b) => b.ms - a.ms);

  const endpoints: Record<string, { requests: number; failed: number; statuses: Record<string, number> }> = {};
  for (const [path, d] of collector.endpoints) {
    endpoints[path] = { requests: d.requests, failed: d.failed, statuses: Object.fromEntries(d.statuses) };
  }

  const thirdParties = [...third.entries()]
    .map(([domain, d]) => ({ domain, count: d.count, bytes: d.bytes, timeMs: d.timeMs }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 10);

  rec.requests = {
    total: collector.total,
    failed: collector.failedHttp + collector.failedNetwork,
    bytes,
    byType: Object.fromEntries([...byType.entries()].map(([k, v]) => [k, v])),
    endpoints,
    thirdParties,
    slowest: slow.slice(0, 5),
  };
  rec.errors = collector.errors;

  const cacheHeaders: Record<string, string> = {};
  for (const k of ['cf-cache-status', 'x-vercel-cache', 'x-nextjs-cache', 'x-cache', 'age', 'cache-control', 'server-timing']) {
    const v = collector.mainHeaders[k];
    if (v != null) cacheHeaders[k] = v;
  }
  const html =
    collector.mainHeaders['cf-cache-status'] ??
    collector.mainHeaders['x-vercel-cache'] ??
    collector.mainHeaders['x-nextjs-cache'] ??
    collector.mainHeaders['x-cache'] ??
    (collector.mainHeaders['age'] != null ? `age=${collector.mainHeaders['age']}` : null) ??
    null;
  rec.cache = { html, headers: cacheHeaders };
}

export interface BrowserLoopResult {
  sessions: BrowserSession[];
  screenshots: { desktop?: string; mobile?: string };
}

export interface BrowserLoopOptions {
  job: JobSpec;
  target: TargetInfo;
  plan: EgressPlan;
  state: RunState;
  log: (msg: string) => void;
}

export async function runBrowserLoop(opts: BrowserLoopOptions): Promise<BrowserLoopResult> {
  const { job, target, plan, state, log } = opts;
  const screenshots: { desktop?: string; mobile?: string } = {};
  const screenshotFlags = { desktop: false, mobile: false };
  const sessions: BrowserSession[] = [];
  const hostSafetyCache = new Map<string, Promise<boolean>>();
  let sessionSeq = 0;
  let egressCursor = 0;

  const browser: Browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  const browserVersion = (() => {
    try {
      return browser.version();
    } catch {
      return undefined;
    }
  })();
  state.onForceAbort = () => {
    void browser.close().catch(() => undefined);
  };

  const t0 = state.t0;
  const visitors = Math.max(0, job.visitors);
  const holdEnd = t0 + (job.profile.rampSeconds + job.profile.holdSeconds) * 1000;
  const sessionBudgetMs = Math.max(5_000, job.profile.sessionTimeoutMs || 45_000);
  const navTimeoutMs = Math.max(2_000, Math.min(NAV_TIMEOUT_MS, sessionBudgetMs));

  const pickEgress = (): EgressEntry => {
    const entry = plan.entries[egressCursor % Math.max(1, plan.entries.length)] ?? fallbackEntry();
    egressCursor++;
    return entry;
  };
  const fallbackEntry = (): EgressEntry => ({
    info: { source: 'probe-direct', family: 'v4', verified: false, region: job.region, role: 'probe' },
    kind: 'direct',
  });

  async function runSession(
    _vuIndex: number,
    globalIndex: number,
    device: DeviceClass,
    sessionIndex: number,
    entry: EgressEntry,
  ): Promise<BrowserSession> {
    const startedAt = Date.now();
    const sessionDeadline = startedAt + sessionBudgetMs;
    const startedSecond = Math.max(0, Math.round((startedAt - t0) / 1000));
    const cohort: Cohort = sessionSeq < job.coldSessions ? 'cold' : 'warm';
    sessionSeq++;
    const rec: BrowserSession = {
      id: newId('sess'),
      visitorIndex: globalIndex,
      sessionIndex,
      device,
      cohort,
      region: job.region,
      startedAt,
      startedSecond,
      durationMs: 0,
      ok: false,
      status: null,
      metrics: {},
      requests: { total: 0, failed: 0, bytes: 0, byType: {}, endpoints: {}, thirdParties: [], slowest: [] },
      errors: [],
      cache: {},
    };

    let context: BrowserContext | null = null;
    let page: Page | null = null;
    state.beginSession();
    try {
      const persona: BrowserPersona = pickPersona({
        region: job.region,
        device,
        seed: `${job.runId}:${globalIndex}:${sessionIndex}`,
        browserVersion,
      });
      rec.persona = {
        locale: persona.locale,
        timezoneId: persona.timezoneId,
        platform: persona.platformLabel,
        viewport: `${persona.viewport.width}x${persona.viewport.height}@${persona.deviceScaleFactor}`,
      };
      const contextOptions: BrowserContextOptions = {
        acceptDownloads: false,
        viewport: persona.viewport,
        screen: persona.screen,
        deviceScaleFactor: persona.deviceScaleFactor,
        isMobile: persona.isMobile,
        hasTouch: persona.hasTouch,
        locale: persona.locale,
        timezoneId: persona.timezoneId,
        userAgent: persona.userAgent,
      };
      if (entry.kind === 'bind' && entry.proxyServer) contextOptions.proxy = { server: entry.proxyServer };
      else if (entry.kind === 'proxy' && entry.proxyUrl) {
        contextOptions.proxy = { server: entry.proxyUrl, username: entry.proxyUsername, password: entry.proxyPassword };
      }

      context = await browser.newContext(contextOptions);
      state.activeContexts.add(context);
      page = await context.newPage();
      const mainFrame = page.mainFrame();

      // One CDP session per page: consistent UA Client Hints + navigator.platform, and mobile throttling.
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setUserAgentOverride', userAgentOverride(persona));
        if (device === 'mobile') {
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
          await cdp.send('Network.emulateNetworkConditions', {
            offline: false,
            latency: 150,
            downloadThroughput: Math.round((1.6 * 1024 * 1024) / 8),
            uploadThroughput: Math.round((750 * 1024) / 8),
          });
        }
      } catch (err) {
        log(`CDP persona/throttling setup failed for session ${rec.id}: ${(err as Error).message}`);
      }

      if (!job.allowPrivateTargets) {
        await installBrowserSafetyGuard(context, mainFrame, target.host, hostSafetyCache, !!job.allowCrossSiteRedirects);
      }

      const isFirstPartyUrl = (rawUrl: string): boolean => {
        try {
          return isSameSiteHost(target.host, new URL(rawUrl).hostname);
        } catch {
          return false;
        }
      };
      const collector = new SessionCollector(target.host, mainFrame);
      page.on('request', (r) => collector.onRequest(r));
      page.on('response', (r) => {
        collector.onResponse(r);
        // Only count first-party 5xx/429 toward auto-abort so 404 favicons or third-party pixels never abort a run.
        const firstParty = isFirstPartyUrl(r.url());
        const isOriginFault = firstParty && (r.status() >= 500 || r.status() === 429);
        state.recordRequest(isOriginFault);
      });
      page.on('requestfailed', (r) => {
        collector.onRequestFailed(r);
        const errText = r.failure()?.errorText ?? '';
        // Ignore normal browser cancellations (e.g. context close / navigation) and third-party failures.
        const isOriginFault = isFirstPartyUrl(r.url()) && !/ERR_ABORTED/i.test(errText);
        state.recordRequest(isOriginFault);
      });
      page.on('pageerror', (e) => collector.onPageError(e));
      page.on('console', (m) => {
        if (m.type() === 'error') collector.onConsole(m.text());
      });

      await context.addInitScript(INIT_SCRIPT);

      rec.egressIp = entry.info.observedIp ?? entry.localAddress;
      rec.egressSource = entry.info.source;

      let fatal = false;
      try {
        await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });
      } catch (err) {
        fatal = true;
        const msg = (err as Error).message ?? String(err);
        if (/timeout/i.test(msg)) collector.pushError({ kind: 'timeout', url: target.url, message: msg });
        else collector.pushError({ kind: 'network', url: target.url, message: msg });
      }

      if (!fatal && !state.aborted) {
        const settleBudget = Math.max(0, Math.min(SETTLE_MAX_MS, sessionDeadline - Date.now()));
        if (settleBudget > 0) {
          try {
            await settle(page, state, settleBudget);
          } catch {
            /* settle best-effort */
          }
        }
      }

      // Capture above-the-fold viewport screenshot immediately after settle (before scrolling)
      // and publish it to RunState so the live UI shows real visitor views right away.
      if (!fatal && !state.aborted) {
        if (device === 'desktop' && !screenshotFlags.desktop) {
          screenshotFlags.desktop = true;
          try {
            const buf = await page.screenshot({ type: 'jpeg', quality: 60 });
            const dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
            screenshots.desktop = dataUrl;
            state.setScreenshot('desktop', dataUrl);
          } catch {
            screenshotFlags.desktop = false;
          }
        } else if (device === 'mobile' && !screenshotFlags.mobile) {
          screenshotFlags.mobile = true;
          try {
            const buf = await page.screenshot({ type: 'jpeg', quality: 60 });
            const dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
            screenshots.mobile = dataUrl;
            state.setScreenshot('mobile', dataUrl);
          } catch {
            screenshotFlags.mobile = false;
          }
        }
      }

      if (!fatal && !state.aborted) {
        try {
          await scroll(page, state);
          const dwellMs = Math.min(
            Math.min(job.profile.dwellSeconds, 60) * 1000,
            Math.max(0, sessionDeadline - Date.now()),
          );
          if (dwellMs > 0) await state.sleep(dwellMs);
        } catch {
          /* interactions best-effort */
        }
      }

      let collected: { state: InPageState; resources: InPageResource[] } | undefined;
      if (!state.aborted) {
        try {
          collected = await page.evaluate(
            () =>
              (
                window as unknown as {
                  __loadpartyCollect?: () => { state: InPageState; resources: InPageResource[] };
                }
              ).__loadpartyCollect?.(),
          );
        } catch {
          /* page may have navigated/closed */
        }
      }
      rec.finalUrl = page.url();
      finalizeSession(rec, collected, collector, fatal);
      if (rec.metrics.ttfbMs != null) state.recordHtmlTtfb(rec.metrics.ttfbMs);
    } catch (err) {
      rec.error = (err as Error).message ?? String(err);
      const msg = (err as Error).message ?? String(err);
      if (/timeout/i.test(msg)) rec.errors.push({ kind: 'timeout', message: msg });
      else rec.errors.push({ kind: 'network', message: msg });
    } finally {
      rec.durationMs = Date.now() - startedAt;
      state.endSession();
      if (context) {
        state.activeContexts.delete(context);
        await context.close().catch(() => undefined);
      }
    }
    return rec;
  }

  async function visitorWorker(vuIndex: number): Promise<void> {
    const globalIndex = job.visitorStart + vuIndex;
    const device: DeviceClass = isMobileVisitor(globalIndex, job.mobileShare) ? 'mobile' : 'desktop';
    const startDelay = job.profile.rampSeconds * (vuIndex / Math.max(1, visitors)) * 1000;
    const maxSessions = job.profile.maxSessionsPerVisitor && job.profile.maxSessionsPerVisitor > 0
      ? job.profile.maxSessionsPerVisitor
      : Infinity;
    await state.sleepUntil(t0 + startDelay);
    let localIndex = 0;
    while (!state.aborted && Date.now() < holdEnd && Date.now() < state.deadlineAt) {
      const entry = pickEgress();
      let session = await runSession(vuIndex, globalIndex, device, localIndex, entry);
      if (
        job.profile.retryTransient &&
        isTransientFailure(session) &&
        !state.aborted &&
        Date.now() + sessionBudgetMs < state.deadlineAt
      ) {
        log(`session ${session.id} hit a transient error; retrying once`);
        await state.sleep(1_500);
        if (!state.aborted) {
          const retry = await runSession(vuIndex, globalIndex, device, localIndex, entry);
          retry.attempts = 2;
          session = retry;
        }
      }
      sessions.push(session);
      localIndex++;
      state.browserSessions++;
      if (state.aborted || localIndex >= maxSessions) break;
      const thinkMin = job.profile.thinkMinSeconds * 1000;
      const thinkMax = job.profile.thinkMaxSeconds * 1000;
      const thinkMs = thinkMin + Math.random() * Math.max(0, thinkMax - thinkMin);
      await state.sleep(Math.min(thinkMs, Math.max(0, holdEnd - Date.now())));
    }
  }

  try {
    const workers: Promise<void>[] = [];
    for (let i = 0; i < visitors; i++) workers.push(visitorWorker(i));
    await Promise.all(workers);
  } finally {
    state.onForceAbort = undefined;
    await browser.close().catch(() => undefined);
  }

  sessions.sort((a, b) => a.startedAt - b.startedAt);
  return { sessions, screenshots };
}

async function settle(page: Page, state: RunState, maxMs: number): Promise<void> {
  const start = Date.now();
  try {
    await page.waitForLoadState('load', { timeout: maxMs });
  } catch {
    /* load may never fire (SPA) */
  }
  const remaining = Math.max(0, maxMs - (Date.now() - start));
  let lastActivity = Date.now();
  const onReq = (): void => {
    lastActivity = Date.now();
  };
  page.on('request', onReq);
  try {
    const budgetEnd = Date.now() + remaining;
    while (!state.aborted && Date.now() < budgetEnd) {
      if (Date.now() - lastActivity >= SETTLE_QUIET_MS) break;
      await state.sleep(100);
    }
  } finally {
    page.off('request', onReq);
  }
}

async function scroll(page: Page, state: RunState): Promise<void> {
  for (let i = 0; i < 2; i++) {
    if (state.aborted) break;
    await page.evaluate(() => window.scrollBy(0, window.innerHeight)).catch(() => undefined);
    await state.sleep(350);
  }
}
