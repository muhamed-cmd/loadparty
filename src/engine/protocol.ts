/** A bounded, same-origin GET sample. It cannot represent interactive sessions. */
import type { Browser } from 'playwright';
import type { JobSpec, ProtocolSummary, Scenario, SessionError } from '../core/types.js';
import { addTiming } from '../core/stats.js';
import { installBrowserSafetyGuard } from './browser.js';
import { protocolViaFor, type EgressEntry, type EgressPlan, type TargetInfo } from './egress.js';
import { approvedGet, publicUrl, runHeaders } from './policy.js';
import { RunState } from './state.js';
import { endpointPath, requestVia } from './support.js';

const MAX_REQUESTS = 100;
export async function recordScenario(
  browser: Browser, job: JobSpec, target: TargetInfo, log: (m:string)=>void, state: RunState,
): Promise<Scenario|null> {
  const headers = runHeaders(job);
  state.signal.throwIfAborted();
  const context = await browser.newContext({
    acceptDownloads:false, serviceWorkers:'block', userAgent:headers['user-agent'], extraHTTPHeaders:headers,
  });
  state.activeContexts.add(context);
  try {
    state.signal.throwIfAborted();
    const page = await context.newPage();
    await installBrowserSafetyGuard(context,page,job,state);
    const requests: Scenario['requests'] = [];
    const start = Date.now();
    page.on('request',req=>{
      if (state.aborted || req.isNavigationRequest() || !approvedGet(req.url(),req.method(),target.url)) return;
      if (requests.length >= MAX_REQUESTS-1 || new URL(req.url()).search) { state.omitted++; return; }
      requests.push({url:publicUrl(req.url()),method:'GET',resourceType:req.resourceType(),headers:{},startOffsetMs:Date.now()-start});
    });
    state.signal.throwIfAborted();
    const res = await page.goto(target.url,{waitUntil:'load',timeout:Math.max(1,Math.min(30_000,job.deadlineAt-Date.now()))});
    if (!res?.ok()) return null;
    await state.sleep(1500);
    if (state.aborted) return null;
    return { targetUrl:target.url,recordedAt:new Date(start).toISOString(),durationMs:Date.now()-start,requests,
      note:'Same-origin GET only. Query-bearing assets and all navigation requests omitted from the asset list.' };
  } catch {
    log('Scenario capture stopped before completion.');
    return null;
  } finally {
    state.activeContexts.delete(context);
    await context.close().catch(()=>undefined);
  }
}

export interface ProtocolLoopOptions {
  job: JobSpec;
  target: TargetInfo;
  scenario: Scenario|null;
  plan: EgressPlan;
  state: RunState;
  log: (m:string)=>void;
}

export async function runProtocolLoop({job,target,scenario,plan,state}: ProtocolLoopOptions): Promise<ProtocolSummary> {
  const started = new Set<number>();
  const completed = new Set<number>();
  const summary: ProtocolSummary = {iterations:0,requests:0,failed:0,bytes:0,htmlTtfbSamples:[],
    requestTtfbSamples:[],htmlHistogram:{},statusCounts:{},errors:[],endpoints:{},visitorIds:[],completedVisitorIds:[]};
  if (!scenario || !job.protocolVisitors) return summary;
  if (!approvedGet(scenario.targetUrl,'GET',target.url) || scenario.targetUrl !== job.targetUrl) throw new Error('Unapproved replay target.');
  const headers = runHeaders(job);
  const holdEnd = state.t0 + (job.profile.rampSeconds+job.profile.holdSeconds)*1000;
  const assets = scenario.requests.filter(r=>approvedGet(r.url,r.method,target.url) && !new URL(r.url).search
    && r.url !== scenario.targetUrl && Number.isFinite(r.startOffsetMs) && r.startOffsetMs>=0)
    .sort((a,b)=>a.startOffsetMs-b.startOffsetMs).slice(0,MAX_REQUESTS-1);
  summary.omittedRequests = scenario.requests.length - assets.length;
  const fetchOne = async (url:string,entry:EgressEntry,document:boolean) => {
    if (state.aborted || Date.now() >= state.deadlineAt || !approvedGet(url,'GET',target.url)) return false;
    const endpoint = endpointPath(url);
    const ep = summary.endpoints[endpoint] ??= {requests:0,failed:0,statuses:{} as Record<string,number>};
    let status = 0;
    state.inFlight++;
    try {
      const result = await requestVia(url,{method:'GET',headers,via:protocolViaFor(entry),signal:state.signal,
        timeoutMs:Math.max(1,Math.min(20000,job.deadlineAt-Date.now())),allowPrivateTargets:!!job.allowPrivateTargets});
      status = result.status;
      summary.bytes += result.bytes;
      if (document) {
        addTiming(summary.htmlHistogram!,result.ttfbMs);
        if (summary.htmlTtfbSamples.length<32) summary.htmlTtfbSamples.push(result.ttfbMs);
      }
    } catch { if (state.aborted) return false; }
    finally { state.inFlight--; }
    // No implicit redirect is permitted. A redirect is a terminal result, never a successful HTML load.
    const failed = status < 200 || status >= 300;
    const key = status ? String(status) : 'network';
    summary.requests++; ep.requests++;
    ep.statuses[key]=(ep.statuses[key]??0)+1;
    summary.statusCounts[key]=(summary.statusCounts[key]??0)+1;
    if (failed) {
      ep.failed++; summary.failed++;
      const error:SessionError = {kind:status?'http':'network',status:status || undefined,url:publicUrl(url),
        atMs:Date.now(),endpoint,active:state.active+state.replayActive};
      if (summary.errors.length<200) summary.errors.push(error);
    }
    state.recordRequest(failed);
    return !failed;
  };
  async function worker(id:number) {
    const entry = plan.entries[id % plan.entries.length];
    if (!entry) throw new Error('Replay source unavailable.');
    await state.sleepUntil(state.t0 + job.profile.rampSeconds*1000*id/job.protocolVisitors);
    while (!state.aborted && Date.now()<holdEnd && Date.now()<job.deadlineAt) {
      const begin = Date.now();
      started.add(id);
      state.replayActive++;
      try {
        const ok = await fetchOne(target.url,entry,true);
        if (ok) for (const asset of assets) {
          if (state.aborted || begin + asset.startOffsetMs >= holdEnd) break;
          await state.sleepUntil(begin + asset.startOffsetMs);
          if (state.aborted || Date.now() >= holdEnd) break;
          await fetchOne(asset.url,entry,false);
        }
        if (!state.aborted) { completed.add(id); summary.iterations++; }
      } finally { state.replayActive--; }
      await state.sleep(Math.min(holdEnd-Date.now(),job.profile.thinkMaxSeconds*1000));
    }
  }
  const workers = Array.from({length:job.protocolVisitors},(_,id)=>worker(id));
  try { await Promise.all(workers); }
  catch (error) { state.abort('Replay worker failed'); await Promise.allSettled(workers); throw error; }
  summary.visitorIds = [...started];
  summary.completedVisitorIds = [...completed];
  return summary;
}
