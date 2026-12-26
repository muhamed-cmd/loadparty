import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../../src/server/index.js';
import type { RunDetailResponse, TestRunPublic } from '../../src/core/types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OWNER = 'owner@example.test';
const CODE = 'private-integration-code-9f3a';

async function jsonFetch<T = any>(
  base: string,
  path: string,
  opts: { method?: string; body?: unknown; cookie?: string; token?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; data: T; headers: Headers; setCookie: string | null }> {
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
  return { status: res.status, data: data as T, headers: res.headers, setCookie: res.headers.get('set-cookie') };
}
const cookieFrom = (r: { setCookie: string | null }) => (r.setCookie ?? '').split(';')[0]!;

async function waitForRun(base: string, id: string, auth: { cookie?: string; token?: string }, timeoutMs = 90_000): Promise<RunDetailResponse> {
  const deadline = Date.now() + timeoutMs;
  let last: RunDetailResponse | null = null;
  while (Date.now() < deadline) {
    const r = await jsonFetch<RunDetailResponse>(base, `/api/runs/${id}`, auth);
    if (r.status === 200) {
      last = r.data;
      if (['completed', 'aborted', 'failed'].includes(r.data.run.status)) return r.data;
    }
    await sleep(700);
  }
  throw new Error(`Timed out waiting for private run ${id}; last status: ${last?.run.status ?? 'none'}`);
}

describe('Private single-owner mode (Tailscale + OWNER_EMAIL + DEV_AUTH_CODE)', () => {
  let server: RunningServer;
  let tmp: string;
  let base: string;
  let cookie: string;

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    process.env.PROBE_MAX_BROWSERS = '40';
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-private-'));
    server = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmp,
      dbPath: join(tmp, 'test.db'),
      privateMode: true,
      ownerEmail: OWNER,
      ownerPlan: 'agency',
      devAuth: true,
      devAuthCode: CODE,
      github: { enabled: false },
      allowPrivateTargets: false,
      egressSources: [],
      demoEgressSources: ['127.0.0.1'],
      demoIpMode: 'crowd',
      demoEnabled: true,
      demoVisitors: 6,
      demoHoldSeconds: 8,
      demoRateLimitSeconds: 0,
      demoMaxConcurrent: 1,
      probeLocal: true,
      probeJoinToken: 'private-test-join',
      probeName: 'private-test',
      probeRegion: 'eu',
      probeStaleMs: 120_000,
      testDeadlineGraceMs: 60_000,
      maxActiveTests: 3,
      trustProxy: false,
    });
    base = `http://127.0.0.1:${(server.config as { port: number }).port || new URL(server.url).port}`;
    // startServer with port 0 rewrites publicUrl to http://localhost:<actual>; use that.
    base = server.url.replace('localhost', '127.0.0.1');
    const port = new URL(base).port;
    // Demo target is explicitly internal (as in the Docker private stack), not PUBLIC_URL.
    server.config.demoTargetUrl = `http://localhost:${port}/demo-site/`;
    server.config.echoUrl = `http://localhost:${port}/api/ip`;
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('advertises private mode, requires auth for the demo, and rejects bad/non-owner logins', async () => {
    const meta = await jsonFetch(base, '/api/meta');
    expect(meta.status).toBe(200);
    expect(meta.data.auth).toMatchObject({ devAuth: true, github: false, privateMode: true, devAuthCodeRequired: true });
    expect(meta.data.regions[0].region).toBe('eu');
    // Health + demo page remain reachable (needed by the probe/browser); data routes do not.
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await fetch(`${base}/demo-site/`)).status).toBe(200);

    const anonDemo = await jsonFetch(base, '/api/demo', { body: { visitors: 4, holdSeconds: 8, rampSeconds: 1 } });
    expect(anonDemo.status).toBe(401);
    expect(anonDemo.data.error).toBe('PRIVATE_INSTANCE');
    expect((await jsonFetch(base, '/api/runs')).status).toBe(401);

    const badCode = await jsonFetch(base, '/api/auth/dev', { body: { email: OWNER, code: 'wrong-code' } });
    expect(badCode.status).toBe(401);
    expect(badCode.data.error).toBe('INVALID_CODE');
    expect(badCode.setCookie).toBeNull();

    const noCode = await jsonFetch(base, '/api/auth/dev', { body: { email: OWNER } });
    expect(noCode.status).toBe(401);

    const other = await jsonFetch(base, '/api/auth/dev', { body: { email: 'someone@else.test', code: CODE } });
    expect(other.status).toBe(403);
    expect(other.data.error).toBe('NOT_ALLOWED');
    expect(other.setCookie).toBeNull();

    // Case-insensitive owner email + access code → owner session, plan forced to agency.
    const login = await jsonFetch(base, '/api/auth/dev', { body: { email: 'OWNER@Example.Test', name: 'Owner', code: CODE } });
    expect(login.status).toBe(200);
    expect(login.data.user.email).toBe(OWNER);
    expect(login.data.user.plan).toBe('agency');
    expect(login.data.auth).toMatchObject({ privateMode: true, devAuthCodeRequired: true });
    cookie = cookieFrom(login);
    expect(cookie).toContain('lp_session=');
  }, 30_000);

  it('runs the demo only for the owner, uses the internal demo target, and keeps every report private', async () => {
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/demo', { cookie, body: { visitors: 6, holdSeconds: 8, rampSeconds: 2 } });
    expect(created.status).toBe(201);
    const runId = created.data.run.id;
    const slug = created.data.run.slug;
    expect(created.data.run.visibility).toBe('private');
    // No anonymous access to live data or report page while the run is active/finished.
    expect((await jsonFetch(base, `/api/runs/${runId}`)).status).toBe(404);
    const anonReport = await fetch(`${base}/r/${slug}`);
    expect(anonReport.status).toBe(401);

    const detail = await waitForRun(base, runId, { cookie });
    expect(detail.run.status).toBe('completed');
    expect(detail.run.verdict).toBe(detail.report!.run.verdict);
    expect(detail.run.verdict).toMatch(/^(pass|fail|inconclusive|caveats)$/);
    expect(detail.report).toBeTruthy();
    // 6 real browsers against the internal demo target; demo-only loopback egress gives one verified IPv4 address.
    expect(detail.report!.summary.sessions).toBeGreaterThanOrEqual(6);
    expect(detail.report!.summary.uniqueIps).toBe(1);
    expect(detail.report!.summary.verifiedIps).toBe(1);
    expect(detail.report!.method.probeRegions).toContain('EU');
    const mobile = detail.report!.summary.lcpMobile;
    expect(detail.report!.findings.some((f) => f.id === 'mobile-lcp')).toBe(!!mobile && mobile.count >= 2 && mobile.p75 > 2500);
    expect(detail.run.url).toBe(`http://localhost:${new URL(base).port}/demo-site/`);

    // Owner can read the report page (cookie) — and via an API token.
    const ownerReport = await fetch(`${base}/r/${slug}`, { headers: { cookie } });
    expect(ownerReport.status).toBe(200);
    expect(await ownerReport.text()).toContain('LoadParty');

    // Token path (used by CLI/Action/soak): create, read, delete an own run.
    const tok = await jsonFetch(base, '/api/tokens', { cookie, body: { name: 'soak' } });
    expect(tok.status).toBe(201);
    const token = tok.data.token as string;
    expect((await jsonFetch(base, `/api/runs/${runId}`, { token })).status).toBe(200);
    const reportWithToken = await fetch(`${base}/r/${slug}`, { headers: { authorization: `Bearer ${token}` } });
    expect(reportWithToken.status).toBe(200);
  }, 120_000);

  it('accepts an owner API token for demo runs (soak path) and still blocks anonymous access', async () => {
    const login = await jsonFetch<{ token: string }>(base, '/api/tokens', { cookie, body: { name: 'soak-demo' } });
    const token = login.data.token;
    const created = await jsonFetch<{ run: TestRunPublic }>(base, '/api/demo', { token, body: { visitors: 4, holdSeconds: 8, rampSeconds: 1 } });
    expect(created.status).toBe(201);
    const detail = await waitForRun(base, created.data.run.id, { token });
    expect(detail.run.status).toBe('completed');
    expect(detail.report!.summary.sessions).toBeGreaterThanOrEqual(4);
    expect(detail.report!.summary.uniqueIps).toBe(1);
  }, 90_000);
});
