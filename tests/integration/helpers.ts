import type { JobSpec, RawRunData, RunDetailResponse } from '../../src/core/types.js';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function jsonFetch<T = any>(base: string, path: string, opts: { method?: string; body?: unknown; cookie?: string; token?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; data: T; headers: Headers; setCookie: string | null }> {
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data: data as T, headers: res.headers, setCookie };
}

export function cookieFrom(res: { setCookie: string | null }): string {
  return (res.setCookie ?? '').split(';')[0]!;
}

export async function waitForRun(base: string, id: string, opts: { cookie?: string; token?: string; timeoutMs?: number } = {}): Promise<RunDetailResponse> {
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  let last: RunDetailResponse | null = null;
  while (Date.now() < deadline) {
    const r = await jsonFetch<RunDetailResponse>(base, `/api/runs/${id}`, { cookie: opts.cookie, token: opts.token });
    if (r.status === 200) {
      last = r.data;
      if (['completed', 'aborted', 'failed'].includes(r.data.run.status)) return r.data;
    }
    await sleep(700);
  }
  throw new Error(`Timed out waiting for run ${id}; last status: ${last?.run.status ?? 'none'}`);
}

export function fakeResult(job: JobSpec, opts: { aborted?: boolean; count?: number; ttfb?: number } = {}): RawRunData {
  const count = opts.count ?? job.visitors;
  const start = Date.now() - 5000;
  const sessions = Array.from({ length: count }, (_, i) => ({
    id: `fake-${i}`,
    mobileControls: i % 3===0 ? {device:true,cpu:true,network:true}:undefined,
    visitorIndex: job.visitorStart + i,
    sessionIndex: 0,
    device: i % 3 === 0 ? 'mobile' as const : 'desktop' as const,
    cohort: i < job.coldSessions ? 'cold' as const : 'warm' as const,
    region: job.region,
    startedAt: start + i * 100,
    startedSecond: i % 8,
    durationMs: 900,
    ok: true,
    status: 200,
    egressIp: '127.0.0.1',
    egressSource: '127.0.0.1',
    metrics: { ttfbMs: opts.ttfb ?? 180, lcpMs: 1200, cls: 0.02, tbtMs: 80, longTasks: 1 },
    lcpElement: { tag: 'h1', text: 'Fixture target', sizeBytes: 1000 },
    requests: {
      total: 5,
      failed: 0,
      bytes: 120_000,
      byType: { document: { count: 1, bytes: 20_000 }, script: { count: 1, bytes: 30_000 }, image: { count: 1, bytes: 70_000 } },
      endpoints: { '/': { requests: 1, failed: 0, statuses: { '200': 1 } }, '/api/ok': { requests: 1, failed: 0, statuses: { '200': 1 } } },
      thirdParties: [],
      slowest: [{ url: 'http://fixture/pixel.png', type: 'image', status: 200, ms: 80, bytes: 70_000 }],
    },
    errors: [],
    cache: { html: 'MISS' },
  }));
  return {
    jobId: job.jobId,
    probeId: 'fake-probe',
    probeName: 'fake-probe',
    region: job.region,
    startedAt: start,
    finishedAt: start + 5000,
    aborted: !!opts.aborted,
    abortReason: opts.aborted ? 'Aborted by user' : undefined,
    ipModeRequested: job.ipMode,
    ipModeUsed: 'probe',
    visitorsAssigned: job.visitors+job.protocolVisitors,browserVisitorsAssigned:job.visitors,
    protocolVisitorsAssigned: job.protocolVisitors,
    browserSessions: sessions,
    protocol: null,
    timeSeries: [
      { t: 0, active: Math.max(1, Math.floor(count / 2)), requests: count * 2, errors: 0, ttfb: Array.from({ length: 4 }, () => opts.ttfb ?? 180) },
      { t: 1, active: count, requests: count * 3, errors: 0, ttfb: Array.from({ length: 4 }, () => opts.ttfb ?? 180) },
    ],
    egress: [{ source: '127.0.0.1', family: 'v4', verified: true, observedIp: '127.0.0.1', region: job.region, role: 'probe' }],
    target: { url: job.targetUrl, host: new URL(job.targetUrl).hostname, addresses: ['127.0.0.1'], hasIpv6: false },
    warnings: [],
    errors: [],
  };
}
