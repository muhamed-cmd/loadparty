import { serve } from '@hono/node-server';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { BRAND } from '../core/brand.js';
import { fileURLToPath } from 'node:url';
import { startProbe, type ProbeHandle } from '../probe/agent.js';
import { createApp, type AppContext } from './app.js';
import { loadConfig, validatePrivateConfig, type Config } from './config.js';
import { getOrCreateSessionSecret, openDb, type Db } from './db.js';
import { resetDemoState } from './demo.js';
import { GceFleet, type FleetDeps } from './fleet.js';
import { watchdog } from './scheduler.js';

export interface RunningServer {
  config: Config;
  db: Db;
  ctx: AppContext;
  probe?: ProbeHandle;
  close: () => Promise<void>;
  url: string;
}

export interface StartServerDeps {
  /** Test hook: stub the Compute Engine / metadata calls of the on-demand fleet. */
  fleetDeps?: FleetDeps;
}

export async function startServer(overrides: Partial<Config> = {}, deps: StartServerDeps = {}): Promise<RunningServer> {
  const config = loadConfig(overrides);
  validatePrivateConfig(config);
  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(resolve(config.dataDir, 'artifacts'), { recursive: true });
  const db = openDb(config.dbPath);
  if (!config.sessionSecret) config.sessionSecret = process.env.SESSION_SECRET || getOrCreateSessionSecret(db);
  if (config.privateMode && config.ownerEmail && config.ownerPlan) {
    db.prepare('UPDATE users SET plan = ? WHERE lower(email) = ?').run(config.ownerPlan, config.ownerEmail);
  }

  const ctx: AppContext = {
    db,
    config,
    rootDir: fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../' : '../', import.meta.url)),
    onDemoReset: () => resetDemoState(),
    fleet: undefined,
  };
  watchdog(ctx);
  const app = createApp(ctx);
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host });
  try {
    await new Promise<void>((resolveReady,reject)=>{
      server.once('listening',resolveReady);
      server.once('error',reject);
    });
  } catch(e) {db.close();throw e;}
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
  if (!process.env.PUBLIC_URL && overrides.publicUrl === undefined) {
    config.publicUrl = `http://localhost:${actualPort}`;
  }

  let probe: ProbeHandle | undefined;
  if (config.probeLocal) {
    const localUrl = `http://127.0.0.1:${actualPort}`;
    try {
      probe = await startProbe({
        serverUrl: localUrl,
        joinToken: config.probeJoinToken,
        name: config.probeName,
        region: config.probeRegion,
        ipv4: config.ipv4,
        ipv6Prefix: config.ipv6Prefix,
        egressSources: config.egressSources.length ? config.egressSources : undefined,
        maxBrowsers: Number(process.env.PROBE_MAX_BROWSERS || 40),
        version: BRAND.version,
        verbose: process.env.PROBE_VERBOSE === '1',
        log: process.env.PROBE_VERBOSE === '1' ? (m) => console.error(`[probe] ${m}`) : undefined,
      });
      void probe.done.catch(()=>{console.error('[loadparty] worker stopped unexpectedly');});
    } catch (err) {
      console.error(
        `[loadparty] embedded probe failed to start: ${err instanceof Error ? err.message : String(err)}. The API will run, but tests need a probe.`,
      );
    }
  }

  const dog = setInterval(() => {
    try {
      watchdog(ctx);
    } catch (err) {
      console.error('[loadparty] watchdog error:', err);
    }
  }, 5000);
  dog.unref?.();

  const close = async () => {
    clearInterval(dog);
    if (probe) await probe.stop();
    await new Promise<void>((r) => server.close(() => r()));
    try {
      db.close();
    } catch {
      /* ignore */
    }
  };

  return {
    config,
    db,
    ctx,
    probe,
    close,
    url: config.publicUrl,
  };
}

export { BRAND };
