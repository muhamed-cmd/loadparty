/**
 * LoadParty probe engine entry point.
 *
 * `runJob` executes one JobSpec end-to-end and returns a JSON-serializable
 * RawRunData. Preflight or unrecoverable runtime crashes (0 sessions) throw
 * a clear error; partial runtime errors are captured in the returned data.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { normalizeUrl } from '../core/format.js';
import type { JobSpec, RawRunData, Scenario } from '../core/types.js';
import { CHROMIUM_ARGS, runBrowserLoop, type BrowserLoopResult } from './browser.js';
import {
  collectEgressInfo,
  planEgress,
  startBindProxies,
  verifyEgress,
  type EgressPlan,
  type TargetInfo,
} from './egress.js';
import { recordScenario, runProtocolLoop } from './protocol.js';
import { RunState } from './state.js';
import { isBlockedHostname, isPrivateAddress, normalizeIp, sleep } from './support.js';

export interface RunHooks {
  onProgress?: (p: {
    t: number;
    active: number;
    rps: number;
    p95TtfbMs: number | null;
    errorRate: number;
    sessions: number;
    requests: number;
    screenshots?: { desktop?: string; mobile?: string };
  }) => void | Promise<void>;
  shouldAbort?: () => boolean | Promise<boolean>;
  log?: (msg: string) => void;
}

async function preflight(job: JobSpec): Promise<TargetInfo> {
  const url = normalizeUrl(job.targetUrl);
  const parsed = new URL(url);
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const allow = job.allowPrivateTargets === true;

  if (!allow && isBlockedHostname(hostname)) {
    throw new Error(`Target ${hostname} is a local/private hostname and allowPrivateTargets is disabled.`);
  }

  const literal = normalizeIp(hostname);
  let addresses: string[];
  if (net.isIP(literal)) {
    addresses = [literal];
  } else {
    const found = await dns.lookup(hostname, { all: true, verbatim: true });
    addresses = found.map((a) => a.address);
    if (!addresses.length) throw new Error(`Could not resolve ${hostname}. Check the URL and try again.`);
  }

  if (!allow && addresses.some((a) => isPrivateAddress(a))) {
    throw new Error(`Target ${hostname} resolves to a private/loopback address and allowPrivateTargets is disabled.`);
  }

  return { url, host: hostname, addresses, hasIpv6: addresses.some((a) => net.isIPv6(a)) };
}

export async function runJob(job: JobSpec, hooks: RunHooks = {}): Promise<RawRunData> {
  const startedAt = Date.now();
  const warnings: string[] = [];
  const errors: string[] = [];
  const log = hooks.log ?? (() => undefined);

  const target = await preflight(job);

  const t0 = job.startAt && job.startAt > startedAt ? job.startAt : startedAt;
  const state = new RunState(t0, job.deadlineAt);
  const policy = job.abortPolicy ?? job.profile.abort;

  // ---- Egress: plan, start local proxies, verify each source via echo ----
  let plan: EgressPlan;
  try {
    plan = await planEgress(job, target);
    warnings.push(...plan.warnings);
    warnings.push(...(await startBindProxies(plan, !!job.allowPrivateTargets)));
    warnings.push(...(await verifyEgress(plan, job.echoUrl)));
  } catch (err) {
    errors.push(`Egress setup failed: ${(err as Error).message}`);
    plan = { mode: 'probe', entries: [], warnings: [] };
  }

  // ---- Scenario recording (unmeasured, before startAt) for hybrid/http ----
  const needProtocol = job.protocolVisitors > 0 || job.profile.mode === 'hybrid' || job.profile.mode === 'http';
  let scenario: Scenario | null = null;
  let recordBrowser: Browser | null = null;
  if (needProtocol) {
    try {
      recordBrowser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
      scenario = await recordScenario(recordBrowser, job, target, log);
      if (!scenario) warnings.push('Scenario recording failed; protocol replay is skipped.');
    } catch (err) {
      warnings.push(`Scenario recording failed: ${(err as Error).message}`);
      scenario = null;
    } finally {
      await recordBrowser?.close().catch(() => undefined);
      recordBrowser = null;
    }
  }

  // ---- Wait for the synchronized start ----
  await state.sleepUntil(t0);

  let browserResult: BrowserLoopResult = { sessions: [], screenshots: {} };
  let protocolSummary = null;

  // ---- 1Hz ticker: buckets, progress, auto-abort, user abort, deadline ----
  let tickerStopped = false;
  let progressInFlight: Promise<void> | null = null;
  const tick = async (force = false): Promise<void> => {
    if (tickerStopped && !force) return;
    const now = Date.now();
    if (!state.aborted && hooks.shouldAbort) {
      try {
        if (await hooks.shouldAbort()) state.abort('user');
      } catch {
        /* ignore */
      }
    }
    if (!state.aborted) {
      const reason = state.evaluateAbort(now, policy);
      if (reason) state.abort(reason);
    }
    if (!state.aborted && now > state.deadlineAt) state.abort('deadline exceeded');
    const progress = state.progress(now, policy);
    state.buckets.push(state.sample(now));
    if (hooks.onProgress) {
      if (force) {
        if (progressInFlight) await progressInFlight.catch(() => undefined);
        try {
          await hooks.onProgress(progress);
        } catch {
          /* progress is best-effort */
        }
      } else if (!progressInFlight) {
        progressInFlight = Promise.resolve(hooks.onProgress(progress))
          .then(() => undefined)
          .catch(() => undefined)
          .finally(() => {
            progressInFlight = null;
          });
      }
    }
  };
  const ticker = (async () => {
    while (!tickerStopped) {
      await tick(false);
      await sleep(1000);
    }
  })();

  try {
    const browserPromise =
      job.visitors > 0
        ? runBrowserLoop({ job, target, plan, state, log })
        : Promise.resolve<BrowserLoopResult>({ sessions: [], screenshots: {} });
    const protocolPromise =
      needProtocol && scenario ? runProtocolLoop({ job, target, scenario, plan, state, log }) : Promise.resolve(null);

    [browserResult, protocolSummary] = await Promise.all([browserPromise, protocolPromise]);
  } catch (err) {
    errors.push(`Run failed: ${(err as Error).message}`);
  } finally {
    tickerStopped = true;
    await ticker.catch(() => undefined);
    // Flush the final second even though tickerStopped is now true.
    await tick(true).catch(() => undefined);
  }

  // ---- Cleanup proxies ----
  for (const entry of plan.entries) {
    await entry.proxyHandle?.close().catch(() => undefined);
  }

  // Propagate fatal engine crashes (e.g. missing Chromium binary) when zero work ran.
  if (
    errors.length > 0 &&
    browserResult.sessions.length === 0 &&
    (!protocolSummary || protocolSummary.iterations === 0) &&
    !state.aborted
  ) {
    throw new Error(errors[0]!);
  }

  const finishedAt = Date.now();
  const okSessions = browserResult.sessions.filter((s) => s.ok).length;
  if (job.visitors > 0 && browserResult.sessions.length > 0 && okSessions === 0) {
    warnings.push('No browser session loaded the target successfully; the target may be unreachable or blocking this traffic.');
  }
  if (job.visitors > 0 && browserResult.sessions.length === 0 && !state.aborted) {
    warnings.push('No browser sessions completed before the run window ended.');
  }

  const finalUrl = browserResult.sessions.find((s) => s.finalUrl)?.finalUrl;

  const raw: RawRunData = {
    jobId: job.jobId,
    probeId: process.env.PROBE_ID ?? 'probe-local',
    probeName: process.env.PROBE_NAME,
    region: job.region,
    startedAt,
    finishedAt,
    aborted: state.aborted,
    abortReason: state.abortReason || undefined,
    ipModeRequested: job.ipMode,
    ipModeUsed: plan.mode,
    visitorsAssigned: job.visitors + job.protocolVisitors,
    protocolVisitorsAssigned: job.protocolVisitors,
    browserSessions: browserResult.sessions,
    protocol: protocolSummary,
    timeSeries: state.buckets,
    egress: collectEgressInfo(plan),
    screenshots: browserResult.screenshots.desktop || browserResult.screenshots.mobile ? browserResult.screenshots : undefined,
    target: { url: target.url, finalUrl, host: target.host, addresses: target.addresses, hasIpv6: target.hasIpv6 },
    warnings,
    errors,
  };
  return raw;
}
