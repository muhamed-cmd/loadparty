import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveProfile } from '../../src/core/profiles.js';
import { isTransientFailure } from '../../src/engine/browser.js';
import {
  pickPersona,
  regionPool,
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

  it('presents authentic Chrome user-agent and Client Hints on every viewport', () => {
    for (const device of ['desktop','mobile'] as const) {
      const p=pickPersona({region:'eu',device,seed:'fixture'});
      expect(p.userAgent).toMatch(/Chrome\//);
      expect(p.userAgent).not.toMatch(/HeadlessChrome|LoadPartyBot/);
      expect(p.isMobile).toBe(device==='mobile');
      expect(p.userAgentMetadata.brands.some((b) => b.brand === 'Google Chrome')).toBe(true);
    }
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

  it('does not wake, stop or drain provisioned VMs from customer traffic', async()=>{
    const gce=fakeGce('TERMINATED');
    const fleet=new GceFleet(fleetCfg,{fetch:gce.fetch,log:()=>{}});
    expect((await fleet.prepare()).state).toBe('error');
    await fleet.idleTick(db);
    expect(gce.calls).toEqual([]);
    expect(fleet.isDraining()).toBe(false);
  });

  it('reports stale provider health even under repeated polling failures',async()=>{
    let now=1000000;
    const gce=fakeGce('RUNNING');
    const fleet=new GceFleet(fleetCfg,{fetch:gce.fetch,now:()=>now,log:()=>{}});
    expect(await fleet.refresh(true)).toBe('running');
    gce.fail=true;
    for(let i=0;i<5;i++){now+=60000;await fleet.refresh(true);}
    expect(fleet.state).toBe('error');
    expect(gce.calls.some(c=>c.method==='POST')).toBe(false);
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
