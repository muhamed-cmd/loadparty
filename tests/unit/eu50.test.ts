import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveProfile } from '../../src/core/profiles.js';
import { isTransientFailure } from '../../src/engine/browser.js';
import {
  cdpLanguageList,
  chromeVersionFrom,
  pickPersona,
  regionPool,
  userAgentOverride,
} from '../../src/engine/persona.js';
import { openDb, type Db } from '../../src/server/db.js';
import { fakeGce } from '../helpers/fake-gce.js';
import { fleetFromEnv, GceFleet, mapGceStatus, regionBusy, type FleetConfig } from '../../src/server/fleet.js';

describe('browser personas', () => {
  it('is deterministic per seed and varies across seeds', () => {
    const a = pickPersona({ region: 'eu', device: 'desktop', seed: 'run1:0:0', browserVersion: '153.0.7000.10' });
    const b = pickPersona({ region: 'eu', device: 'desktop', seed: 'run1:0:0', browserVersion: '153.0.7000.10' });
    expect(a).toEqual(b);
    const many = Array.from({ length: 50 }, (_, i) =>
      pickPersona({ region: 'eu', device: 'desktop', seed: `run1:${i}:0`, browserVersion: '153.0.7000.10' }),
    );
    expect(new Set(many.map((p) => p.locale)).size).toBeGreaterThan(3);
    expect(new Set(many.map((p) => p.platformLabel)).size).toBeGreaterThan(1);
  });

  it('presents EU locales/timezones for EU probes and US ones for US probes', () => {
    for (let i = 0; i < 40; i++) {
      const eu = pickPersona({ region: 'eu', device: i % 3 ? 'desktop' : 'mobile', seed: `s${i}` });
      expect(eu.timezoneId).toMatch(/^Europe\//);
      const us = pickPersona({ region: 'us', device: 'desktop', seed: `s${i}` });
      expect(us.timezoneId).toMatch(/^America\//);
      expect(us.locale).toBe('en-US');
    }
    expect(regionPool('europe-west3')).toBe(regionPool('eu'));
    expect(regionPool('apac')[0]!.timezoneId).toMatch(/^(Asia|Australia)\//);
  });

  it('builds a consistent, non-headless Chrome identity from the real Chromium version', () => {
    const p = pickPersona({ region: 'eu', device: 'desktop', seed: 'x', browserVersion: 'HeadlessChrome/153.0.7000.10' });
    expect(p.userAgent).toContain('Chrome/153.0.0.0');
    expect(p.userAgent).not.toMatch(/Headless/i);
    const brands = p.userAgentMetadata.brands.map((b) => b.brand);
    expect(brands).toContain('Google Chrome');
    expect(brands).toContain('Chromium');
    expect(brands.join(' ')).not.toMatch(/Headless/i);
    expect(p.userAgentMetadata.fullVersion).toBe('153.0.7000.10');
    const m = pickPersona({ region: 'eu', device: 'mobile', seed: 'y', browserVersion: '153.0.7000.10' });
    expect(m.isMobile).toBe(true);
    expect(m.userAgent).toContain('Mobile Safari');
    expect(m.userAgentMetadata.platform).toBe('Android');
    expect(m.navigatorPlatform).toBe('Linux armv81');
  });

  it('falls back to a sane Chrome version and strips q-values for CDP', () => {
    expect(chromeVersionFrom(undefined).major).toMatch(/^\d+$/);
    expect(chromeVersionFrom('131.0.6778.33')).toEqual({ major: '131', full: '131.0.6778.33' });
    expect(cdpLanguageList('de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7')).toBe('de-DE,de,en-US,en');
    const o = userAgentOverride(pickPersona({ region: 'eu', device: 'desktop', seed: 'z' }));
    expect(o.acceptLanguage).not.toContain('q=');
    expect(o.platform).toBeTruthy();
  });
});

describe('transient failure detection', () => {
  const base = { ok: false, status: null as number | null, error: undefined as string | undefined, errors: [] as { kind: 'http' | 'js' | 'network' | 'timeout' | 'console'; message?: string }[] };
  it('retries only network-level failures without an HTTP response', () => {
    expect(isTransientFailure({ ...base, error: 'page.goto: net::ERR_CONNECTION_RESET at https://x' })).toBe(true);
    expect(isTransientFailure({ ...base, errors: [{ kind: 'timeout', message: 'Timeout 30000ms exceeded' }] })).toBe(true);
    expect(isTransientFailure({ ...base, error: 'net::ERR_BLOCKED_BY_CLIENT' })).toBe(false);
    expect(isTransientFailure({ ...base, error: 'net::ERR_ACCESS_DENIED' })).toBe(false);
    expect(isTransientFailure({ ...base, status: 503, error: 'HTTP 503' })).toBe(false);
    expect(isTransientFailure({ ...base, ok: true, status: 200 })).toBe(false);
  });
});

describe('exact-count profile options', () => {
  it('passes maxSessionsPerVisitor (clamped) and retryTransient through', () => {
    const { profile } = resolveProfile('launch', { visitors: 50, maxSessionsPerVisitor: 1, retryTransient: true });
    expect(profile.maxSessionsPerVisitor).toBe(1);
    expect(profile.retryTransient).toBe(true);
    expect(resolveProfile('launch', { maxSessionsPerVisitor: 1000 }).profile.maxSessionsPerVisitor).toBe(100);
    expect(resolveProfile('launch', {}).profile.maxSessionsPerVisitor).toBeUndefined();
  });
});

/* ------------------------------ On-demand fleet ----------------------------- */

const fleetCfg: FleetConfig = {
  region: 'eu',
  zone: 'europe-west3-a',
  instance: 'loadparty-eu-probe',
  idleStopMinutes: 5,
  warmupSeconds: 75,
};

describe('GceFleet', () => {
  let tmp: string;
  let db: Db;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'loadparty-fleet-'));
    db = openDb(join(tmp, 'f.db'));
  });
  afterAll(async () => {
    db.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('maps GCE statuses', () => {
    expect(mapGceStatus('RUNNING')).toBe('running');
    expect(mapGceStatus('STAGING')).toBe('starting');
    expect(mapGceStatus('TERMINATED')).toBe('stopped');
    expect(mapGceStatus('STOPPING')).toBe('stopping');
    expect(mapGceStatus('weird')).toBe('unknown');
  });

  it('starts a stopped VM on prepare and reports progress without throwing', async () => {
    const gce = fakeGce('TERMINATED');
    const fleet = new GceFleet(fleetCfg, { fetch: gce.fetch, log: () => undefined });
    const r1 = await fleet.prepare();
    expect(r1.state).toBe('starting');
    expect(r1.retryAfterSeconds).toBeGreaterThan(0);
    const start = gce.calls.find((c) => c.method === 'POST');
    expect(start?.url).toBe(
      'https://compute.googleapis.com/compute/v1/projects/proj-from-metadata/zones/europe-west3-a/instances/loadparty-eu-probe/start',
    );
    // A second click while booting must not issue another start.
    const r2 = await fleet.prepare();
    expect(r2.state).toBe('starting');
    expect(gce.calls.filter((c) => c.method === 'POST').length).toBe(1);
    gce.status = 'RUNNING';
    const r3 = await fleet.prepare();
    expect(r3.state).toBe('running');
    expect(r3.message).toMatch(/connecting/);
  });

  it('never throws when the Compute API fails', async () => {
    const gce = fakeGce('TERMINATED');
    gce.fail = true;
    const fleet = new GceFleet({ ...fleetCfg, project: 'p' }, { fetch: gce.fetch, log: () => undefined });
    const r = await fleet.prepare();
    expect(r.state).toBe('error');
    expect(r.message).toMatch(/Couldn't/);
  });

  it('stops the VM after the idle window, drains the region first, and not while jobs run', async () => {
    let clock = 1_000_000;
    const gce = fakeGce('RUNNING');
    const fleet = new GceFleet({ ...fleetCfg, project: 'p' }, { fetch: gce.fetch, now: () => clock, log: () => undefined });
    db.prepare(
      "INSERT INTO probes(id, name, region, secret_hash, status, max_browsers, created_at, last_seen_at) VALUES ('pr_eu','gce-eu','eu','x','active',60,?,?)",
    ).run(Date.now(), Date.now());
    await fleet.idleTick(db);
    expect(gce.calls.some((c) => c.url.endsWith('/stop'))).toBe(false);

    // Busy region: an active job keeps the VM up even past the idle window.
    db.prepare(
      "INSERT INTO runs(id, slug, url, host, profile, mode, status, visibility, is_demo, sandbox, plan_json, regions_json, created_at, deadline_at) VALUES ('run_f','f','https://x.test/','x.test','launch','browser','running','private',0,0,'{}','[\"eu\"]',?,?)",
    ).run(Date.now(), Date.now() + 60_000);
    db.prepare(
      "INSERT INTO jobs(id, run_id, probe_id, region, status, job_json, created_at) VALUES ('job_f','run_f','pr_eu','eu','running','{}',?)",
    ).run(Date.now());
    expect(regionBusy(db, 'eu')).toBe(true);
    clock += 10 * 60_000;
    await fleet.idleTick(db);
    expect(gce.calls.some((c) => c.url.endsWith('/stop'))).toBe(false);

    db.prepare("UPDATE jobs SET status = 'completed' WHERE id = 'job_f'").run();
    expect(regionBusy(db, 'eu')).toBe(false);
    clock += 4 * 60_000;
    await fleet.idleTick(db); // only 4 min idle since the job was last seen
    expect(gce.calls.some((c) => c.url.endsWith('/stop'))).toBe(false);
    clock += 2 * 60_000;
    await fleet.idleTick(db);
    expect(gce.calls.filter((c) => c.url.endsWith('/stop')).length).toBe(1);
    expect(fleet.isDraining()).toBe(true);
    expect(fleet.state).toBe('stopping');
    const probe = db.prepare("SELECT status FROM probes WHERE id = 'pr_eu'").get() as { status: string };
    expect(probe.status).toBe('offline');

    // A click while stopping waits, then restarts once the VM is down.
    const waking = await fleet.prepare();
    expect(waking.state).toBe('stopping');
    gce.status = 'TERMINATED';
    clock += 5_000;
    const restart = await fleet.prepare();
    expect(restart.state).toBe('starting');
    expect(fleet.isDraining()).toBe(false);
  });

  it('reads its config from the environment', () => {
    expect(fleetFromEnv({})).toBeUndefined();
    const cfg = fleetFromEnv({
      FLEET_EU_GCE_INSTANCE: 'vm',
      FLEET_EU_GCE_ZONE: 'europe-west3-a',
      FLEET_GCE_PROJECT: 'proj',
      FLEET_IDLE_STOP_MINUTES: '1',
      FLEET_WARMUP_SECONDS: '90',
    });
    expect(cfg).toEqual({
      region: 'eu',
      project: 'proj',
      zone: 'europe-west3-a',
      instance: 'vm',
      idleStopMinutes: 20,
      warmupSeconds: 90,
    });
  });
});
