/**
 * LoadParty probe engine entry point.
 *
 * `runJob` executes one JobSpec end-to-end and returns a JSON-serializable
 * RawRunData. Preflight or unrecoverable runtime crashes (0 sessions) throw
 * a clear error; partial runtime errors are captured in the returned data.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { requireIsolation, isLoopbackHost } from './policy.js';
import type { Browser } from 'playwright';
import { normalizeUrl } from '../core/format.js';
import type { JobSpec, RawRunData, Scenario } from '../core/types.js';
import { launchIsolatedBrowser, runBrowserLoop, type BrowserLoopResult } from './browser.js';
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

  if (allow && addresses.some(a=>!isLoopbackHost(a))) throw new Error('Local fixtures must resolve to loopback.');
  return { url, host: hostname, addresses, hasIpv6: addresses.some((a) => net.isIPv6(a)) };
}

export async function runJob(job: JobSpec, hooks: RunHooks = {}): Promise<RawRunData> {
  const setupStartedAt = Date.now();
  if (!Number.isSafeInteger(job.deadlineAt) || job.deadlineAt <= setupStartedAt ||
      job.deadlineAt - setupStartedAt > 7_200_000) throw new Error('Invalid or expired job deadline.');
  requireIsolation(job);
  const state = new RunState(setupStartedAt,job.deadlineAt);
  const policy = job.abortPolicy ?? job.profile.abort;
  const warnings: string[] = [];
  const errors: string[] = [];
  const log = hooks.log ?? (()=>undefined);
  const windowMs = (job.profile.rampSeconds + job.profile.holdSeconds) * 1000;
  const setupDeadline = Math.min(job.deadlineAt-windowMs,setupStartedAt+60_000);
  if (!Number.isFinite(windowMs) || windowMs <= 0 || setupDeadline <= setupStartedAt)
    throw new Error('Insufficient time remaining for the accepted workload.');
  let plan: EgressPlan = {mode:'probe',entries:[],warnings:[]};
  let target: TargetInfo = {host:new URL(job.targetUrl).hostname,url:job.targetUrl,addresses:[],hasIpv6:false};
  let browser: Browser | undefined;
  let scenario: Scenario|null = null;
  let result: BrowserLoopResult = {sessions:[],screenshots:{}};
  let protocol: RawRunData['protocol'] = null;
  let synced = false;
  let checking = false;
  let measuring = false;
  const check = async () => {
    if (checking || state.aborted) return;
    checking = true;
    try {
      if (await hooks.shouldAbort?.()) state.abort('user');
    } catch { state.abort('Control permission unavailable'); }
    finally { checking=false; }
  };
  const cancel = setInterval(()=>void check(),250);
  const deadline = setTimeout(()=>state.abort('Job deadline exceeded'),job.deadlineAt-setupStartedAt);
  const setup = setTimeout(()=>state.abort('Setup deadline exceeded'),setupDeadline-setupStartedAt);
  let progress: Promise<void>|undefined;
  const tick = () => {
    if (!measuring) return;
    const now = Date.now();
    const reason = state.evaluateAbort(now,policy);
    if (reason) state.abort(reason);
    const point = state.progress(now,policy);
    state.buckets.push(state.sample(now));
    if (hooks.onProgress && !progress) {
      progress = Promise.resolve().then(()=>hooks.onProgress!(point))
        .catch(()=>state.abort('Progress acknowledgement lost')).finally(()=>{progress=undefined;});
    }
  };
  let ticker: ReturnType<typeof setInterval>|undefined;
  try {
    await check();
    state.signal.throwIfAborted();
    target = await preflight(job);
    state.signal.throwIfAborted();
    plan = await planEgress(job,target,process.env,state.signal);
    warnings.push(...plan.warnings);
    if (job.ipMode!=='auto' && job.ipMode!==plan.mode) throw new Error('Requested egress mode unavailable. Select another mode explicitly.');
    const failedBindings = await startBindProxies(plan,target.url,!!job.allowPrivateTargets,state.signal);
    if (failedBindings.length) throw new Error('Requested egress binding unavailable.');
    warnings.push(...await verifyEgress(plan,job.echoUrl,state.signal));
    state.signal.throwIfAborted();
    browser = await launchIsolatedBrowser(setupDeadline);
    state.onForceAbort = ()=>{void browser?.close().catch(()=>undefined);};
    state.signal.throwIfAborted();
    if (job.protocolVisitors) {
      scenario = await recordScenario(browser,job,target,log,state);
      if (!scenario && !state.aborted) throw new Error('Replay capture failed. No measured workload started.');
    }
    state.signal.throwIfAborted();
    clearTimeout(setup);
    const ready = Date.now();
    const epoch = Math.max(ready,job.startAt ?? 0);
    if (epoch + windowMs > job.deadlineAt || ready > setupDeadline) throw new Error('Full measurement window unavailable after setup.');
    await state.sleepUntil(epoch);
    state.signal.throwIfAborted();
    const start = Date.now();
    synced = !!job.startAt && Math.abs(start-job.startAt) <= 250;
    state.startMeasurement(start);
    measuring=true;
    ticker=setInterval(tick,1000);
    tick();
    const browserWork = job.visitors ? runBrowserLoop({job,target,plan,state,log,browser}) : Promise.resolve(result);
    const replayWork = scenario ? runProtocolLoop({job,target,scenario,plan,state,log}) : Promise.resolve(null);
    const tasks = [browserWork,replayWork] as const;
    try { [result,protocol] = await Promise.all(tasks); }
    catch {
      state.abort('A workload component failed');
      await Promise.allSettled(tasks);
      errors.push('Incomplete worker results.');
    }
    tick();
  } catch (error) {
    if (!state.aborted) throw error;
  } finally {
    clearTimeout(setup);
    clearTimeout(deadline);
    clearInterval(cancel);
    if (ticker) clearInterval(ticker);
    await browser?.close().catch(()=>undefined);
    await Promise.allSettled(plan.entries.map(e=>e.proxyHandle?.close()));
    if (progress) await Promise.race([progress,sleep(1000)]);
  }

  if (job.visitors && !result.sessions.length) warnings.push('No browser attempts completed.');
  return {
    schemaVersion:2, setupStartedAt,synced,omittedRequests:state.omitted,jobId:job.jobId,probeId:process.env.PROBE_ID ?? 'probe-local',
    probeName:process.env.PROBE_NAME,region:job.region,startedAt:state.t0,finishedAt:Date.now(),
    aborted:state.aborted,abortReason:state.abortReason || undefined,
    ipModeRequested:job.ipMode,ipModeUsed:plan.mode,visitorsAssigned:job.visitors+job.protocolVisitors,
    browserVisitorsAssigned:job.visitors,protocolVisitorsAssigned:job.protocolVisitors,
    browserSessions:result.sessions,protocol,timeSeries:state.buckets,egress:collectEgressInfo(plan),
    screenshots:result.screenshots,target:{...target,finalUrl:result.sessions.find(s=>s.finalUrl)?.finalUrl},
    warnings,errors,
  };
}
