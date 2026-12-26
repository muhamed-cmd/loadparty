import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateBudgets } from '../../src/cli/index.js';
import { planByName, resolveProfile } from '../../src/core/profiles.js';
import { buildReport } from '../../src/core/report.js';
import type { RawRunData } from '../../src/core/types.js';
import { CHROMIUM_ARGS, DESKTOP_UA, MOBILE_UA } from '../../src/engine/browser.js';
import { renderReportHTML } from '../../src/report/index.js';
import { startServer, type RunningServer } from '../../src/server/index.js';
import { watchdog } from '../../src/server/scheduler.js';
import { normalizeRoutePath } from '../../web/App.js';
import { sanitizeNextPath } from '../../web/pages/Login.js';
import { startFixtureTarget, type FixtureTarget } from '../integration/fixture.js';
import { sampleReport } from '../report/fixture.js';

describe('frontend route & open-redirect hardening', () => {
  it('blocks protocol-relative, backslash, external, and control-char next paths', () => {
    expect(sanitizeNextPath(null)).toBe('/app');
    expect(sanitizeNextPath('')).toBe('/app');
    expect(sanitizeNextPath('//evil.com')).toBe('/app');
    expect(sanitizeNextPath('/\\evil.com')).toBe('/app');
    expect(sanitizeNextPath('https://evil.com/phish')).toBe('/app');
    expect(sanitizeNextPath('/app\r\nSet-Cookie: bad')).toBe('/app');
    expect(sanitizeNextPath('/app/runs/run_123?tab=summary')).toBe('/app/runs/run_123?tab=summary');
  });

  it('normalizes trailing slashes in SPA routes without breaking root', () => {
    expect(normalizeRoutePath('/')).toBe('/');
    expect(normalizeRoutePath('/pricing/')).toBe('/pricing');
    expect(normalizeRoutePath('/app/')).toBe('/app');
    expect(normalizeRoutePath('/app/runs/abc/?foo=1')).toBe('/app/runs/abc');
  });
});

