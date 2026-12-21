import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../../src/server/index.js';
import type { JobSpec, RawRunData, RunDetailResponse, TestRunPublic } from '../../src/core/types.js';
import { startFixtureTarget, type FixtureTarget } from './fixture.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function jsonFetch<T = any>(base: string, path: string, opts: { method?: string; body?: unknown; cookie?: string; token?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; data: T; headers: Headers; setCookie: string | null }> {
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

function cookieFrom(res: { setCookie: string | null }): string {
  return (res.setCookie ?? '').split(';')[0]!;
}

async function waitForRun(base: string, id: string, opts: { cookie?: string; token?: string; timeoutMs?: number } = {}): Promise<RunDetailResponse> {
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

function fakeResult(job: JobSpec, opts: { aborted?: boolean; count?: number; ttfb?: number } = {}): RawRunData {
  const count = opts.count ?? job.visitors;
  const start = Date.now() - 5000;
  const sessions = Array.from({ length: count }, (_, i) => ({
    id: `fake-${i}`,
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
    visitorsAssigned: job.visitors,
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

describe('LoadParty API E2E (embedded probe)', () => {
  let server: RunningServer;
  let tmp: string;
  let base: string;
  let cookie: string;
  let domainId: string;
  let domainToken: string;

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-api-'));
    server = await startServer({
      port: 0,
      dataDir: tmp,
      dbPath: join(tmp, 'test.db'),
      devAuth: true,
      allowPrivateTargets: true,
      probeLocal: true,
      probeRegion: 'eu',
      probeName: 'api-test-probe',
      egressSources: ['127.0.0.1', '::1'],
      demoEnabled: true,
      demoVisitors: 6,
      demoHoldSeconds: 8,
      demoRateLimitSeconds: 0,
      demoMaxConcurrent: 2,
      requireDomainVerification: true,
      maxActiveTests: 4,
      probeJoinToken: 'test-join',
    });
    base = server.url;
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('reports health, meta and ip echo', async () => {
    const h = await jsonFetch(base, '/api/health');
    expect(h.status).toBe(200);
    expect(h.data.ok).toBe(true);
    const m = await jsonFetch(base, '/api/meta');
    expect(m.status).toBe(200);
    expect(m.data.regions.some((r: any) => r.region === 'eu')).toBe(true);
    expect(m.data.demo.enabled).toBe(true);
    expect(m.data.auth.devAuth).toBe(true);
    const ip = await jsonFetch(base, '/api/ip');
    expect(ip.status).toBe(200);
    expect(typeof ip.data.ip).toBe('string');
    expect(['v4', 'v6']).toContain(ip.data.family);
  });

  it('runs the public demo without auth and serves a public report', async () => {
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/demo', { body: { visitors: 6, holdSeconds: 8, rampSeconds: 3 } });
    expect(created.status).toBe(201);
    expect(created.data.run.isDemo).toBe(true);
    const detail = await waitForRun(base, created.data.run.id, { timeoutMs: 80_000 });
    expect(detail.run.status).toBe('completed');
    expect(detail.report).toBeTruthy();
    expect(detail.report!.summary.sessions).toBeGreaterThanOrEqual(6);
    expect(detail.report!.summary.uniqueIps).toBeGreaterThanOrEqual(1);
    expect(detail.report!.run.isDemo).toBe(true);
    // Live endpoint is public for demo runs.
    const live = await jsonFetch(base, `/api/runs/${created.data.run.id}`);
    expect(live.status).toBe(200);
    // Share page works logged-out.
    const html = await fetch(`${base}/r/${created.data.run.slug}`);
    expect(html.status).toBe(200);
    const text = await html.text();
    expect(text).toContain('LoadParty');
    expect(text).toMatch(/PASS|FAIL|INCONCLUSIVE|CAVEATS/);
    expect(text).toContain('What this test');
  }, 100_000);

  it('requires auth, domain verification, then runs a launch test', async () => {
    const unauth = await jsonFetch(base, '/api/tests', { body: { url: 'https://example.com/', profile: 'launch' } });
    expect(unauth.status).toBe(401);

    const login = await jsonFetch(base, '/api/auth/dev', { body: { email: 'founder@example.test', name: 'Founder' } });
    expect(login.status).toBe(200);
    expect(login.data.user.plan).toBe('free');
    cookie = cookieFrom(login);
    expect(cookie).toContain('lp_session=');

    const me = await jsonFetch(base, '/api/auth/me', { cookie });
    expect(me.data.user.email).toBe('founder@example.test');
    expect(me.data.usage.testsLimit).toBe(3);

    const add = await jsonFetch(base, '/api/domains', { cookie, body: { url: `${base}/demo-site/` } });
    expect(add.status).toBe(201);
    domainId = add.data.domain.id;
    domainToken = add.data.domain.token;
    expect(add.data.domain.verified).toBe(false);
    expect(add.data.domain.instructions.dnsTxt.name).toBe('_loadparty.localhost');

    // Unverified -> rejected.
    const rejected = await jsonFetch(base, '/api/tests', { cookie, body: { url: `${base}/demo-site/`, profile: 'launch', visitors: 6, holdSeconds: 8, rampSeconds: 3 } });
    expect(rejected.status).toBe(403);
    expect(rejected.data.error).toBe('DOMAIN_UNVERIFIED');

    // Verify via the dev well-known route.
    const verified = await jsonFetch(base, `/api/domains/${domainId}/verify`, { cookie, method: 'POST' });
    expect(verified.status).toBe(200);
    expect(verified.data.domain.verified).toBe(true);
    expect(verified.data.domain.token).toBe(domainToken);

    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/tests', { cookie, body: { url: `${base}/demo-site/`, profile: 'launch', visitors: 8, holdSeconds: 8, rampSeconds: 3, label: 'API E2E' } });
    expect(created.status).toBe(201);
    expect(created.data.run.visibility).toBe('private');
    const detail = await waitForRun(base, created.data.run.id, { cookie, timeoutMs: 90_000 });
    expect(detail.run.status).toBe('completed');
    expect(detail.run.verdict).toBeTruthy();
    expect(detail.report!.summary.sessions).toBeGreaterThanOrEqual(8);
    expect(detail.report!.summary.uniqueIps).toBeGreaterThanOrEqual(1);
    expect(detail.report!.checks.length).toBeGreaterThan(3);
    expect(detail.report!.findings.length).toBeGreaterThan(0);
    expect(detail.report!.run.label).toBe('API E2E');
    expect(detail.report!.method.probeRegions).toContain('EU');

    // Private report is hidden from a logged-out visitor, visible to the owner.
    const anon = await fetch(`${base}/r/${detail.run.slug}`);
    expect(anon.status).toBe(404);
    const owner = await fetch(`${base}/r/${detail.run.slug}`, { headers: { cookie } });
    expect(owner.status).toBe(200);
    // Public toggle + delete.
    const pub = await jsonFetch(base, `/api/runs/${created.data.run.id}`, { cookie, method: 'PATCH', body: { visibility: 'public' } });
    expect(pub.status).toBe(200);
    const anon2 = await fetch(`${base}/r/${detail.run.slug}`);
    expect(anon2.status).toBe(200);
    // API token works for reading runs.
    const tok = await jsonFetch(base, '/api/tokens', { cookie, body: { name: 'ci' } });
    expect(tok.status).toBe(201);
    expect(tok.data.token.startsWith('lp_')).toBe(true);
    const runs = await jsonFetch(base, '/api/runs', { token: tok.data.token });
    expect(runs.status).toBe(200);
    expect(runs.data.runs.some((r: TestRunPublic) => r.id === created.data.run.id)).toBe(true);
  }, 120_000);

  it('enforces monthly quota and lets dev mode switch plans', async () => {
    // Seed two extra completed runs this month so the free plan (3/month) is exhausted.
    const me = await jsonFetch(base, '/api/auth/me', { cookie });
    const userId = me.data.user.id;
    for (let i = 0; i < 2; i++) {
      const id = `run_seed_${i}`;
      const now = Date.now();
      server.db.prepare(
        `INSERT INTO runs(id, user_id, slug, url, host, profile, mode, status, visibility, is_demo, sandbox, plan_json, regions_json, created_at, finished_at, deadline_at)
         VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?,?,?)`,
      ).run(id, userId, `seed${i}`, `${base}/demo-site/`, 'localhost', 'launch', 'browser', 'completed', 'private', '{}', '["eu"]', now - 1000, now, now + 1000);
    }
    const blocked = await jsonFetch(base, '/api/tests', { cookie, body: { url: `${base}/demo-site/`, profile: 'launch', visitors: 4, holdSeconds: 5 } });
    expect(blocked.status).toBe(429);
    expect(blocked.data.error).toBe('QUOTA');

    const upgraded = await jsonFetch(base, '/api/me/plan', { cookie, method: 'PATCH', body: { plan: 'pro' } });
    expect(upgraded.status).toBe(200);
    expect(upgraded.data.user.plan).toBe('pro');

    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/tests', { cookie, body: { url: `${base}/demo-site/`, profile: 'launch', visitors: 4, holdSeconds: 5, rampSeconds: 2 } });
    expect(created.status).toBe(201);
    const detail = await waitForRun(base, created.data.run.id, { cookie, timeoutMs: 80_000 });
    expect(detail.run.status).toBe('completed');
    expect(detail.report!.summary.sessions).toBeGreaterThanOrEqual(4);
    // Cleanup one run.
    const del = await jsonFetch(base, `/api/runs/${created.data.run.id}`, { cookie, method: 'DELETE' });
    expect(del.status).toBe(200);
  }, 120_000);
});

describe('scheduler + probe protocol (fake probe)', () => {
  let server: RunningServer;
  let fixture: FixtureTarget;
  let tmp: string;
  let base: string;
  let cookie: string;
  let probeHeaders: Record<string, string>;

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-proto-'));
    fixture = await startFixtureTarget();
    server = await startServer({
      port: 0,
      dataDir: tmp,
      dbPath: join(tmp, 'test.db'),
      devAuth: true,
      allowPrivateTargets: true,
      probeLocal: false,
      probeJoinToken: 'proto-join',
      egressSources: ['127.0.0.1'],
      demoEnabled: false,
      maxActiveTests: 5,
      testDeadlineGraceMs: 60_000,
      probeStaleMs: 120_000,
    });
    base = server.url;
    const login = await jsonFetch(base, '/api/auth/dev', { body: { email: 'proto@example.test' } });
    cookie = cookieFrom(login);
    const add = await jsonFetch(base, '/api/domains', { cookie, body: { url: fixture.url } });
    fixture.setToken(add.data.domain.token);
    const ver = await jsonFetch(base, `/api/domains/${add.data.domain.id}/verify`, { cookie, method: 'POST' });
    expect(ver.data.domain.verified).toBe(true);
    const reg = await jsonFetch(base, '/api/probes/register', { headers: { 'x-probe-join-token': 'proto-join' }, body: { name: 'fake-probe', region: 'eu', ipv4: '127.0.0.1', maxBrowsers: 10 } });
    expect(reg.status).toBe(201);
    probeHeaders = { 'x-probe-id': reg.data.probeId, 'x-probe-secret': reg.data.secret };
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await fixture?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  async function claim(): Promise<JobSpec> {
    for (let i = 0; i < 30; i++) {
      const r = await jsonFetch<{ job: JobSpec | null }>(base, '/api/probes/claim', { method: 'POST', headers: probeHeaders, body: {} });
      if (r.data.job) return r.data.job;
      await sleep(250);
    }
    throw new Error('No job was assigned to the fake probe');
  }

  it('aggregates a completed job from a remote probe', async () => {
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/tests', { cookie, body: { url: fixture.url, profile: 'launch', visitors: 6, holdSeconds: 10, rampSeconds: 4, regions: ['eu'] } });
    expect(created.status).toBe(201);
    const job = await claim();
    expect(job.visitors).toBe(6);
    const progress = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/progress`, { method: 'POST', headers: probeHeaders, body: { t: 1, active: 6, rps: 12, p95TtfbMs: 180, errorRate: 0, sessions: 6, requests: 30 } });
    expect(progress.status).toBe(200);
    expect(progress.data.abort).toBe(false);
    const complete = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/complete`, { method: 'POST', headers: probeHeaders, body: { result: fakeResult(job), status: 'completed' } });
    expect(complete.status).toBe(200);
    const detail = await waitForRun(base, created.data.run.id, { cookie, timeoutMs: 20_000 });
    expect(detail.run.status).toBe('completed');
    expect(detail.report!.summary.sessions).toBe(6);
    expect(detail.report!.summary.ttfb?.p95).toBe(180);
    expect(detail.report!.run.verdict).toBe('pass');
    expect(detail.report!.provenance.uniqueIps).toBe(1);
  }, 40_000);

  it('supports user abort while a job is running', async () => {
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/tests', { cookie, body: { url: fixture.url, profile: 'launch', visitors: 6, holdSeconds: 20, rampSeconds: 4, regions: ['eu'] } });
    expect(created.status).toBe(201);
    const job = await claim();
    const abort = await jsonFetch(base, `/api/runs/${created.data.run.id}/abort`, { cookie, method: 'POST' });
    expect(abort.status).toBe(200);
    const check = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/abort-check`, { method: 'POST', headers: probeHeaders, body: {} });
    expect(check.data.abort).toBe(true);
    const complete = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/complete`, { method: 'POST', headers: probeHeaders, body: { result: fakeResult(job, { aborted: true, count: 1 }), status: 'aborted' } });
    expect(complete.status).toBe(200);
    const detail = await waitForRun(base, created.data.run.id, { cookie, timeoutMs: 20_000 });
    expect(detail.run.status).toBe('aborted');
    expect(detail.run.verdict).toBe('inconclusive');
    expect(detail.report!.run.aborted).toBe(true);
  }, 40_000);

  it('marks a run failed when a probe reports failure', async () => {
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/tests', { cookie, body: { url: fixture.url, profile: 'launch', visitors: 6, holdSeconds: 8, rampSeconds: 3, regions: ['eu'] } });
    expect(created.status).toBe(201);
    const job = await claim();
    const fail = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/fail`, { method: 'POST', headers: probeHeaders, body: { error: 'browser crashed' } });
    expect(fail.status).toBe(200);
    const deadline = Date.now() + 15_000;
    let status = '';
    while (Date.now() < deadline) {
      const d = await jsonFetch<RunDetailResponse>(base, `/api/runs/${created.data.run.id}`, { cookie });
      status = d.data.run.status;
      if (status === 'failed') break;
      await sleep(300);
    }
    expect(status).toBe('failed');
  }, 30_000);

  it('rejects bad probe credentials and invalid probe join tokens', async () => {
    const bad = await jsonFetch(base, '/api/probes/claim', { method: 'POST', headers: { 'x-probe-id': 'nope', 'x-probe-secret': 'nope' }, body: {} });
    expect(bad.status).toBe(401);
    const badJoin = await jsonFetch(base, '/api/probes/register', { headers: { 'x-probe-join-token': 'wrong' }, body: { name: 'x', region: 'eu' } });
    expect(badJoin.status).toBe(401);
  });
});
