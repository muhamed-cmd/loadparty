import { createOutbox } from './outbox.js';
import { BRAND } from '../core/brand.js';
import type { ClaimJobResponse, JobProgressPayload, JobSpec, RawRunData } from '../core/types.js';
import { runJob } from '../engine/index.js';

export interface ProbeOptions {
  serverUrl: string;
  joinToken: string;
  name: string;
  region: string;
  ipv4?: string;
  ipv6Prefix?: string;
  egressSources?: string[];
  maxBrowsers?: number;
  /** Override the IP-echo URL used to verify this probe's egress IP (e.g. a public echo). */
  echoUrl?: string;
  version?: string;
  /** Exit after completing one job. */
  once?: boolean;
  /** Print debug lines. */
  verbose?: boolean;
  log?: (msg: string) => void;
}

export interface ProbeHandle {
  probeId: string;
  stop: () => Promise<void>;
  done: Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const LOOPBACK_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

/**
 * The control plane builds the echo URL from its own PUBLIC_URL, which is often
 * http://localhost:4310 behind a tunnel. A remote probe cannot reach that, so it
 * uses its configured override or the control-plane URL it is connected to.
 */
export function resolveEchoUrl(jobEchoUrl: string, serverBase: string, override?: string): string {
  if (override) return override;
  try {
    const echo = new URL(jobEchoUrl);
    const server = new URL(serverBase);
    if (LOOPBACK_HOST.test(echo.hostname) && !LOOPBACK_HOST.test(server.hostname)) {
      return `${server.origin}/api/ip`;
    }
  } catch {
    /* keep the job's URL */
  }
  return jobEchoUrl;
}

export async function postWithRetry(
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  log: (msg: string) => void,
  label: string,
): Promise<boolean> {
  const body = JSON.stringify(payload);
  const delays = [1000, 2000, 4000, 8000, 12000];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST', redirect:'error',
        headers,
        body,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok && (await res.json() as {ok?:boolean}).ok===true) return true;
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        log(`${label} rejected (${res.status})`);
        return false;
      }
      log(`${label} attempt ${attempt + 1} HTTP ${res.status}`);
    } catch (err) {
      log(`${label} attempt ${attempt + 1} error: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (attempt < delays.length) await sleep(delays[attempt]!);
  }
  return false;
}

export async function startProbe(opts: ProbeOptions): Promise<ProbeHandle> {
  const endpoint=new URL(opts.serverUrl);
  if(endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname!=='/' || (endpoint.protocol!=='https:' && !(endpoint.protocol==='http:' && LOOPBACK_HOST.test(endpoint.hostname))))
    throw new Error('Remote probe requires an HTTPS control plane.');
  const attested=process.env.LOADPARTY_ISOLATION_ATTESTED==='1';
  async function checkBrowser(){
    if(!attested) return false;
    const {launchIsolatedBrowser}=await import('../engine/browser.js');
    const browser=await launchIsolatedBrowser(Date.now()+10000);
    try {
      const page=await browser.newPage();
      return await page.evaluate(()=>document.readyState==='complete');
    } finally {await browser.close();}
  }
  const canary=await checkBrowser();
  const base = opts.serverUrl.replace(/\/$/, '');
  const log =
    opts.log ??
    ((msg: string) => {
      if (opts.verbose) console.error(`[probe ${opts.name}] ${msg}`);
    });

  const outbox=attested ? createOutbox(process.env.PROBE_OUTBOX_DIR||'',process.env.PROBE_OUTBOX_KEY||'',
    endpoint.origin,opts.region+'/'+opts.name,
    item=>postWithRetry(item.url,item.headers,item.payload,log,item.label)) : null;
  await outbox?.flush();
  const upload=async(...args:Parameters<typeof postWithRetry>)=>{
    const [url,headers,payload,,label]=args;
    return outbox?outbox.submit({url,headers,payload,label}):postWithRetry(...args);
  };
  // Fallback env defaults for single-probe CLI processes.
  if (opts.egressSources?.length && !process.env.EGRESS_SOURCES) {
    process.env.EGRESS_SOURCES = opts.egressSources.join(',');
  }
  if (opts.ipv6Prefix && !process.env.PROBE_IPV6_PREFIX) process.env.PROBE_IPV6_PREFIX = opts.ipv6Prefix;
  if (opts.ipv4 && !process.env.PROBE_IPV4) process.env.PROBE_IPV4 = opts.ipv4;

  // Register with retries (a remote probe may start before the server is ready).
  let reg: { probeId: string; secret: string; heartbeatSeconds: number } | null = null;
  for (let attempt = 0; attempt < 40 && !reg; attempt++) {
    try {
      const res = await fetch(`${base}/api/probes/register`, {
        method: 'POST', redirect:'error',
        headers: { 'content-type': 'application/json', 'x-probe-join-token': opts.joinToken },
        body: JSON.stringify({
          name: opts.name,
          region: opts.region,
          ipv4: opts.ipv4,
          ipv6Prefix: opts.ipv6Prefix,
          egressSources: opts.egressSources,
          maxBrowsers: opts.maxBrowsers ?? 40,
          version: opts.version ?? BRAND.version,attested,canary,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        reg = (await res.json()) as { probeId: string; secret: string; heartbeatSeconds: number };
        break;
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Probe registration rejected (${res.status}). Check PROBE_JOIN_TOKEN.`);
      }
      log(`register attempt ${attempt + 1} failed: ${res.status}`);
    } catch (err) {
      if (err instanceof Error && /rejected/.test(err.message)) throw err;
      log(`register attempt ${attempt + 1} error: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(1000);
  }
  if (!reg) throw new Error(`Could not register probe with ${base}`);

  const { probeId, secret } = reg;
  const headers = { 'content-type': 'application/json', 'x-probe-id': probeId, 'x-probe-secret': secret };
  let stopped = false;
  let checkedAt=Date.now();
  let lostControl=false;
  let currentJobId: string | null = null;
  let wakeWaiter: (() => void) | null = null;

  const waitStoppable = (ms: number): Promise<void> => {
    if (stopped || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        wakeWaiter = null;
        resolve();
      }, ms);
      wakeWaiter = () => {
        clearTimeout(timer);
        wakeWaiter = null;
        resolve();
      };
    });
  };

  const sendHeartbeat = async (): Promise<void> => {
    if (stopped) return;
    try {
      let health:boolean|undefined;
      if(attested && !currentJobId && Date.now()-checkedAt>240000) {
        checkedAt=Date.now();
        health=await checkBrowser().catch(()=>false);
      }
      const res=await fetch(`${base}/api/probes/heartbeat`,{
        method:'POST', redirect:'error',headers,body:JSON.stringify({currentJobId,canary:health}),
        signal:AbortSignal.timeout(3000)
      });
      if(!res.ok || (await res.json() as {abortAll?:boolean}).abortAll) lostControl=true;
    } catch { if(currentJobId) lostControl=true; }
  };

  // Continuous background heartbeat keeps the probe active and extends job leases
  // even while verifyEgress / recordScenario / runJob are executing.
  const hbIntervalMs = Math.max(3, Math.min(10, reg.heartbeatSeconds || 10)) * 1000;
  const heartbeatTimer = setInterval(() => {
    void sendHeartbeat();
  }, hbIntervalMs);
  heartbeatTimer.unref?.();

  const done = (async () => {
    try {
      while (!stopped) {
        try {
          await sendHeartbeat();
          if(lostControl) throw new Error("Worker lost authorisation.");

          const claimRes = await fetch(`${base}/api/probes/claim`, {
            method: 'POST', redirect:'error',
            headers,
            body: '{}',
            signal: AbortSignal.timeout(10_000),
          });
          if (claimRes.status === 401 || claimRes.status === 403) {
            lostControl=true;throw new Error('Probe credentials rejected');
          }
          if (!claimRes.ok) {
            await waitStoppable(1200);
            continue;
          }
          const data = (await claimRes.json()) as ClaimJobResponse;
          if (!data.job) {
            await waitStoppable(600);
            continue;
          }
          const claimed: JobSpec =
            !data.job.egressSources?.length && opts.egressSources?.length
              ? { ...data.job, egressSources: opts.egressSources }
              : data.job;
          const job: JobSpec = { ...claimed, echoUrl: resolveEchoUrl(claimed.echoUrl, base, opts.echoUrl) };
          currentJobId = job.jobId;
          if(job.deadlineAt<=Date.now()) throw new Error("Expired job");
          log(`claimed job ${job.jobId} (${job.region}, ${job.visitors} browser / ${job.protocolVisitors} protocol)`);

          let serverAbort = false;
          let abortReason = '';
          const abortInterval = setInterval(async () => {
            if (stopped) return;
            try {
              const res = await fetch(`${base}/api/probes/jobs/${encodeURIComponent(job.jobId)}/abort-check`, {
                method: 'POST', redirect:'error',
                headers,
                body: '{}',
                signal: AbortSignal.timeout(2_500),
              });
              if (!res.ok) throw new Error('Control refused');
              if (res.ok) {
                const d = (await res.json()) as { abort: boolean; reason?: string };
                if (d.abort) {
                  serverAbort = true;
                  abortReason = d.reason || 'Aborted by user';
                }
              }
            } catch {
              serverAbort=true;abortReason='Lost control connection';
            }
          }, 900);

          let result: RawRunData | null = null;
          let failure: string | null = null;
          try {
            result = await runJob(job, {
              onProgress: async (p: JobProgressPayload) => {
                if (stopped) return;
                try {
                  const res = await fetch(`${base}/api/probes/jobs/${encodeURIComponent(job.jobId)}/progress`, {
                    method: 'POST', redirect:'error',
                    headers,
                    body: JSON.stringify(p),
                    signal: AbortSignal.timeout(2_500),
                  });
                  if(!res.ok) throw new Error('Control refused progress');
                  if (res.ok) {
                    const d = (await res.json()) as { abort?: boolean; reason?: string };
                    if (d.abort) {
                      serverAbort = true;
                      abortReason = d.reason || 'Aborted by user';
                    }
                  }
                } catch {
                  serverAbort=true; abortReason='Progress acknowledgement lost';
                }
              },
              shouldAbort: () => stopped || lostControl || serverAbort || Date.now() >= job.deadlineAt,
              log: (m) => log(m),
            });
          } catch (err) {
            failure = err instanceof Error ? err.message : String(err);
          } finally {
            clearInterval(abortInterval);
          }

          if (failure || !result) {
            log(`job ${job.jobId} failed`);
            const accepted=await upload(
              `${base}/api/probes/jobs/${encodeURIComponent(job.jobId)}/fail`,
              headers,
              { error: 'Worker job failed' },
              log,
              'fail upload',
            );
            if (!accepted || opts.once) { stopped=true; throw new Error(accepted?'Worker job failed':'Failure upload unacknowledged'); }
          } else {
            result.probeId = probeId;
            result.probeName = opts.name;
            if (serverAbort && !result.aborted) {
              result.aborted = true;
              result.abortReason = abortReason || 'Aborted by user';
            }
            if (result.visitorsAssigned == null) result.visitorsAssigned = job.visitors + job.protocolVisitors;
            if (result.protocolVisitorsAssigned == null) result.protocolVisitorsAssigned = job.protocolVisitors;
            const accepted=await upload(
              `${base}/api/probes/jobs/${encodeURIComponent(job.jobId)}/complete`,
              headers,
              { result, status: result.aborted ? 'aborted' : 'completed' },
              log,
              'complete upload',
            );
            if (!accepted) { stopped=true; throw new Error('Result upload unacknowledged'); }
            log(`job ${job.jobId} done (${result.browserSessions.length} sessions, aborted=${result.aborted})`);
          }
          currentJobId = null;
          if (opts.once) break;
        } catch (err) {
          if (opts.once || stopped || lostControl || currentJobId) throw err;
          log(`loop error: ${err instanceof Error ? err.message : String(err)}`);
          await waitStoppable(1500);
        }
      }
    } finally {
      clearInterval(heartbeatTimer);
    }
  })();

  const stop = async (): Promise<void> => {
    stopped = true;
    clearInterval(heartbeatTimer);
    wakeWaiter?.();
    await Promise.race([done.catch(() => undefined), sleep(5_000)]);
  };

  return { probeId, stop, done };
}

export async function runProbeCLI(opts: ProbeOptions): Promise<void> {
  const handle = await startProbe(opts);
  console.log(`LoadParty probe online (${opts.name}, region ${opts.region}, id ${handle.probeId})`);
  console.log(`Connected to ${opts.serverUrl}. ${opts.once ? 'One-shot mode.' : 'Waiting for jobs...'}`);
  const shutdown = async () => {
    await handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await handle.done;
  process.exit(0);
}