describe('CLI budget validation & report precision', () => {
  it('rejects NaN budgets and unavailable null metrics instead of silently passing', () => {
    const resNan = evaluateBudgets(sampleReport(), { budgetP95Ttfb: 'not-a-number' });
    expect(resNan.ok).toBe(false);
    expect(resNan.failures[0]).toMatch(/invalid p95 TTFB budget/i);

    const missingMetricsReport = sampleReport();
    missingMetricsReport.summary.ttfb = null;
    missingMetricsReport.summary.lcpMobile = null;
    missingMetricsReport.summary.lcpDesktop = null;
    const resMissing = evaluateBudgets(missingMetricsReport, {
      budgetP95Ttfb: '1500',
      budgetLcpMobile: '2500',
    });
    expect(resMissing.ok).toBe(false);
    expect(resMissing.failures.some((f) => /p95 TTFB unavailable/i.test(f))).toBe(true);
    expect(resMissing.failures.some((f) => /mobile LCP p75 unavailable/i.test(f))).toBe(true);
  });

  it('preserves 3-decimal CLS precision (0.06 stays <= 0.1 pass) and surfaces probe raw errors', () => {
    const now = Date.now();
    const { profile } = resolveProfile('launch', { visitors: 4, holdSeconds: 10, rampSeconds: 2 }, planByName('pro'));
    const raw: RawRunData = {
      jobId: 'job_cls',
      probeId: 'probe_1',
      probeName: 'gce-us-1',
      region: 'us',
      startedAt: now - 5000,
      finishedAt: now,
      aborted: false,
      ipModeRequested: 'auto',
      ipModeUsed: 'probe',
      visitorsAssigned: 4,
      protocolVisitorsAssigned: 0,
      protocol: null,
      timeSeries: [],
      target: {
        url: 'https://example.com/',
        host: 'example.com',
        addresses: ['93.184.216.34'],
        hasIpv6: false,
      },
      egress: [{ source: '198.51.100.10', observedIp: '198.51.100.10', family: 'v4', verified: true, region: 'us', role: 'probe' }],
      warnings: [],
      errors: ['Transient Chromium context retry on visitor 3'],
      browserSessions: Array.from({ length: 4 }, (_, i) => ({
        id: `s_${i}`,
        visitorIndex: i,
        sessionIndex: 0,
        device: i === 0 ? 'mobile' : 'desktop',
        cohort: i < 2 ? 'cold' : 'warm',
        region: 'us',
        startedAt: now - 4000 + i * 200,
        startedSecond: i,
        durationMs: 500,
        ok: true,
        status: 200,
        egressIp: '198.51.100.10',
        egressSource: '198.51.100.10',
        metrics: { ttfbMs: 120, fcpMs: 320, lcpMs: 900, cls: 0.06, tbtMs: 20, longTasks: 0 },
        requests: {
          total: 3,
          failed: 0,
          bytes: 45_000,
          byType: { document: { count: 1, bytes: 15_000 }, script: { count: 2, bytes: 30_000 } },
          endpoints: { '/': { requests: 1, failed: 0, statuses: { '200': 1 } } },
          thirdParties: [],
          slowest: [],
        },
        errors: [],
        cache: { html: 'HIT' },
      })),
    };

    const report = buildReport({
      run: {
        id: 'run_cls_test',
        slug: 'cls-test',
        url: 'https://example.com/',
        host: 'example.com',
        profile: 'launch',
        mode: 'browser',
        visibility: 'private',
        startedAt: now - 5000,
        finishedAt: now,
        status: 'completed',
      },
      profile,
      raw: [raw],
    });
    expect(report.summary.clsAll?.p75).toBeCloseTo(0.06, 3);
    const clsCheck = report.checks.find((c) => /CLS/i.test(c.name));
    expect(clsCheck?.status).toBe('pass');
    expect(report.warnings.some((w) => w.includes('Transient Chromium context retry'))).toBe(true);
  });

  it('pluralizes "fixes" properly and escapes untrusted report metadata in HTML', () => {
    const malicious = sampleReport();
    (malicious.provenance as { ipModeUsed: string }).ipModeUsed = '<img src=x onerror=alert(1)>';
    (malicious.findings[0] as { severity: string }).severity = 'critical" onclick="alert(1)';
    const html = renderReportHTML(malicious);
    expect(html).toContain('4 fixes, in order');
    expect(html).not.toContain('4 fixs');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('onclick="alert(1)"');
    expect(html).toContain('rel="icon" type="image/svg+xml" href="data:image/svg+xml,');
  });
});

