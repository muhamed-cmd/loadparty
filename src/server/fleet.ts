/**
 * On-demand probe fleet: one Compute Engine VM per region that is started when a
 * one-click preset needs it and stopped again after it has been idle.
 *
 * The control plane calls the Compute Engine REST API with the VM's own service
 * account token from the metadata server (no keys on disk). The service account
 * only needs compute.instances.get/start/stop on the probe instance itself.
 */
import type { FleetState } from '../core/types.js';
import type { Db } from './db.js';

export interface FleetConfig {
  /** Region label the probe registers with (e.g. "eu"). */
  region: string;
  project?: string;
  zone: string;
  instance: string;
  /** Stop the VM after this many idle minutes (no queued/running jobs in the region). */
  idleStopMinutes: number;
  /** Typical boot-to-probe-online time, used for UI hints. */
  warmupSeconds: number;
}

export interface FleetDeps {
  fetch?: typeof fetch;
  now?: () => number;
  metadataBase?: string;
  apiBase?: string;
  log?: (msg: string) => void;
}

export interface FleetPrepareResult {
  state: FleetState;
  retryAfterSeconds: number;
  message: string;
}

type GceStatus =
  | 'PROVISIONING'
  | 'STAGING'
  | 'RUNNING'
  | 'STOPPING'
  | 'STOPPED'
  | 'SUSPENDING'
  | 'SUSPENDED'
  | 'REPAIRING'
  | 'TERMINATED'
  | 'UNKNOWN';

export function mapGceStatus(status: GceStatus | string | undefined): FleetState {
  switch (status) {
    case 'RUNNING':
      return 'running';
    case 'PROVISIONING':
    case 'STAGING':
    case 'REPAIRING':
      return 'starting';
    case 'STOPPING':
    case 'SUSPENDING':
      return 'stopping';
    case 'STOPPED':
    case 'TERMINATED':
    case 'SUSPENDED':
      return 'stopped';
    default:
      return 'unknown';
  }
}

export class GceFleet {
  readonly cfg: FleetConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly metadataBase: string;
  private readonly apiBase: string;
  private readonly log: (msg: string) => void;
  private token?: { value: string; expiresAt: number };
  private projectId?: string;
  private lastStatus: GceStatus | 'UNKNOWN' = 'UNKNOWN';
  private lastStatusAt = 0;
  private lastStartAt = 0;
  private lastStopAt = 0;
  private lastActivityAt: number;
  private stopping = false;
  private lastError?: string;

  constructor(cfg: FleetConfig, deps: FleetDeps = {}) {
    this.cfg = cfg;
    this.fetchImpl = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.metadataBase = (deps.metadataBase ?? 'http://169.254.169.254/computeMetadata/v1').replace(/\/$/, '');
    this.apiBase = (deps.apiBase ?? 'https://compute.googleapis.com/compute/v1').replace(/\/$/, '');
    this.log = deps.log ?? ((m) => console.log(`[fleet ${cfg.region}] ${m}`));
    this.projectId = cfg.project;
    this.lastActivityAt = this.now();
  }

  get region(): string {
    return this.cfg.region;
  }

  /** Cached fleet state for meta/UI (no network). */
  get state(): FleetState {
    if (this.lastError && this.now() - this.lastStatusAt > 120_000) return 'error';
    if (this.stopping) return 'stopping';
    return mapGceStatus(this.lastStatus);
  }

  get error(): string | undefined {
    return this.lastError;
  }

  /** True while a stop has been requested and the VM has not reached TERMINATED yet. */
  isDraining(): boolean {
    return this.stopping;
  }

  noteActivity(): void {
    this.lastActivityAt = this.now();
  }

  private async metadata(path: string): Promise<string> {
    const res = await this.fetchImpl(`${this.metadataBase}/${path}`, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`metadata ${path} HTTP ${res.status}`);
    return res.text();
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const body = JSON.parse(await this.metadata('instance/service-accounts/default/token')) as {
      access_token: string;
      expires_in: number;
    };
    this.token = { value: body.access_token, expiresAt: this.now() + Math.max(60, body.expires_in) * 1000 };
    return this.token.value;
  }

  private async project(): Promise<string> {
    if (!this.projectId) this.projectId = (await this.metadata('project/project-id')).trim();
    return this.projectId;
  }

  private async instanceUrl(): Promise<string> {
    const project = await this.project();
    return `${this.apiBase}/projects/${encodeURIComponent(project)}/zones/${encodeURIComponent(this.cfg.zone)}/instances/${encodeURIComponent(this.cfg.instance)}`;
  }

