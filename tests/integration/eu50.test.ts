import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JobSpec, MetaResponse, QuickPresetPublic, TestRunPublic } from '../../src/core/types.js';
import { activeProbes } from '../../src/server/scheduler.js';
import { startServer, type RunningServer } from '../../src/server/index.js';
import { fakeGce, type FakeGce } from '../helpers/fake-gce.js';
import { startFixtureTarget, type FixtureTarget } from './fixture.js';
import { cookieFrom, fakeResult, jsonFetch, sleep, waitForRun } from './helpers.js';

async function registerProbe(base: string, name: string, region: string, maxBrowsers: number) {
  const reg = await jsonFetch(base, '/api/probes/register', {
    headers: { 'x-probe-join-token': 'eu50-join' },
    body: { name, region, ipv4: '127.0.0.1', maxBrowsers },
  });
  expect(reg.status).toBe(201);
  return { 'x-probe-id': reg.data.probeId as string, 'x-probe-secret': reg.data.secret as string };
}

async function claim(base: string, headers: Record<string, string>): Promise<JobSpec> {
  for (let i = 0; i < 40; i++) {
    const r = await jsonFetch<{ job: JobSpec | null }>(base, '/api/probes/claim', { method: 'POST', headers, body: {} });
    if (r.data.job) return r.data.job;
    await sleep(200);
  }
  throw new Error('No job assigned');
}

async function preset(base: string): Promise<QuickPresetPublic | undefined> {
  const m = await jsonFetch<MetaResponse>(base, '/api/meta');
  return m.data.quickTest?.presets?.find((p) => p.name === 'eu50');
}