describe('control-plane security, multi-probe progress & lease watchdog', () => {
  let srv: RunningServer;
  let fixture: FixtureTarget;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'lp-hardening-'));
    fixture = await startFixtureTarget();
    srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      dbPath: join(tmpDir, 'test.db'),
      probeLocal: false,
      probeJoinToken: 'hardening-join-token-123456',
      sessionSecret: 'hardening-session-secret-1234567890',
      allowPrivateTargets: true,
      trustProxy: false,
      trustProxyMode: 'auto',
      devAuth: true,
    });
  });

  afterAll(async () => {
    await srv?.close();
    await fixture?.close();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('ignores spoofed CF-Connecting-IP and X-Forwarded-For when trustProxy is false', async () => {
    const res = await fetch(`${srv.url}/api/ip`, {
      headers: {
        'cf-connecting-ip': '198.51.100.99',
        'x-forwarded-for': '203.0.113.77',
      },
    });
    const body = (await res.json()) as { ip: string };
    expect(body.ip).not.toBe('198.51.100.99');
    expect(body.ip).not.toBe('203.0.113.77');
  });

  it('enforces same-origin CSRF checks on cookie-authenticated mutations and escapes /r/:slug XSS', async () => {
    const loginRes = await fetch(`${srv.url}/api/auth/dev`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'csrf@test.local', name: 'CSRF Tester' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    const csrfAttempt = await fetch(`${srv.url}/api/tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
        origin: 'https://attacker.example',
      },
      body: JSON.stringify({ name: 'stolen-token' }),
    });
    expect(csrfAttempt.status).toBe(403);

    const xssSlug = await fetch(`${srv.url}/r/%3Cscript%3Ealert(1)%3C%2Fscript%3E`);
    expect(xssSlug.status).toBe(404);
    expect(xssSlug.headers.get('x-frame-options')).toBe('DENY');
    const notFoundHtml = await xssSlug.text();
    expect(notFoundHtml).not.toContain('<script>alert(1)</script>');

    // Also verify a failed public run whose error text contains raw HTML/script is HTML-escaped on /r/:slug
    const now = Date.now();
    srv.db
      .prepare(
        `INSERT INTO runs (id, slug, user_id, url, host, profile, mode, status, visibility, sandbox, is_demo, plan_json, regions_json, error, created_at, finished_at, deadline_at)
         VALUES (?, ?, NULL, ?, ?, 'launch', 'browser', 'failed', 'public', 0, 0, '{}', '["us"]', ?, ?, ?, ?)`,
      )
      .run('run_xss_err', 'xss-err-slug', 'https://example.com/', 'example.com', '<script>alert(1)</script>', now, now, now + 60_000);
    const failedPage = await fetch(`${srv.url}/r/xss-err-slug`);
    expect(failedPage.status).toBe(404);
    srv.db.prepare("UPDATE runs SET is_demo=1 WHERE id='run_xss_err'").run();
    const publicFixture=await fetch(`${srv.url}/r/xss-err-slug`);
    expect(publicFixture.status).toBe(500);
    const failedHtml = await publicFixture.text();
    expect(failedHtml).not.toContain('<script>alert(1)</script>');
    expect(failedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('recovers stale probes on heartbeat, aggregates multi-probe progress, and fails expired running leases', async () => {
    const regProbe = async (name: string, region: string) => {
      const r = await fetch(`${srv.url}/api/probes/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          joinToken: 'hardening-join-token-123456',
          name,
          region,
          maxBrowsers: 20,
          version: '0.1.0',
        }),
      });
      expect(r.status).toBe(201);
      return (await r.json()) as { probeId: string; secret: string };
    };
    const pUs = await regProbe('probe-us-1', 'us');
    const pEu = await regProbe('probe-eu-1', 'eu');

    // Mark pUs stale directly in DB (integer epoch ms), then verify heartbeat recovers status -> 'active'
    srv.db.prepare("UPDATE probes SET status = 'stale', last_seen_at = ? WHERE id = ?").run(
      Date.now() - 120_000,
      pUs.probeId,
    );
    const hb = await fetch(`${srv.url}/api/probes/heartbeat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-probe-id': pUs.probeId,
        'x-probe-secret': pUs.secret,
      },
      body: JSON.stringify({}),
    });
    expect(hb.status).toBe(200);
    const rowAfterHb = srv.db.prepare('SELECT status FROM probes WHERE id = ?').get(pUs.probeId) as { status: string };
    expect(rowAfterHb.status).toBe('active');

    // Log in, add & verify localhost demo-site domain, and launch a 2-region run
    const targetUrl = `${srv.url.replace('127.0.0.1', 'localhost')}/demo-site/`;
    const login = await fetch(`${srv.url}/api/auth/dev`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'multiprobe@test.local', name: 'MultiProbe' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const domRes = await fetch(`${srv.url}/api/domains`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ url: targetUrl }),
    });
    expect(domRes.status).toBe(201);
    const domData = (await domRes.json()) as { domain: { id: string; token: string } };

    const verRes = await fetch(`${srv.url}/api/domains/${domData.domain.id}/verify`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(verRes.status).toBe(200);

    const testRes = await fetch(`${srv.url}/api/tests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        url: targetUrl,
        profile: 'launch',
        visitors: 8,
        holdSeconds: 10,
        rampSeconds: 0,
        regions: ['us', 'eu'],
      }),
    });
    expect(testRes.status).toBe(201);
    const runId = ((await testRes.json()) as { run: { id: string } }).run.id;

    // Both probes claim their regional job
    const claim = async (p: { probeId: string; secret: string }) => {
      const r = await fetch(`${srv.url}/api/probes/claim`, {
        method: 'POST',
        headers: { 'x-probe-id': p.probeId, 'x-probe-secret': p.secret },
      });
      expect(r.status).toBe(200);
      return ((await r.json()) as { job: { jobId: string; jobToken: string } }).job;
    };
    const jobUs = await claim(pUs);
    const jobEu = await claim(pEu);

    // Send progress from both probes (including a live viewport screenshot) and verify active/sessions/requests/rps are summed
    // and live screenshots are surfaced in progress while stripped from progressHistory.
    const fakeShot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const sendProg = async (
      p: { probeId: string; secret: string },
      job: { jobId: string },
      active: number,
      sessions: number,
      rps: number,
      screenshots?: { desktop?: string; mobile?: string },
    ) => {
      const r = await fetch(`${srv.url}/api/probes/jobs/${job.jobId}/progress`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-probe-id': p.probeId,
          'x-probe-secret': p.secret,
        },
        body: JSON.stringify({
          t: 3,
          active,
          rps,
          p95TtfbMs: 140,
          errorRate: 0,
          sessions,
          requests: 20,
          ...(screenshots ? { screenshots } : {}),
        }),
      });
      expect(r.status).toBe(200);
    };
    await sendProg(pUs, jobUs, 4, 2, 6, { desktop: fakeShot });
    await sendProg(pEu, jobEu, 3, 5, 8);

    const runDetail = await fetch(`${srv.url}/api/runs/${runId}`, { headers: { cookie } });
    const detailJson = (await runDetail.json()) as {
      run: {
        progress: {
          active: number;
          sessions: number;
          requests: number;
          rps: number;
          screenshots?: { desktop?: string; mobile?: string };
        };
      };
      progressHistory: Array<{ screenshots?: unknown }>;
    };
    expect(detailJson.run.progress.active).toBe(7);
    expect(detailJson.run.progress.sessions).toBe(7);
    expect(detailJson.run.progress.requests).toBe(40);
    expect(detailJson.run.progress.rps).toBe(14);
    expect(detailJson.run.progress.screenshots?.desktop).toBe(fakeShot);
    expect(detailJson.progressHistory.every((pt) => pt.screenshots === undefined)).toBe(true);

    // Re-registering a probe with the same name & region deactivates the stale row instead of creating ghost probes
    const previous = await regProbe('p-us', 'us');
    const dupReg = await fetch(`${srv.url}/api/probes/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-probe-join-token': 'hardening-join-token-123456' },
      body: JSON.stringify({ name: 'p-us', region: 'us', maxBrowsers: 10 }),
    });
    expect(dupReg.status).toBe(201);
    const replacement = await dupReg.json() as {probeId:string};
    expect(replacement.probeId).not.toBe(previous.probeId);
    const rejected = await fetch(`${srv.url}/api/probes/heartbeat`, {
      method:'POST', headers:{'content-type':'application/json','x-probe-id':previous.probeId,'x-probe-secret':previous.secret}, body:'{}'
    });
    expect(rejected.status).toBe(401);
    const activeUsCount = srv.db
      .prepare("SELECT COUNT(*) AS c FROM probes WHERE name = 'p-us' AND region = 'us' AND status = 'active'")
      .get() as { c: number };
    expect(activeUsCount.c).toBe(1);

    // Test traffic is identified on both device profiles.
    expect(DESKTOP_UA).toMatch(/LoadPartyBot/i);
    expect(MOBILE_UA).toMatch(/LoadPartyBot/i);
    expect(CHROMIUM_ARGS).not.toContain('--disable-blink-features=AutomationControlled');

    // Simulate expired lease (integer epoch ms) on running jobs and verify watchdog fails the stuck run
    srv.db.prepare('UPDATE jobs SET lease_expires_at = ? WHERE run_id = ?').run(Date.now() - 120_000, runId);
    watchdog(srv.ctx);

    const afterWatchdog = await fetch(`${srv.url}/api/runs/${runId}`, { headers: { cookie } });
    const afterJson = (await afterWatchdog.json()) as { run: { status: string; error?: string } };
    expect(afterJson.run.status).toBe('failed');
    expect(afterJson.run.error).toMatch(/lease expired|offline|generation replaced/i);

    // An unauthenticated quick test is rejected before target validation or job creation.
    const quickRes = await fetch(`${srv.url}/api/quick-test`, {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:fixture.url}),
    });
    expect(quickRes.status).toBe(401);
    expect(await quickRes.json()).toMatchObject({error:'UNAUTHORIZED'});
    expect((await fetch(`${srv.url}/api/runs/${runId}`)).status).toBe(404);
  });
});