  private async api(method: 'GET' | 'POST', suffix = ''): Promise<Record<string, unknown>> {
    const token = await this.accessToken();
    const res = await this.fetchImpl(`${await this.instanceUrl()}${suffix}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Compute API ${method} ${suffix || 'get'} HTTP ${res.status}: ${text.slice(0, 200)}`);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  /** Fresh instance status from the Compute API (cached for 3s). */
  async refresh(force = false): Promise<FleetState> {
    if (!force && this.now() - this.lastStatusAt < 3_000) return this.state;
    try {
      const data = await this.api('GET', '?fields=status');
      this.lastStatus = (String(data.status || 'UNKNOWN') as GceStatus) ?? 'UNKNOWN';
      this.lastStatusAt = this.now();
      this.lastError = undefined;
      if (this.stopping && (this.lastStatus === 'TERMINATED' || this.lastStatus === 'STOPPED')) {
        this.stopping = false;
      }
      if (this.stopping && this.lastStatus === 'RUNNING' && this.now() - this.lastStopAt > 180_000) {
        // Stop request was lost; allow the idle loop to try again.
        this.stopping = false;
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.lastStatusAt = this.now();
      this.log(`status check failed: ${this.lastError}`);
    }
    return this.state;
  }

  /**
   * Make sure the VM is (being) started. Never throws: returns what the UI should tell the user.
   */
  async prepare(): Promise<FleetPrepareResult> {
    this.noteActivity();
    const state = await this.refresh(true);
    const warm = this.cfg.warmupSeconds;
    if (state === 'error' || (this.lastError && state === 'unknown')) {
      return {
        state: 'error',
        retryAfterSeconds: 10,
        message: `Couldn't reach the ${this.cfg.region.toUpperCase()} probe VM controller (${this.lastError ?? 'unknown error'}). Retrying…`,
      };
    }
    if (state === 'stopping') {
      return {
        state,
        retryAfterSeconds: 5,
        message: `The ${this.cfg.region.toUpperCase()} probe was going to sleep. Waking it up…`,
      };
    }
    if (state === 'stopped') {
      try {
        await this.api('POST', '/start');
        this.lastStartAt = this.now();
        this.lastStatus = 'STAGING';
        this.log('start requested');
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.log(`start failed: ${this.lastError}`);
        return { state: 'error', retryAfterSeconds: 10, message: `Couldn't start the probe VM: ${this.lastError}` };
      }
      return {
        state: 'starting',
        retryAfterSeconds: 5,
        message: `Starting the ${this.cfg.region.toUpperCase()} probe (about ${warm}s)…`,
      };
    }
    if (state === 'starting') {
      return {
        state,
        retryAfterSeconds: 5,
        message: `The ${this.cfg.region.toUpperCase()} probe VM is booting…`,
      };
    }
    // RUNNING but the probe has not registered yet (container starting / Chromium warming up).
    const since = this.lastStartAt ? Math.round((this.now() - this.lastStartAt) / 1000) : 0;
    return {
      state: 'running',
      retryAfterSeconds: 3,
      message: `The ${this.cfg.region.toUpperCase()} probe VM is up${since ? ` (${since}s)` : ''}; connecting its browsers…`,
    };
  }

  /**
   * Called periodically. Stops the VM once nothing has used the region for idleStopMinutes.
   * `regionBusy` = queued/running jobs exist for this region.
   */
  async idleTick(db: Db): Promise<void> {
    const busy = regionBusy(db, this.cfg.region);
    if (busy) {
      this.noteActivity();
      return;
    }
    const state = await this.refresh();
    if (state !== 'running') return;
    const idleMs = this.now() - Math.max(this.lastActivityAt, this.lastStartAt);
    if (idleMs < this.cfg.idleStopMinutes * 60_000) return;
    if (this.stopping) return;
    this.stopping = true;
    this.lastStopAt = this.now();
    // Take the region's probes out of rotation before the VM goes down so no new job lands on them.
    db.prepare("UPDATE probes SET status = 'offline' WHERE region = ? AND status = 'active'").run(this.cfg.region);
    try {
      await this.api('POST', '/stop');
      this.lastStatus = 'STOPPING';
      this.log(`idle for ${Math.round(idleMs / 60_000)} min; stop requested`);
    } catch (err) {
      this.stopping = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.log(`stop failed: ${this.lastError}`);
    }
  }
}

export function regionBusy(db: Db, region: string): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM jobs WHERE region = ? AND status IN ('queued','running')")
    .get(region) as { c: number };
  return row.c > 0;
}

export function fleetFromEnv(env: NodeJS.ProcessEnv = process.env): FleetConfig | undefined {
  const instance = env.FLEET_EU_GCE_INSTANCE?.trim();
  const zone = env.FLEET_EU_GCE_ZONE?.trim();
  if (!instance || !zone) return undefined;
  const idle = Number(env.FLEET_IDLE_STOP_MINUTES);
  const warm = Number(env.FLEET_WARMUP_SECONDS);
  return {
    region: (env.FLEET_EU_REGION || 'eu').trim().toLowerCase(),
    project: env.FLEET_GCE_PROJECT?.trim() || env.GCP_PROJECT_ID?.trim() || undefined,
    zone,
    instance,
    idleStopMinutes: Number.isFinite(idle) && idle >= 2 ? Math.min(720, Math.trunc(idle)) : 20,
    warmupSeconds: Number.isFinite(warm) && warm > 0 ? Math.min(600, Math.trunc(warm)) : 75,
  };
}