describe('one-click 50 EU visitors (on-demand fleet)', () => {
  let server: RunningServer;
  let fixture: FixtureTarget;
  let tmp: string;
  let base: string;
  let cookie: string;
  let gce: FakeGce;
  let clock = Date.now();

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-eu50-'));
    fixture = await startFixtureTarget();
    gce = fakeGce('TERMINATED');
    server = await startServer(
      {
        port: 0,
        dataDir: tmp,
        dbPath: join(tmp, 'test.db'),
        devAuth: true,
        allowPrivateTargets: true,
        requireDomainVerification: false,
        probeLocal: false,
        probeRegion: 'us',
        probeJoinToken: 'eu50-join',
        demoEnabled: false,
        maxActiveTests: 5,
        probeStaleMs: 120_000,
        fleet: { region: 'eu', project: 'proj', zone: 'europe-west3-a', instance: 'eu-vm', idleStopMinutes: 5, warmupSeconds: 75 },
      },
      { fleetDeps: { fetch: gce.fetch, now: () => clock, log: () => undefined } },
    );
    base = server.url;
    const login = await jsonFetch(base, '/api/auth/dev', { body: { email: 'eu50@example.test' } });
    cookie = cookieFrom(login);
    await jsonFetch(base, '/api/me/plan', { cookie, method: 'PATCH', body: { plan: 'pro' } });
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await fixture?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  let usProbe: Record<string, string>;
  let euProbe: Record<string, string>;

  it('advertises the preset as available-but-sleeping when only the US home probe is online', async () => {
    usProbe = await registerProbe(base, 'us-home', 'us', 40);
    await server.ctx.fleet!.refresh(true);
    const p = await preset(base);
    expect(p).toMatchObject({ name: 'eu50', region: 'eu', visitors: 50, available: true, ready: false, fleet: 'stopped' });
  });

  it('rejects unknown presets and bad URLs immediately (no VM start)', async () => {
    const bad = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'us500' } });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toBe('INVALID_PRESET');
    const badUrl = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: 'ftp://nope', preset: 'eu50' } });
    expect(badUrl.status).toBe(400);
    expect(gce.calls.some((c) => c.url.endsWith('/start'))).toBe(false);
  });

  it('first click wakes the EU VM and answers 202 warming with Retry-After', async () => {
    const r = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'eu50' } });
    expect(r.status).toBe(202);
    expect(r.data).toMatchObject({ status: 'warming', preset: 'eu50', fleet: 'starting' });
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(gce.calls.filter((c) => c.url.endsWith('/start')).length).toBe(1);
    // Booting: another click does not start it twice.
    gce.status = 'RUNNING';
    const again = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'eu50' } });
    expect(again.status).toBe(202);
    expect(again.data.fleet).toBe('running');
    expect(gce.calls.filter((c) => c.url.endsWith('/start')).length).toBe(1);
  });

  it('once the EU probe registers, the click creates exactly one 50-visitor EU job', async () => {
    euProbe = await registerProbe(base, 'gce-eu-probe', 'eu', 60);
    const p = await preset(base);
    expect(p).toMatchObject({ ready: true, available: true, fleet: 'running' });

    const r = await jsonFetch<{ run: TestRunPublic }>(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'eu50' } });
    expect(r.status).toBe(201);
    const job = await claim(base, euProbe);
    expect(job.region).toBe('eu');
    expect(job.visitors).toBe(50);
    expect(job.profile.visitors).toBe(50);
    expect(job.profile.maxSessionsPerVisitor).toBe(1);
    expect(job.profile.retryTransient).toBe(true);
    // The US probe must not receive any part of it.
    const usClaim = await jsonFetch<{ job: JobSpec | null }>(base, '/api/probes/claim', { method: 'POST', headers: usProbe, body: {} });
    expect(usClaim.data.job).toBeNull();

    const done = await jsonFetch(base, `/api/probes/jobs/${job.jobId}/complete`, {
      method: 'POST',
      headers: euProbe,
      body: { result: fakeResult(job), status: 'completed' },
    });
    expect(done.status).toBe(200);
    const detail = await waitForRun(base, r.data.run.id, { cookie, timeoutMs: 20_000 });
    expect(detail.run.status).toBe('completed');
    expect(detail.report!.summary.sessions).toBe(50);
    expect(detail.report!.method.probeRegions).toEqual(['EU']);
  }, 60_000);

  it('a plain quick test stays on the single home (US) region', async () => {
    const r = await jsonFetch<{ run: TestRunPublic }>(base, '/api/quick-test', { cookie, body: { url: fixture.url } });
    expect(r.status).toBe(201);
    const job = await claim(base, usProbe);
    expect(job.region).toBe('us');
    const euClaim = await jsonFetch<{ job: JobSpec | null }>(base, '/api/probes/claim', { method: 'POST', headers: euProbe, body: {} });
    expect(euClaim.data.job).toBeNull();
    await jsonFetch(base, `/api/probes/jobs/${job.jobId}/complete`, {
      method: 'POST',
      headers: usProbe,
      body: { result: fakeResult(job), status: 'completed' },
    });
    await waitForRun(base, r.data.run.id, { cookie, timeoutMs: 20_000 });
  }, 40_000);

  it('auto-stops the idle EU VM, drains it from scheduling, and wakes it again on the next click', async () => {
    clock += 6 * 60_000;
    await server.ctx.fleet!.idleTick(server.db);
    expect(gce.calls.filter((c) => c.url.endsWith('/stop')).length).toBe(1);
    expect(activeProbes(server.ctx).some((p) => p.region === 'eu')).toBe(false);
    const p = await preset(base);
    expect(p).toMatchObject({ ready: false, available: true, fleet: 'stopping' });

    const waking = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'eu50' } });
    expect(waking.status).toBe(202);
    expect(waking.data.fleet).toBe('stopping');

    gce.status = 'TERMINATED';
    clock += 10_000;
    const restart = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: fixture.url, preset: 'eu50' } });
    expect(restart.status).toBe(202);
    expect(restart.data.fleet).toBe('starting');
    expect(gce.calls.filter((c) => c.url.endsWith('/start')).length).toBe(2);
  });
});

describe('EU preset without an on-demand fleet', () => {
  let server: RunningServer;
  let tmp: string;
  let base: string;
  let cookie: string;

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-eu50b-'));
    server = await startServer({
      port: 0,
      dataDir: tmp,
      dbPath: join(tmp, 'test.db'),
      devAuth: true,
      allowPrivateTargets: true,
      requireDomainVerification: false,
      probeLocal: false,
      probeRegion: 'us',
      probeJoinToken: 'eu50-join',
      demoEnabled: false,
      fleet: undefined,
    });
    base = server.url;
    cookie = cookieFrom(await jsonFetch(base, '/api/auth/dev', { body: { email: 'nofleet@example.test' } }));
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('is hidden when no EU probe or fleet exists, and answers 503 instead of hanging', async () => {
    await registerProbe(base, 'us-home', 'us', 40);
    expect(await preset(base)).toBeUndefined();
    const r = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: 'https://example.com/', preset: 'eu50' } });
    expect(r.status).toBe(503);
    expect(r.data.error).toBe('PRESET_UNAVAILABLE');
  });

  it('is shown but disabled with a clear reason when the EU probe is too small', async () => {
    await registerProbe(base, 'eu-small', 'eu', 10);
    const p = await preset(base);
    expect(p).toMatchObject({ available: false, ready: false, fleet: 'none' });
    expect(p!.reason).toMatch(/10 browsers/);
    const r = await jsonFetch(base, '/api/quick-test', { cookie, body: { url: 'https://example.com/', preset: 'eu50' } });
    expect(r.status).toBe(503);
  });
});
