import { credits,reserveCredit,sandboxConfig } from './billing.js';
import { parseResult, progressSchema } from './contracts.js';
import { percentile } from '../core/stats.js';
import { BRAND } from '../core/brand.js';
import { formatPercent, hostnameOf, isPreviewHost, newId, originOf, randomToken, sha256Hex, shareSlug } from '../core/format.js';
import { PLANS, PROFILE_DEFAULTS, ProfileError, planByName, resolveProfile } from '../core/profiles.js';
import { buildReport } from '../core/report.js';
import type {
  CreateTestInput,
  DomainPublic,
  JobProgressPayload,
  JobSpec,
  MetaResponse,
  ProfileName,
  QuickPresetName,
  QuickPresetPublic,
  RawRunData,
  RunDetailResponse,
  RunProgress,
  RunStatus,
  TestMode,
  TestRunPublic,
  Verdict,
  Visibility,
} from '../core/types.js';
import { isOwnerUser, probeSecret } from './auth.js';
import type { Config } from './config.js';
import type { Db, DomainRow, JobRow, ProbeRow, RunRow, UserRow } from './db.js';
import type { GceFleet } from './fleet.js';
import {
  buildDomainInstructions,
  previewEligible,
  SafetyError,
  validateRedirectChain,
  validateTarget,
  verifyDomain,
} from './safety.js';

export class SchedulerError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;
  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'SchedulerError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface SchedulerContext {
  db: Db;
  config: Config;
  onDemoReset?: () => void;
  /** On-demand probe VM for a region (one-click presets wake it, idle loop stops it). */
  fleet?: GceFleet;
}

const ACTIVE_STATUSES: RunStatus[] = ['queued', 'running', 'aggregating'];

export function nowIso(ms: number | null | undefined): string | undefined {
  return ms ? new Date(ms).toISOString() : undefined;
}

export function toRunPublic(row: RunRow): TestRunPublic {
  let progress: RunProgress | null = null;
  if (row.progress_json) {
    try {
      progress = JSON.parse(row.progress_json) as RunProgress;
    } catch {
      progress = null;
    }
  }
  return {
    id: row.id,
    slug: row.slug,
    url: row.url,
    host: row.host,
    label: row.label ?? undefined,
    profile: row.profile as ProfileName,
    mode: row.mode as TestRunPublic['mode'],
    status: row.status as RunStatus,
    verdict: (row.verdict as Verdict | null) ?? undefined,
    deadlineAt: nowIso(row.deadline_at),
    visibility: row.visibility==='public' && (row.is_demo || (row.share_until ?? 0)>Date.now()) ? 'public' : 'private',
    isDemo: !!row.is_demo,
    sandbox: !!row.sandbox,
    createdAt: new Date(row.created_at).toISOString(),
    startedAt: nowIso(row.started_at),
    finishedAt: nowIso(row.finished_at),
    progress,
    reportUrl: row.report_json ? `/r/${row.slug}` : undefined,
    abortReason: row.abort_reason ?? undefined,
    error: row.error ?? undefined,
  };
}

export function toDomainPublic(row: DomainRow): DomainPublic {
  return {
    id: row.id,
    hostname: row.hostname,
    origin: row.origin,
    verified: !!row.verified,
    verifiedAt: nowIso(row.verified_at),
    method: row.method ?? undefined,
    token: row.token,
    instructions: buildDomainInstructions(row.hostname, row.token),
    lastCheckedAt: nowIso(row.last_checked_at),
  };
}

export function activeProbes(ctx: SchedulerContext): ProbeRow[] {
  const cutoff = Date.now() - ctx.config.probeStaleMs;
  return ctx.db.prepare(`SELECT * FROM probes p WHERE status='active' AND last_seen_at>=?
    AND (?=0 OR (attested=1 AND canary_at>=?))
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.probe_id=p.id AND j.status IN ('queued','running'))
    ORDER BY created_at ASC`).all(cutoff, Number(ctx.config.isProd),Date.now()-600000) as unknown as ProbeRow[];
}

function probeCapacity(p: ProbeRow): number {
  return Math.max(1, p.max_browsers || 40);
}

/** Live status of a one-click preset (used by /api/meta and the quick-test endpoint). */
export function presetStatus(ctx: SchedulerContext, name: QuickPresetName = 'eu50'): QuickPresetPublic {
  const cfg = ctx.config.eu50;
  const probes = activeProbes(ctx).filter((p) => p.region === cfg.region);
  const capacity = probes.reduce((sum, p) => sum + probeCapacity(p), 0);
  const ready = probes.length > 0 && capacity >= cfg.visitors;
  const fleet = ctx.fleet && ctx.fleet.region === cfg.region ? ctx.fleet : undefined;
  const available = ready;
  let reason: string | undefined;
  if (!available) {
    reason = probes.length
      ? `The ${cfg.region.toUpperCase()} probes can run ${capacity} browsers at once; this preset needs ${cfg.visitors}.`
      : `No ${cfg.region.toUpperCase()} probe is online.`;
  }
  return {
    name,
    label: cfg.label || `${cfg.visitors} EU visitors`,
    region: cfg.region,
    visitors: cfg.visitors, rampSeconds:cfg.rampSeconds, holdSeconds:cfg.holdSeconds,
    available,
    ready,
    fleet: fleet?.state ?? 'none',
    warmupSeconds: fleet?.cfg.warmupSeconds ?? 0,
    reason,
  };
}

function visiblePresets(ctx: SchedulerContext, byRegion: Map<string, unknown>): QuickPresetPublic[] {
  const eu = presetStatus(ctx, 'eu50');
  return eu.available || eu.fleet !== 'none' || byRegion.has(eu.region) ? [eu] : [];
}

export function getMeta(ctx: SchedulerContext): MetaResponse {
  const probes = activeProbes(ctx);
  const byRegion = new Map<string, { region: string; probes: number; ipv4?: string }>();
  for (const p of probes) {
    const cur = byRegion.get(p.region) ?? { region: p.region, probes: 0 };
    cur.probes++;

    byRegion.set(p.region, cur);
  }
  const regions = [...byRegion.values()].sort((a, b) => a.region.localeCompare(b.region));
  const defaults = PROFILE_DEFAULTS.launch;
  const slots = (r:string) => probes.filter(p=>p.region===r).reduce((n,p)=>n+probeCapacity(p),0);
  const region = regions.find(r=>r.region===ctx.config.probeRegion)?.region ??
    [...regions].sort((a,b)=>slots(b.region)-slots(a.region))[0]?.region;

  return {
    brand: {
      name: BRAND.name,
      tagline: BRAND.tagline,
      description: BRAND.description,
      version: BRAND.version,
      repo: BRAND.repo,
      domain: ctx.config.publicUrl,
    },
    regions,
    plans: PLANS,
    defaults: {
      visitors: defaults.visitors,
      rampSeconds: defaults.rampSeconds,
      holdSeconds: defaults.holdSeconds,
      mobileShare: 0.3,
      coldCohort: 5,
    },
    auth: {
      devAuth: ctx.config.devAuth,
      github: ctx.config.github.enabled,
      privateMode: ctx.config.privateMode,
      devAuthCodeRequired: !!ctx.config.devAuthCode,
    },
    demo: {
      enabled: ctx.config.demoEnabled && probes.some(p=>probeCapacity(p)>=ctx.config.demoVisitors),
      visitors: ctx.config.demoVisitors,
      holdSeconds: ctx.config.demoHoldSeconds,
      url: ctx.config.demoEnabled ? `${ctx.config.publicUrl}/demo-site/` : undefined,
    },
    quickTest: {
      enabled: (!!region && slots(region) >= ctx.config.quickVisitors) || presetStatus(ctx).ready,
      region, capacity: region ? slots(region) : 0,
      requireDomainVerification: ctx.config.requireDomainVerification,
      allowAnonymous: false,
      visitors: ctx.config.quickVisitors,
      holdSeconds: ctx.config.quickHoldSeconds,
      rampSeconds: ctx.config.quickRampSeconds,
      presets: visiblePresets(ctx, byRegion),
    },
    limits: { maxVisitorsGlobal: 1000, maxBodyBytes: 8 * 1024 * 1024 },
  };
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

export function listDomains(ctx: SchedulerContext, userId: string): DomainRow[] {
  return ctx.db.prepare('SELECT * FROM domains WHERE user_id = ? ORDER BY created_at DESC').all(userId) as unknown as DomainRow[];
}

export function addDomain(ctx: SchedulerContext, userId: string, input: { url?: string; hostname?: string }): DomainRow {
  let hostname: string;
  let origin: string;
  if (input.url) {
    let target: URL;
    try {
      const raw = input.url.trim();
      const defaultScheme = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(raw) ? 'http://' : 'https://';
      target = new URL(raw.includes('://') ? raw : `${defaultScheme}${raw}`);
    } catch {
      throw new SchedulerError('INVALID_URL', 'Enter a valid URL like https://yoursite.com');
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      throw new SchedulerError('INVALID_URL', 'Only http and https URLs are supported.');
    }
    hostname = target.hostname.toLowerCase().replace(/\.$/, '');
    origin = target.origin;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) {
      throw new SchedulerError('INVALID_HOSTNAME', 'Use a domain name, not an IP address.');
    }
  } else if (input.hostname) {
    try {
      hostname = new URL(input.hostname.includes('://') ? input.hostname : `https://${input.hostname}`).hostname
        .toLowerCase()
        .replace(/\.$/, '');
    } catch {
      throw new SchedulerError('INVALID_HOSTNAME', 'Enter a valid domain like yoursite.com');
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) {
      throw new SchedulerError('INVALID_HOSTNAME', 'Use a domain name, not an IP address.');
    }
    const loopback = hostname === 'localhost' || hostname.endsWith('.localhost');
    origin = loopback && ctx.config.allowPrivateTargets ? `http://${hostname}:${ctx.config.port}` : `https://${hostname}`;
  } else {
    throw new SchedulerError('INVALID_INPUT', 'Provide a URL or hostname.');
  }
  if (!/^[a-z0-9.-]+$/.test(hostname) || hostname.includes('..') || hostname.startsWith('.') || hostname.endsWith('.')) {
    throw new SchedulerError('INVALID_HOSTNAME', 'Enter a valid domain like yoursite.com');
  }
  const existing = ctx.db
    .prepare('SELECT * FROM domains WHERE user_id = ? AND hostname = ?')
    .get(userId, hostname) as unknown as DomainRow | undefined;
  if (existing && existing.origin !== origin) throw new SchedulerError('ORIGIN_CONFLICT', 'Remove the old origin and verify the new one first.',409);
  if (existing) return existing;
  const id = newId('dom');
  const token = `lpv_${randomToken(24)}`;
  const now = Date.now();
  ctx.db
    .prepare('INSERT INTO domains(id, user_id, hostname, origin, token, verified, created_at) VALUES (?,?,?,?,?,0,?)')
    .run(id, userId, hostname, origin, token, now);
  return ctx.db.prepare('SELECT * FROM domains WHERE id = ?').get(id) as unknown as DomainRow;
}

export async function verifyAndUpdateDomain(
  ctx: SchedulerContext,
  domain: DomainRow,
  policy?: {
    allowPrivateTargets?: boolean;
    /** Explicit user-triggered verification only: allow a dev shortcut for loopback hosts. */
    allowDevShortcut?: boolean;
  },
): Promise<DomainRow> {
  const allowPrivate = policy?.allowPrivateTargets ?? ctx.config.allowPrivateTargets;
  let result;
  try {
    result = await verifyDomain(domain, { allowPrivateTargets: allowPrivate });
  } catch (err) {
    result = { verified: false, detail: err instanceof Error ? err.message : 'Verification check failed' };
  }
  // Dev/self-host convenience: localhost has no public DNS, so an explicit "Check verification"
  // click on a loopback host succeeds. Dispatch re-checks still go through the real helper
  // (well-known/meta), so adding a domain alone never unlocks a run.
  if (
    !result.verified &&
    policy?.allowDevShortcut &&
    ctx.config.allowPrivateTargets &&
    (domain.hostname === 'localhost' || domain.hostname.endsWith('.localhost'))
  ) {
    result = { verified: true, method: 'dev-local', detail: 'Loopback host verified via dev shortcut' };
  }
  const now = Date.now();
  if (result.verified) {
    ctx.db
      .prepare('UPDATE domains SET verified = 1, verified_at = COALESCE(verified_at, ?), method = ?, last_checked_at = ? WHERE id = ?')
      .run(now, result.method ?? null, now, domain.id);
  } else {
    ctx.db.prepare('UPDATE domains SET verified = 0, method = NULL, last_checked_at = ? WHERE id = ?').run(now, domain.id);
  }
  return ctx.db.prepare('SELECT * FROM domains WHERE id = ?').get(domain.id) as unknown as DomainRow;
}

export async function verifyDomainById(ctx: SchedulerContext, userId: string, domainId: string): Promise<DomainRow> {
  const row = ctx.db
    .prepare('SELECT * FROM domains WHERE id = ? AND user_id = ?')
    .get(domainId, userId) as unknown as DomainRow | undefined;
  if (!row) throw new SchedulerError('NOT_FOUND', 'Domain not found.', 404);
  return verifyAndUpdateDomain(ctx, row, { allowDevShortcut: true });
}

export function deleteDomain(ctx: SchedulerContext, userId: string, domainId: string): void {
  ctx.db.prepare('DELETE FROM domains WHERE id = ? AND user_id = ?').run(domainId, userId);
}

// ---------------------------------------------------------------------------
// Run creation
// ---------------------------------------------------------------------------

function monthStart(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function parseVisitors(value: unknown, fallback: number): number {
  const n = Number(value);
  if (value == null || value === '') return fallback;
  if (!Number.isFinite(n)) throw new SchedulerError('INVALID_INPUT', 'Visitors must be a number.');
  return Math.round(n);
}

function parseSeconds(value: unknown, fallback: number, field: string): number {
  const n = Number(value);
  if (value == null || value === '') return fallback;
  if (!Number.isFinite(n)) throw new SchedulerError('INVALID_INPUT', `${field} must be a number of seconds.`);
  return Math.round(n);
}

function orderProbesRoundRobin(probes: ProbeRow[], regionLabels: string[]): ProbeRow[] {
  const byRegion = new Map<string, ProbeRow[]>();
  for (const r of regionLabels) byRegion.set(r, []);
  for (const p of probes) {
    const bucket = byRegion.get(p.region);
    if (bucket) bucket.push(p);
    else byRegion.set(p.region, [p]);
  }
  const ordered: ProbeRow[] = [];
  let added = true;
  let depth = 0;
  while (added) {
    added = false;
    for (const list of byRegion.values()) {
      if (depth < list.length) {
        ordered.push(list[depth]!);
        added = true;
      }
    }
    depth++;
  }
  return ordered;
}

export interface CreateRunOptions {
  ctx: SchedulerContext;
  user: UserRow | null;
  input: CreateTestInput;
  demo?: boolean;
  /** URL-only instant test mode: ignores manual knobs and uses fast server defaults. */
  quick?: boolean;
  /** One-click server-defined preset (implies quick): fixed region, visitor count and single page view each. */
  preset?: QuickPresetName;
  intent?: string;
  clientIp?: string;
}

export interface CreateRunResult {
  run: TestRunPublic;
  row: RunRow;
  warnings: string[];
}

function checkIntent(ctx: SchedulerContext, uid: string, key: string, fingerprint: string): CreateRunResult | undefined {
  const prior = ctx.db.prepare('SELECT * FROM intents WHERE user_id=? AND intent=?').get(uid,key);
  if (!prior) return;
  if (prior.cancelled || prior.fingerprint!==fingerprint) throw new SchedulerError('INTENT_CONFLICT','Intent cancelled or already used for a different request.',409);
  const row = getRunById(ctx,String(prior.run_id));
  if (!row) throw new SchedulerError('INTENT_GONE','This intent was already used.',410);
  return {row,run:toRunPublic(row),warnings:[]};
}

function isLocalFixture(config:Config, url:string) {
  return !config.isProd && config.allowPrivateTargets && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
}

export function quota(ctx:SchedulerContext, key:string, max:number, windowMs:number) {
  if (windowMs<=0) return {allowed:true,retryAfterMs:0};
  const now=Date.now();
  const id=sha256Hex(key);
  ctx.db.prepare('DELETE FROM limits WHERE expires_at<=?').run(now);
  const row=ctx.db.prepare(`INSERT INTO limits(digest,count,expires_at)
    SELECT ?,1,? WHERE (SELECT COUNT(*) FROM limits)<50000 OR EXISTS(SELECT 1 FROM limits WHERE digest=?)
    ON CONFLICT(digest) DO UPDATE SET count=min(count+1,?)
    RETURNING count,expires_at`).get(id,now+windowMs,id,max+1);
  return {allowed:!!row && Number(row.count)<=max,retryAfterMs:row?Number(row.expires_at)-now:windowMs};
}

export async function createRun(opts: CreateRunOptions): Promise<CreateRunResult> {
  const { ctx, user, input, demo } = opts;
  const { db, config } = ctx;
  const now = Date.now();
  const preset = opts.preset === 'eu50' ? config.eu50 : undefined;
  if (opts.preset && !preset) throw new SchedulerError('INVALID_INPUT', 'Unknown preset.');
  const quick = !!opts.quick || !!preset;

  if (!input || typeof input.url !== 'string' || !input.url.trim()) {
    throw new SchedulerError('INVALID_INPUT', 'A URL is required.');
  }
  if (!demo && !user) throw new SchedulerError('UNAUTHORIZED','Sign in before running a test.',401);
  const fingerprint=sha256Hex(JSON.stringify([input,quick,opts.preset]));
  if (user && opts.intent) {
    const prior=checkIntent(ctx,user.id,opts.intent,fingerprint);
    if (prior) return prior;
  }
  if (config.isProd && !config.privateMode && !demo && !config.requireDomainVerification) throw new SchedulerError('CONFIG','Ownership verification required.',503);
  if (!demo && !quota(ctx,'submission:'+user!.id,30,60000).allowed)
    throw new SchedulerError('RATE_LIMITED','Too many requests.',429);
  if (!demo && (input.url.includes('?') || input.url.includes('#') || input.url.length>2048))
    throw new SchedulerError('PRIVATE_URL','Remove query parameters and fragments before running a test.');
  if (!demo && input.visibility==='public') throw new SchedulerError('PRIVATE_FIRST','Publish a summary after reviewing the private report.');
  const probes = activeProbes(ctx);
  if (!probes.length && !preset) {
    throw new SchedulerError(
      'NO_PROBES',
      'No probes are online yet. Start the server with its embedded probe or connect a remote probe, then try again.',
      503,
    );
  }

  const basePlan = user ? planByName(user.plan as 'free' | 'pro' | 'agency') : planByName('pro');
  const plan = basePlan;
  if (preset && (preset.visitors>plan.maxVisitors || preset.holdSeconds>plan.maxHoldSeconds || preset.rampSeconds>plan.maxRampSeconds))
    throw new SchedulerError('PLAN_REQUIRED','This preset exceeds your current plan.',403);
  if(config.isProd && !demo && opts.intent===undefined)
    throw new SchedulerError('INVALID_INTENT','Provide a unique Idempotency-Key.',400);
  const profileName: ProfileName = quick ? 'launch' : ((input.profile ?? 'launch') as ProfileName);
  if (!['launch', 'scale', 'crowd'].includes(profileName)) {
    throw new SchedulerError('INVALID_INPUT', 'Unknown test profile.');
  }

  // Demo bypasses ownership, quotas and regions.
  if (demo) {
    if (!config.demoEnabled) throw new SchedulerError('DEMO_DISABLED', 'Demo runs are disabled on this instance.', 404);
    const activeDemo = db
      .prepare("SELECT COUNT(*) AS c FROM runs WHERE is_demo = 1 AND status IN ('queued','running','aggregating')")
      .get() as { c: number };
    if (activeDemo.c >= config.demoMaxConcurrent) {
      throw new SchedulerError('DEMO_BUSY', 'The demo is busy right now. Try again in a few seconds.', 429);
    }
    const requestedDemo=parseVisitors(input.visitors,config.demoVisitors);
    if(config.isProd && (requestedDemo>config.demoVisitors || (input.holdSeconds??0)>config.demoHoldSeconds || (input.rampSeconds??0)>30))
      throw new SchedulerError('DEMO_LIMIT','Choose a workload within the advertised demonstration limits.');
    const regionProbes=probes.filter(p=>probeCapacity(p)>=requestedDemo);
    if(!regionProbes.length) throw new SchedulerError('CAPACITY','No worker can fit this demonstration.',503);
    // The demo target is served by this instance (often via localhost), so prefer the embedded probe's region.
    const homeRegion = regionProbes.some((p) => p.region === config.probeRegion)
      ? config.probeRegion
      : regionProbes[0]!.region;
    const firstRegion = input.regions && input.regions[0] ? String(input.regions[0]).toLowerCase() : homeRegion;
    const selected = regionProbes.filter((p) => p.region === firstRegion);
    if (!selected.length) selected.push(...regionProbes.filter((p) => p.region === homeRegion));
    const demoUrl = config.demoTargetUrl || `${config.publicUrl}/demo-site/`;
    if (new URL(demoUrl).pathname!=='/demo-site/' || (!isLocalFixture(config,demoUrl) && new URL(demoUrl).origin !== new URL(config.publicUrl).origin))
      throw new SchedulerError('DEMO_SCOPE','Demo target must be the built-in fixture.');
    const target = await validateTarget(demoUrl, { allowPrivateTargets: !config.isProd });
    const resolved = resolveProfile(
      'launch',
      {
        visitors: parseVisitors(input.visitors, config.demoVisitors),
        holdSeconds: parseSeconds(input.holdSeconds, config.demoHoldSeconds, 'Hold time'),
        rampSeconds: parseSeconds(input.rampSeconds, 8, 'Ramp'),
        ipMode: config.demoIpMode,
        demo: true,
      },
      plan,
    );
    const profile = resolved.profile;
    // Demo always uses a single probe/region to keep it predictable.
    return persistRun({
      ctx,
      user: null,
      plan,
      exemptMonthlyQuota: true,
      input,
      profile,
      target,
      probes: [selected[0]!],
      isDemo: true,
      sandbox: false,
      visibility: config.privateMode ? 'private' : 'public',
      regionLabels: [selected[0]!.region],
      warnings: [],
      label: 'Demo site',
      onBeforeJobs: () => ctx.onDemoReset?.(),
    });
  }

  if (!user) throw new SchedulerError('UNAUTHORIZED','Sign in first.',401);
  const hasCredit=()=>!!sandboxConfig() && plan.name==='free' && credits(db,user.id)>0;
  const exemptMonthlyQuota = !user || (config.privateMode && isOwnerUser(config, user));

  // Fast pre-flight quota checks (re-verified atomically inside persistRun).
  if (user) {
    const activeUserRuns = db
      .prepare("SELECT COUNT(*) AS c FROM runs WHERE user_id = ? AND status IN ('queued','running','aggregating')")
      .get(user.id) as { c: number };
    const activeUserLimit = plan.name === 'free' ? 1 : 3;
    if (activeUserRuns.c >= activeUserLimit) {
      throw new SchedulerError(
        'ACTIVE_RUN',
        'You already have an active test. Wait for it to finish or abort it before starting another.',
        409,
      );
    }
    if (!exemptMonthlyQuota) {
      const usedThisMonth = db
        .prepare('SELECT COUNT(*) AS c FROM usage_ledger WHERE user_id = ? AND state != \'refunded\' AND created_at >= ?')
        .get(user.id, monthStart(now)) as { c: number };
      if (usedThisMonth.c >= plan.maxTestsPerMonth && !hasCredit()) {
        throw new SchedulerError(
          'QUOTA',
          `You've used all ${plan.maxTestsPerMonth} tests included in the ${plan.label} plan this month. Upgrade to run more, or use the open-source CLI locally.`,
          429,
          { plan: plan.name, limit: plan.maxTestsPerMonth, used: usedThisMonth.c },
        );
      }
    }
  }
  const activeGlobal = db
    .prepare("SELECT COUNT(*) AS c FROM runs WHERE status IN ('queued','running','aggregating')")
    .get() as { c: number };
  if (activeGlobal.c >= config.maxActiveTests) {
    throw new SchedulerError('BUSY', 'The test queue is full right now. Try again in a minute.', 503);
  }

  // Validate target & redirect chain (always block private/loopback/metadata IPs on every hop).
  let target;
  try {
    target = await validateTarget(input.url, { allowPrivateTargets: config.allowPrivateTargets });
    if (!isLocalFixture(config,target.url) && (!config.isProd || config.probeLocal)) {
      throw new SchedulerError('ISOLATION_REQUIRED','Only local fixtures may run on a development or embedded worker.',403);
    }
  } catch (err) {
    if (err instanceof SafetyError) throw new SchedulerError(err.code, err.message, err.status);
    throw err;
  }
  const hostname = target.hostname;
  if (!quota(ctx,'target:'+hostname,20,60000).allowed)
    throw new SchedulerError('RATE_LIMITED','Too many tests for this target.',429);

  // Requested regions. The embedded (home) probe's region is preferred, then regions with more capacity.
  const capacityByRegion = new Map<string, number>();
  for (const p of probes) capacityByRegion.set(p.region, (capacityByRegion.get(p.region) ?? 0) + probeCapacity(p));
  const availableRegions = [...capacityByRegion.keys()].sort((a, b) => {
    if (a === config.probeRegion) return -1;
    if (b === config.probeRegion) return 1;
    return (capacityByRegion.get(b) ?? 0) - (capacityByRegion.get(a) ?? 0) || a.localeCompare(b);
  });
  let requested: string[];
  if (preset) {
    const cap = capacityByRegion.get(preset.region) ?? 0;
    if (!cap) {
      throw new SchedulerError(
        'PRESET_REGION_OFFLINE',
        `No ${preset.region.toUpperCase()} probe is online yet. ${ctx.fleet && ctx.fleet.region === preset.region ? 'It is being started — try again in a few seconds.' : 'Start an EU probe and try again.'}`,
        503,
        { region: preset.region },
      );
    }
    if (cap < preset.visitors) {
      throw new SchedulerError(
        'CAPACITY',
        `The ${preset.region.toUpperCase()} probes can run ${cap} browsers at once; this preset needs ${preset.visitors}.`,
        503,
        { capacity: cap, requested: preset.visitors },
      );
    }
    requested = [preset.region];
  } else if (quick) {
    requested = availableRegions.slice(0, 1);
  } else {
    requested = (input.regions ?? []).map((r) => String(r).toLowerCase()).filter(Boolean);
    if (!requested.length) requested = availableRegions.slice(0, Math.max(1, plan.maxRegions));
  }
  requested = [...new Set(requested)];
  if (requested.length > plan.maxRegions) {
    throw new SchedulerError(
      'REGION_LIMIT',
      `The ${plan.label} plan allows up to ${plan.maxRegions} region${plan.maxRegions === 1 ? '' : 's'} per test.`,
      403,
    );
  }
  const missing = requested.filter((r) => !availableRegions.includes(r));
  if (missing.length) {
    throw new SchedulerError(
      'REGION_UNAVAILABLE',
      `No probe is online in ${missing.join(', ')}. Available: ${availableRegions.join(', ') || 'none'}.`,
      400,
      { available: availableRegions },
    );
  }
  if (!requested.length) throw new SchedulerError('NO_PROBES', 'No probes are online.', 503);

  const sandbox = false;
  if (config.requireDomainVerification) {
    const row = db.prepare('SELECT * FROM domains WHERE user_id=? AND hostname=? AND origin=? AND verified=1')
      .get(user.id,hostname,target.origin) as unknown as DomainRow | undefined;
    if (!row || !(await verifyAndUpdateDomain(ctx,row))?.verified)
      throw new SchedulerError('DOMAIN_UNVERIFIED','Verify this exact origin under Domains before starting a test.',403,{hostname});
  }
  if (config.isProd) await validateRedirectChain(target.url,{allowPrivateTargets:false,sameSiteHost:config.requireDomainVerification ? hostname : undefined});

  if (sandbox) {
    // Sandbox always uses one region.
    requested = [requested[0]!];
  }

  if (opts.intent) {
    const prior=checkIntent(ctx,user.id,opts.intent,fingerprint);
    if (prior) return prior;
  }
  const matching = probes.filter((p) => requested.includes(p.region));
  const selected = orderProbesRoundRobin(matching, requested);
  if (!selected.length) throw new SchedulerError('NO_PROBES', 'No probes are online in the requested regions.', 503);

  const availableCap = selected.reduce((sumCap, p) => sumCap + Math.max(1, p.max_browsers || 40), 0);
  const useFastDefaults =
    !!quick || (input.visitors == null && input.holdSeconds == null && input.rampSeconds == null && !input.profile);

  // Resolve profile with plan + sandbox limits.
  let profile;
  let warnings: string[] = [];
  try {
    const ipModeInput =
      !quick && input.ipMode && ['auto', 'probe', 'ipv6', 'crowd'].includes(input.ipMode) ? input.ipMode : undefined;
    if (!quick && input.ipMode === 'byop') {
      throw new SchedulerError(
        'BYOP_HOSTED',
        'BYOP proxies are supported in the local CLI only.',
        400,
      );
    }
    if ((profileName === 'crowd' || ipModeInput === 'crowd') && !plan.allowCrowd) {
      throw new SchedulerError(
        'PLAN_REQUIRED',
        'Crowd mode is unavailable for this account. Use a supported browser profile.',
        403,
      );
    }
    if (!plan.allowCustomIpMode && ipModeInput && ipModeInput !== 'auto') {
      throw new SchedulerError('PLAN_REQUIRED', 'Custom IP modes are unavailable for this account.', 403);
    }
    const defaultVisitors = preset
      ? preset.visitors
      : useFastDefaults
        ? config.quickVisitors
        : PROFILE_DEFAULTS[profileName].visitors;
    const defaultHold = preset
      ? preset.holdSeconds
      : useFastDefaults
        ? config.quickHoldSeconds
        : PROFILE_DEFAULTS[profileName].holdSeconds;
    const defaultRamp = preset
      ? preset.rampSeconds
      : useFastDefaults
        ? config.quickRampSeconds
        : PROFILE_DEFAULTS[profileName].rampSeconds;

    const resolved = resolveProfile(
      profileName,
      {
        visitors: quick ? defaultVisitors : parseVisitors(input.visitors, defaultVisitors),
        rampSeconds: quick
          ? defaultRamp
          : input.rampSeconds != null
            ? parseSeconds(input.rampSeconds, defaultRamp, 'Ramp')
            : useFastDefaults
              ? defaultRamp
              : undefined,
        holdSeconds: quick
          ? defaultHold
          : input.holdSeconds != null
            ? parseSeconds(input.holdSeconds, defaultHold, 'Hold time')
            : useFastDefaults
              ? defaultHold
              : undefined,
        mobileShare:
          !quick && input.mobileShare != null && Number.isFinite(Number(input.mobileShare))
            ? Math.min(1, Math.max(0, Number(input.mobileShare)))
            : undefined,
        ipMode: profileName === 'crowd' ? 'crowd' : ipModeInput,
        sandbox,
        maxSessionsPerVisitor: preset ? 1 : undefined,
        retryTransient: preset ? true : undefined,
      },
      plan,
    );
    profile = resolved.profile;
    if (profile.visitors !== (quick ? defaultVisitors : input.visitors ?? defaultVisitors) ||
        (input.holdSeconds!==undefined && input.holdSeconds!==profile.holdSeconds) ||
        (input.rampSeconds!==undefined && input.rampSeconds!==profile.rampSeconds))
      throw new SchedulerError('PLAN_REQUIRED','Requested workload is outside supported plan limits.',403);
    warnings = resolved.warnings;
  } catch (err) {
    if (err instanceof ProfileError) throw new SchedulerError('PLAN_REQUIRED', err.message, 403);
    throw err;
  }

  const visibility: Visibility = 'private';
  return persistRun({
    ctx, user, plan, intent:opts.intent, fingerprint,
    exemptMonthlyQuota,
    input: quick ? { url: input.url, profile: 'launch' } : input,
    profile,
    target,
    probes: selected,
    isDemo: false,
    sandbox,
    visibility,
    regionLabels: requested,
    warnings,
    label: preset ? preset.label || `${preset.visitors} EU visitors` : undefined,
  });
}

interface PersistArgs {
  intent?: string;
  fingerprint?: string;
  ctx: SchedulerContext;
  user: UserRow | null;
  plan: ReturnType<typeof planByName>;
  exemptMonthlyQuota: boolean;
  input: CreateTestInput;
  profile: ReturnType<typeof resolveProfile>['profile'];
  target: Awaited<ReturnType<typeof validateTarget>>;
  probes: ProbeRow[];
  isDemo: boolean;
  sandbox: boolean;
  visibility: Visibility;
  regionLabels: string[];
  warnings: string[];
  label?: string;
  onBeforeJobs?: () => void;
}

function computeRunDeadline(
  now: number,
  profile: ReturnType<typeof resolveProfile>['profile'],
  graceMs: number,
): number {
  return (
    now +
    (profile.rampSeconds + profile.holdSeconds + profile.downSeconds + 25) * 1000 +
    profile.sessionTimeoutMs +
    graceMs
  );
}

function persistRun(args: PersistArgs): CreateRunResult {
  const {
    ctx,
    user,
    plan,
    exemptMonthlyQuota,
    input,
    profile,
    target,
    probes,
    isDemo,
    sandbox,
    visibility,
    regionLabels,
    warnings,
  } = args;
  const { db, config } = ctx;
  const now = Date.now();

  // Trim probes to the number of total visitors so nobody gets an empty job, preserving round-robin region order.
  let selected = [...probes];
  const maxProbesNeeded = Math.max(1, profile.browserVisitors + profile.protocolVisitors);
  if (selected.length > maxProbesNeeded) selected = selected.slice(0, maxProbesNeeded);
  if (profile.browserVisitors > 0 && profile.protocolVisitors === 0 && selected.length > profile.browserVisitors) {
    selected = selected.slice(0, profile.browserVisitors);
  }

  const caps = selected.map((p) => Math.max(1, p.max_browsers || 40));
  const totalCap = caps.reduce((a, b) => a + b, 0);
  if (profile.browserVisitors > totalCap) {
    throw new SchedulerError(
      'CAPACITY',
      `The online probes can handle about ${totalCap} concurrent browser visitors; you requested ${profile.browserVisitors}. Lower the visitor count, spread across more probes, or start a bigger probe.`,
      400,
      { capacity: totalCap, requested: profile.browserVisitors },
    );
  }
  const browserCounts = allocateWithCaps(profile.browserVisitors, caps);
  const protocolCounts = distribute(profile.protocolVisitors, selected.length);

  const runId = newId('run');
  const slug = shareSlug();
  const deadline = computeRunDeadline(now, profile, config.testDeadlineGraceMs);
  const label = input.label?.trim().slice(0, 80) || args.label || null;

  const jobSpecs: JobSpec[] = [];
  const jobProbes: ProbeRow[] = [];
  let visitorStart = 0;
  let coldRemaining = profile.coldCohort;
  for (let i = 0; i < selected.length; i++) {
    const p = selected[i]!;
    const visitors = browserCounts[i] ?? 0;
    const protocolVisitors = protocolCounts[i] ?? 0;
    if (visitors === 0 && protocolVisitors === 0) continue;
    const coldSessions = Math.min(coldRemaining, visitors);
    coldRemaining -= coldSessions;
    const spec: JobSpec = {
      jobId: newId('job'),
      runId,
      targetUrl: target.url,
      profile,
      region: p.region,
      visitorStart,
      visitors,
      protocolVisitors,
      coldSessions,
      mobileShare: profile.mobileShare,
      ipMode: profile.ipMode,
      echoUrl: config.echoUrl || `${config.publicUrl}/api/ip`,
      egressSources: isDemo && config.demoEgressSources.length ? config.demoEgressSources : undefined,
      allowPrivateTargets: isLocalFixture(config,target.url) || (isDemo && !config.isProd && ['127.0.0.1','localhost','[::1]'].includes(new URL(target.url).hostname)),
      startAt: selected.length>1 ? now+15000 : undefined,
      allowCrossSiteRedirects: false,
      deadlineAt: deadline,
      abortPolicy: profile.abort,
    };
    jobSpecs.push(spec);
    jobProbes.push(p);
    visitorStart += visitors;
  }
  if (!jobSpecs.length) throw new SchedulerError('INVALID_INPUT', 'This test has no visitors to run.', 400);

  // Atomic transaction prevents concurrent request TOCTOU bypass of concurrency/monthly limits.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (user && args.intent) {
      const prior=checkIntent(ctx,user.id,args.intent,args.fingerprint!);
      if (prior) { db.exec('COMMIT'); return prior; }
    }
    const idle = new Set(activeProbes(ctx).map(p=>p.id));
    if (jobProbes.some(p=>!idle.has(p.id))) throw new SchedulerError('BUSY','Probe capacity is already reserved.',409);
    if (Number(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued','running','aggregating')").get()?.n)>=config.maxActiveTests)
      throw new SchedulerError('BUSY','The test queue is full.',503);
    if (user && db.prepare('SELECT plan FROM users WHERE id=?').get(user.id)?.plan!==plan.name)
      throw new SchedulerError('PLAN_CHANGED','Plan changed. Review and retry.',409);
    if (isDemo) {
      const activeDemo = db
        .prepare("SELECT COUNT(*) AS c FROM runs WHERE is_demo = 1 AND status IN ('queued','running','aggregating')")
        .get() as { c: number };
      if (activeDemo.c >= config.demoMaxConcurrent) {
        throw new SchedulerError('DEMO_BUSY', 'The demo is busy right now. Try again in a few seconds.', 429);
      }
    } else {
      if (user) {
        const activeUserRuns = db
          .prepare("SELECT COUNT(*) AS c FROM runs WHERE user_id = ? AND status IN ('queued','running','aggregating')")
          .get(user.id) as { c: number };
        const activeUserLimit = plan.name === 'free' ? 1 : 3;
        if (activeUserRuns.c >= activeUserLimit) {
          throw new SchedulerError(
            'ACTIVE_RUN',
            'You already have an active test. Wait for it to finish or abort it before starting another.',
            409,
          );
        }
        if (!exemptMonthlyQuota) {
          const usedThisMonth = db
            .prepare('SELECT COUNT(*) AS c FROM usage_ledger WHERE user_id = ? AND state != \'refunded\' AND created_at >= ?')
            .get(user.id, monthStart(now)) as { c: number };
          if (usedThisMonth.c >= plan.maxTestsPerMonth && plan.name==='free' && sandboxConfig() && credits(db,user.id)>0) {
            reserveCredit(db,user.id,runId);
          } else if (usedThisMonth.c >= plan.maxTestsPerMonth) {
            throw new SchedulerError(
              'QUOTA',
              `You've used all ${plan.maxTestsPerMonth} tests included in the ${plan.label} plan this month. Upgrade to run more, or use the open-source CLI locally.`,
              429,
              { plan: plan.name, limit: plan.maxTestsPerMonth, used: usedThisMonth.c },
            );
          }
        }
      }
      const activeGlobal = db
        .prepare("SELECT COUNT(*) AS c FROM runs WHERE status IN ('queued','running','aggregating')")
        .get() as { c: number };
      if (activeGlobal.c >= config.maxActiveTests) {
        throw new SchedulerError('BUSY', 'The test queue is full right now. Try again in a minute.', 503);
      }
      const activeForDomain = db
        .prepare("SELECT COUNT(*) AS c FROM runs WHERE host = ? AND status IN ('queued','running','aggregating')")
        .get(target.hostname) as { c: number };
      if (activeForDomain.c > 0) {
        throw new SchedulerError(
          'DOMAIN_ACTIVE',
          'A test is already running for this domain. Wait for it to finish.',
          409,
        );
      }
    }

    db.prepare(
      `INSERT INTO runs(id, user_id, slug, url, host, label, profile, mode, status, visibility, is_demo, sandbox, plan_json, regions_json, progress_history_json, warnings_json, created_at, deadline_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      runId,
      user?.id ?? null,
      slug,
      target.url,
      target.hostname,
      label,
      profile.name,
      profile.mode,
      'queued',
      visibility,
      isDemo ? 1 : 0,
      sandbox ? 1 : 0,
      JSON.stringify(profile),
      JSON.stringify(regionLabels),
      '[]',
      JSON.stringify(warnings),
      now,
      deadline,
    );
    if (user) {
      if (args.intent) db.prepare('INSERT INTO intents(user_id,intent,fingerprint,run_id,created_at) VALUES(?,?,?,?,?)')
        .run(user.id,args.intent,args.fingerprint!,runId,now);
      if (!exemptMonthlyQuota) db.prepare("INSERT INTO usage_ledger VALUES(?,?,?,'reserved')").run(runId,user.id,now);
    }
    for (let i = 0; i < jobSpecs.length; i++) {
      const spec = jobSpecs[i]!;
      const probe = jobProbes[i]!;
      db.prepare(
        'INSERT INTO jobs(id, run_id, probe_id, region, status, job_json, created_at, lease_expires_at) VALUES (?,?,?,?,?,?,?,NULL)',
      ).run(spec.jobId, runId, probe.id, spec.region, 'queued', JSON.stringify(spec), now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  args.onBeforeJobs?.();
  const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
  return { run: toRunPublic(row), row, warnings };
}

/** Allocate `total` items across buckets, never exceeding `caps[i]`; balances while respecting caps. */
function allocateWithCaps(total: number, caps: number[]): number[] {
  const out = caps.map(() => 0);
  if (total <= 0 || !caps.length) return out;
  let remaining = total;
  let active = caps.map((_, i) => i).filter((i) => caps[i]! > 0);
  while (remaining > 0 && active.length) {
    const share = Math.ceil(remaining / active.length);
    let progressed = false;
    for (const i of active) {
      const add = Math.min(share, caps[i]! - out[i]!, remaining);
      if (add > 0) {
        out[i]! += add;
        remaining -= add;
        progressed = true;
      }
      if (remaining <= 0) break;
    }
    active = active.filter((i) => out[i]! < caps[i]!);
    if (!progressed) break;
  }
  return out;
}

function distribute(total: number, buckets: number): number[] {
  if (buckets <= 0) return [];
  const base = Math.floor(total / buckets);
  const rem = total % buckets;
  return Array.from({ length: buckets }, (_, i) => base + (i < rem ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Probe protocol
// ---------------------------------------------------------------------------

function jobLeaseMs(config: Config): number {
  return Math.max(30_000, config.probeStaleMs);
}

export function registerProbe(
  ctx: SchedulerContext,
  input: {
    name?: string;
    region?: string;
    ipv4?: string;
    ipv6Prefix?: string;
    egressSources?: string[];
    maxBrowsers?: number;
    version?: string;
    canary?: boolean; attested?: boolean;
  },
): { probeId: string; secret: string; heartbeatSeconds: number } {
  const { db } = ctx;
  const id = newId('prb');
  const secret = probeSecret();
  const name = (input.name || 'probe').trim().slice(0, 60);
  const region = (input.region || 'eu').trim().toLowerCase().slice(0, 24) || 'eu';
  const egress = Array.isArray(input.egressSources)
    ? input.egressSources.filter((s) => typeof s === 'string' && s.trim()).slice(0, 256)
    : [];
  const now = Date.now();
  if (ctx.config.isProd && (!input.attested || !input.canary || input.version!==BRAND.version))
    throw new SchedulerError('ISOLATION_REQUIRED','Worker version, browser check and isolation attestation required.',403);
  db.exec('BEGIN IMMEDIATE');
  try {
  const oldProbes = db
    .prepare("SELECT id FROM probes WHERE name = ? AND region = ? AND status IN ('active','stale')")
    .all(name, region) as unknown as { id: string }[];
  db.prepare("UPDATE probes SET status = 'offline' WHERE name = ? AND region = ? AND status IN ('active','stale')").run(
    name,
    region,
  );
  db.prepare(
    'INSERT INTO probes(id, name, region, ipv4, ipv6_prefix, egress_sources_json, max_browsers, version, secret_hash, last_seen_at, created_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    name,
    region,
    input.ipv4 || null,
    input.ipv6Prefix || null,
    JSON.stringify(egress),
    Math.max(1, Math.min(500, Number(input.maxBrowsers) || 40)),
    input.version || null,
    sha256Hex(secret),
    now,
    now,
    'active',
  );
  db.prepare('UPDATE probes SET attested=?,canary_at=? WHERE id=?').run(Number(!!input.attested),input.canary?now:null,id);
  for (const old of oldProbes) {
    // Never move unacknowledged work into a new worker generation.
    db.prepare(`UPDATE jobs SET status='failed',abort_requested=1,error='Worker generation replaced',finished_at=?
      WHERE probe_id=? AND status IN ('queued','running')`).run(now,old.id);
  }
  db.exec('COMMIT');
  } catch(e) { db.exec('ROLLBACK'); throw e; }
  for(const row of db.prepare("SELECT DISTINCT run_id FROM jobs WHERE status='failed' AND finished_at=?").all(now))
    finalizeRun(ctx,String(row.run_id));
  if (ctx.fleet && ctx.fleet.region === region) ctx.fleet.noteActivity();
  return { probeId: id, secret, heartbeatSeconds: 8 };
}

export function heartbeatProbe(
  ctx: SchedulerContext,
  probeId: string,
  payload?: { load?: number; currentJobId?: string | null; canary?:boolean },
): { ok: true; abortAll: boolean } {
  const now = Date.now();
  const update=ctx.db.prepare("UPDATE probes SET last_seen_at=?, status='active' WHERE id=? AND status IN ('active','stale')").run(now,probeId);
  if (!update.changes) return {ok:true,abortAll:true};
  if (payload?.canary!==undefined) ctx.db.prepare('UPDATE probes SET canary_at=? WHERE id=?').run(payload.canary?now:null,probeId);
  if (payload?.currentJobId) {
    ctx.db
      .prepare("UPDATE jobs SET lease_expires_at = ? WHERE id = ? AND probe_id = ? AND status = 'running' AND lease_expires_at>? AND abort_requested=0")
      .run(now + jobLeaseMs(ctx.config), payload.currentJobId, probeId,now);
  }
  return { ok: true, abortAll: false };
}

export function claimJob(ctx: SchedulerContext, probe: ProbeRow): { job: JobSpec | null } {
  const { db, config } = ctx;
  const now = Date.now();
  db.prepare("UPDATE probes SET last_seen_at = ? WHERE id = ? AND status='active'").run(now, probe.id);
  const row = db
    .prepare(`SELECT j.* FROM jobs j JOIN runs r ON j.run_id=r.id JOIN probes p ON p.id=j.probe_id
      WHERE j.probe_id=? AND j.status='queued' AND r.status IN ('queued','running') AND p.status='active'
      AND (?=0 OR (p.attested=1 AND p.canary_at>=?))
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE probe_id=p.id AND status='running')
      ORDER BY j.created_at ASC LIMIT 1`)
    .get(probe.id,Number(config.isProd),now-600000) as unknown as JobRow | undefined;
  if (!row) return { job: null };
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(row.run_id) as unknown as RunRow | undefined;
  if (!run || !ACTIVE_STATUSES.includes(run.status as RunStatus)) return { job: null };
  if (row.abort_requested || run.abort_requested || now > run.deadline_at) {
    db.prepare("UPDATE jobs SET status = 'aborted', finished_at = ?, error = ? WHERE id = ?").run(
      now,
      'Aborted before start',
      row.id,
    );
    finalizeRun(ctx, run.id);
    return { job: null };
  }
  let spec: JobSpec;
  try {
    spec = JSON.parse(row.job_json) as JobSpec;
  } catch {
    db.prepare("UPDATE jobs SET status = 'failed', error = 'Invalid job payload', finished_at = ? WHERE id = ?").run(
      now,
      row.id,
    );
    finalizeRun(ctx, run.id);
    return { job: null };
  }
  if (now-run.created_at>30000 || (config.isProd && config.requireDomainVerification && !run.is_demo && !db.prepare(
      'SELECT 1 FROM domains WHERE user_id=? AND origin=? AND verified=1 AND last_checked_at>=?'
    ).get(run.user_id,new URL(run.url).origin,now-60000))) {
    db.prepare("UPDATE jobs SET status='failed',finished_at=?,error='Queue or ownership expired' WHERE id=? AND status='queued'").run(now,row.id);
    finalizeRun(ctx,run.id);
    return {job:null};
  }
  spec.deadlineAt=run.deadline_at-config.testDeadlineGraceMs;
  db.exec('BEGIN IMMEDIATE');
  try {
    const claim=db.prepare(`UPDATE jobs SET status='running',job_json=?,assigned_at=?,started_at=?,lease_expires_at=?
      WHERE id=? AND status='queued' AND abort_requested=0 AND EXISTS (SELECT 1 FROM runs WHERE id=? AND status IN ('queued','running') AND abort_requested=0)`)
      .run(JSON.stringify(spec),now,now,now+jobLeaseMs(config),row.id,run.id);
    if(!claim.changes) { db.exec('ROLLBACK');return {job:null}; }
    db.prepare("UPDATE runs SET status='running',started_at=COALESCE(started_at,?) WHERE id=?").run(now,run.id);
    db.exec('COMMIT');
  } catch(e){db.exec('ROLLBACK');throw e;}
  if (ctx.fleet && ctx.fleet.region === probe.region) ctx.fleet.noteActivity();
  return { job: spec };
}

function sanitizeLiveScreenshots(
  incoming?: { desktop?: string; mobile?: string },
  existing?: { desktop?: string; mobile?: string },
): { desktop?: string; mobile?: string } | undefined {
  const out: { desktop?: string; mobile?: string } = {};
  const desktop = incoming?.desktop ?? existing?.desktop;
  const mobile = incoming?.mobile ?? existing?.mobile;
  if (typeof desktop === 'string' && desktop.startsWith('data:image/') && desktop.length <= 1_500_000) {
    out.desktop = desktop;
  }
  if (typeof mobile === 'string' && mobile.startsWith('data:image/') && mobile.length <= 1_500_000) {
    out.mobile = mobile;
  }
  return out.desktop || out.mobile ? out : undefined;
}

function aggregateRunProgress(jobs: JobRow[], now: number): RunProgress {
  let maxT = 0;
  let totalActive = 0;
  let totalRps = 0;
  const ttfbs:number[]=[];
  let totalSessions = 0;
  let totalRequests = 0;
  let weightedErrors = 0;
  let weightSum = 0;
  let screenshots: { desktop?: string; mobile?: string } | undefined;

  for (const j of jobs) {
    if (!j.progress_json) continue;
    let p: RunProgress;
    try {
      p = JSON.parse(j.progress_json) as RunProgress;
    } catch {
      continue;
    }
    const isRunning = j.status === 'running' && now-p.updatedAt<=10000;
    if (p.t > maxT) maxT = p.t;
    if (isRunning) {
      totalActive += Math.max(0, p.active || 0);
      totalRps += Math.max(0, p.rps || 0);
    }
    if(isRunning && now-p.updatedAt<=10000 && p.windowTtfb) ttfbs.push(...p.windowTtfb);
    totalSessions += Math.max(0, p.sessions || 0);
    totalRequests += Math.max(0, p.requests || 0);
    if(isRunning && now-p.updatedAt<=10000){
      weightedErrors+=p.windowErrors ?? 0;
      weightSum+=p.windowRequests ?? 0;
    }
    if (p.screenshots) {
      screenshots = sanitizeLiveScreenshots(p.screenshots, screenshots);
    }
  }

  return {
    t: maxT,
    active: totalActive,
    rps: totalRps,
    p95TtfbMs: percentile(ttfbs,0.95), windowRequests:weightSum, windowErrors:weightedErrors,
    errorRate: weightSum > 0 ? weightedErrors / weightSum : 0,
    sessions: totalSessions,
    requests: totalRequests,
    updatedAt: now,
    ...(screenshots ? { screenshots } : {}),
  };
}

export function recordProgress(
  ctx: SchedulerContext,
  probe: ProbeRow,
  jobId: string,
  payload: JobProgressPayload,
): { ok: true; abort: boolean; reason?: string } {
  const { db, config } = ctx;
  const now = Date.now();
  const job = db.prepare('SELECT * FROM jobs WHERE id = ? AND probe_id = ?').get(jobId, probe.id) as unknown as
    | JobRow
    | undefined;
  if (!job) throw new SchedulerError('NOT_FOUND', 'Job not found.', 404);
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(job.run_id) as unknown as RunRow | undefined;
  if (!run) throw new SchedulerError('NOT_FOUND', 'Run not found.', 404);

  if (job.status!=='running'||run.status!=='running'||(job.lease_expires_at??0)<=now||run.deadline_at<=now)
    throw new SchedulerError('STALE_JOB','This attempt has ended.',409);
  if(job.progress_json && payload.t < (JSON.parse(job.progress_json) as RunProgress).t)
    return {ok:true,abort:!!job.abort_requested};
  if(!progressSchema.safeParse(payload).success) throw new SchedulerError('INVALID_PROGRESS','Malformed progress.',400);
  if(job.abort_requested || run.abort_requested) return {ok:true,abort:true,reason:'Cancellation requested'};
  let prevJobShots: { desktop?: string; mobile?: string } | undefined;
  if (job.progress_json) {
    try {
      prevJobShots = (JSON.parse(job.progress_json) as RunProgress).screenshots;
    } catch {
      prevJobShots = undefined;
    }
  }
  const mergedJobShots = sanitizeLiveScreenshots(payload.screenshots, prevJobShots);
  const jobProgress: RunProgress = {
    windowRequests:payload.windowRequests,windowErrors:payload.windowErrors,windowTtfb:payload.windowTtfb,
    t: Number(payload.t) || 0,
    active: Math.max(0, Math.round(Number(payload.active) || 0)),
    rps: Number(payload.rps) || 0,
    p95TtfbMs: payload.p95TtfbMs == null ? null : Number(payload.p95TtfbMs),
    errorRate: Number(payload.errorRate) || 0,
    sessions: Math.max(0, Math.round(Number(payload.sessions) || 0)),
    requests: Math.max(0, Math.round(Number(payload.requests) || 0)),
    updatedAt: now,
    ...(mergedJobShots ? { screenshots: mergedJobShots } : {}),
  };
  db.prepare(
    'UPDATE jobs SET progress_json = ?, started_at = COALESCE(started_at, ?), lease_expires_at = ? WHERE id = ?',
  ).run(JSON.stringify(jobProgress), now, now + jobLeaseMs(config), jobId);
  db.prepare("UPDATE probes SET last_seen_at = ? WHERE id = ? AND status='active'").run(now, probe.id);

  const allJobs = db.prepare('SELECT * FROM jobs WHERE run_id = ?').all(run.id) as unknown as JobRow[];
  const progress = aggregateRunProgress(allJobs, now);

  let history: RunProgress[] = [];
  try {
    history = JSON.parse(run.progress_history_json || '[]') as RunProgress[];
  } catch {
    history = [];
  }
  const { screenshots: _omitShots, ...historyPoint } = progress;
  history.push(historyPoint);
  if (history.length > 300) history = history.slice(-300);
  db.prepare(
    'UPDATE runs SET progress_json = ?, progress_history_json = ?, status = CASE WHEN status = ? THEN ? ELSE status END, started_at = COALESCE(started_at, ?) WHERE id = ?',
  ).run(JSON.stringify(progress), JSON.stringify(history), 'queued', 'running', now, run.id);
  const policy=(JSON.parse(job.job_json) as JobSpec).abortPolicy;
  const unsafe=(p:RunProgress)=> ((p.windowRequests??0)>=3 && (p.windowErrors??0)===(p.windowRequests??0)) ||
    ((p.windowRequests??0)>=20 && (p.errorRate>=policy.errorRate || (p.p95TtfbMs??0)>=policy.p95TtfbMs));
  const exactWindow=payload.windowRequests && payload.windowErrors!==undefined
    ? {...jobProgress,errorRate:payload.windowErrors/payload.windowRequests} : jobProgress;
  const abort = unsafe(progress) || unsafe(exactWindow);
  if(abort) { stopAll(ctx,run.id,'Safety limit reached');return {ok:true,abort:true,reason:'Safety limit reached'}; }
  return { ok: true, abort, reason: abort ? run.abort_reason || 'Aborted by user' : undefined };
}

export function abortCheck(ctx: SchedulerContext, probe: ProbeRow, jobId: string): { abort: boolean; reason?: string } {
  const now = Date.now();
  ctx.db.prepare("UPDATE probes SET last_seen_at = ? WHERE id = ? AND status='active'").run(now, probe.id);
  const row = ctx.db
    .prepare(
      'SELECT j.abort_requested AS ja, r.abort_requested AS ra, r.abort_reason AS reason FROM jobs j JOIN runs r ON r.id = j.run_id WHERE j.id = ? AND j.probe_id = ? AND j.status = \'running\' AND r.status = \'running\' AND j.lease_expires_at>? AND r.deadline_at>?',
    )
    .get(jobId, probe.id,now,now) as { ja: number; ra: number; reason: string | null } | undefined;
  if (!row) return { abort: true, reason:'Missing, retired or expired job' };
  return { abort: !!(row.ja || row.ra), reason: row.reason ?? 'Aborted by user' };
}

function stopAll(ctx:SchedulerContext,id:string,reason:string) {
  ctx.db.prepare("UPDATE runs SET abort_requested=1,abort_reason=coalesce(abort_reason,?) WHERE id=? AND status IN ('queued','running')").run(reason,id);
  ctx.db.prepare("UPDATE jobs SET abort_requested=1,finished_at=?,status='aborted' WHERE run_id=? AND status='queued'").run(Date.now(),id);
  ctx.db.prepare("UPDATE jobs SET abort_requested=1 WHERE run_id=? AND status='running'").run(id);
}

export function completeJob(
  ctx: SchedulerContext,
  probe: ProbeRow,
  jobId: string,
  body: { result: RawRunData; status?: 'completed' | 'aborted' },
): { ok: true } {
  const { db } = ctx;
  const now = Date.now();
  const job = db.prepare('SELECT * FROM jobs WHERE id = ? AND probe_id = ?').get(jobId, probe.id) as unknown as
    | JobRow
    | undefined;
  if (!job) throw new SchedulerError('NOT_FOUND', 'Job not found.', 404);
  const digest=sha256Hex(JSON.stringify(body));
  if (job.result_hash===digest) return {ok:true};
  if (job.status!=='running' || (job.lease_expires_at??0)<=now) throw new SchedulerError('STALE_JOB','Attempt closed.',409);
  const run=getRunById(ctx,job.run_id)!;
  if (run.status!=='running' || run.deadline_at<=now) {
    if(job.abort_requested) db.prepare("UPDATE jobs SET status='aborted',finished_at=? WHERE id=? AND status='running'").run(now,jobId);
    throw new SchedulerError('STALE_JOB','Run closed.',409);
  }
  const validated=parseResult(body.result,JSON.parse(job.job_json),probe.id,ctx.config.isProd);
  if(!validated)
    throw new SchedulerError('INVALID_RESULT','Result does not match the job contract.',400);
  const status = body.status==='aborted' || body.result.aborted || run.abort_requested ? 'aborted' : 'completed';
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed=db.prepare(`UPDATE jobs SET status=?,result_json=?,result_hash=?,finished_at=?,error=?
      WHERE id=? AND status='running' AND lease_expires_at>? AND EXISTS (SELECT 1 FROM runs WHERE id=? AND status='running')`)
      .run(status,JSON.stringify(validated),digest,now,status==='aborted'?'Aborted':null,jobId,now,job.run_id);
    if(!changed.changes) throw new SchedulerError('STALE_JOB','Attempt closed.',409);
    if(status==='aborted') stopAll(ctx,job.run_id,'Worker stopped');
    db.exec('COMMIT');
  } catch(e){db.exec('ROLLBACK');throw e;}
  finalizeRun(ctx, job.run_id);
  return { ok: true };
}

export function failJob(ctx: SchedulerContext, probe: ProbeRow, jobId: string, error: string): { ok: true } {
  const { db } = ctx;
  const now = Date.now();
  const job = db.prepare('SELECT * FROM jobs WHERE id = ? AND probe_id = ?').get(jobId, probe.id) as unknown as
    | JobRow
    | undefined;
  if (!job) throw new SchedulerError('NOT_FOUND', 'Job not found.', 404);
  if (job.status==='failed' && job.error==='Worker reported failure') return {ok:true};
  if (job.status!=='running' || (job.lease_expires_at??0)<=now) throw new SchedulerError('STALE_JOB','Attempt closed.',409);
  db.exec('BEGIN IMMEDIATE');
  try {
    const update=db.prepare("UPDATE jobs SET status='failed',error='Worker reported failure',finished_at=? WHERE id=? AND status='running'").run(now,jobId);
    if (!update.changes) throw new SchedulerError('STALE_JOB','Attempt closed.',409);
    db.prepare("UPDATE runs SET status='failed',error='Worker reported failure',finished_at=? WHERE id=? AND status IN ('queued','running')").run(now,job.run_id);
    db.exec('COMMIT');
  } catch(e){db.exec('ROLLBACK');throw e;}
  return { ok: true };
}

export function abortRun(ctx: SchedulerContext, userId: string | null, runId: string): TestRunPublic {
  const { db, config } = ctx;
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
  if (!run) throw new SchedulerError('NOT_FOUND', 'Run not found.', 404);
  if (run.user_id) {
    if (!userId || run.user_id !== userId) throw new SchedulerError('FORBIDDEN', 'You do not own this run.', 403);
  } else if (config.privateMode && !userId) {
    throw new SchedulerError('FORBIDDEN', 'Sign in with the owner account first.', 403);
  }
  if (!ACTIVE_STATUSES.includes(run.status as RunStatus)) return toRunPublic(run);
  if (!run.user_id && !run.is_demo) throw new SchedulerError('FORBIDDEN','No owner.',403);
  if (run.is_demo && (!config.privateMode || !userId)) throw new SchedulerError('FORBIDDEN','Public demos are managed by the scheduler.',403);
  stopAll(ctx,runId,'Aborted by user');
  finalizeRun(ctx,runId);
  return toRunPublic(db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow);
}

export function finalizeRun(ctx: SchedulerContext, runId: string): RunRow | null {
  const { db } = ctx;
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
  if (!run) return null;
  if (['completed', 'failed', 'aborted'].includes(run.status)) return run;
  const jobs = db.prepare('SELECT * FROM jobs WHERE run_id = ?').all(runId) as unknown as JobRow[];
  if (!jobs.length) {
    db.prepare("UPDATE runs SET status = 'failed', error = 'No jobs were created.', finished_at = ? WHERE id = ?").run(
      Date.now(),
      runId,
    );
    return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
  }
  if (jobs.some((j) => j.status === 'failed')) {
    const failed = jobs.find((j) => j.status === 'failed')!;
    const err = failed.error || 'Probe job failed';
    const now = Date.now();
    db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(err, now, runId);
    db.prepare("UPDATE jobs SET abort_requested = 1 WHERE run_id = ? AND status IN ('queued','running')").run(runId);
    return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
  }
  if (jobs.some((j) => !['completed', 'aborted'].includes(j.status))) return run;
  // Recover the lease after a process interruption. Only one writer may publish.
  const lease=Date.now()+60000;
  const claimed = db
    .prepare("UPDATE runs SET status='aggregating',aggregation_until=? WHERE id=? AND (status IN ('queued','running') OR (status='aggregating' AND coalesce(aggregation_until,0)<=?))")
    .run(lease,runId,Date.now());
  if (Number(claimed.changes) === 0) return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
  try {
    const results: RawRunData[] = [];
    for (const j of jobs) {
      if (j.result_json) {
        try {
          results.push(JSON.parse(j.result_json) as RawRunData);
        } catch {
          throw new Error('Invalid result JSON');
        }
      }
    }
    if (!results.length) {
      // All jobs were aborted before starting (no probe results collected).
      if (run.abort_requested || jobs.every((j) => j.status === 'aborted')) {
        const now = Date.now();
        db.prepare(
          "UPDATE runs SET status = 'aborted', verdict = 'inconclusive', abort_reason = COALESCE(abort_reason, 'Aborted before start'), finished_at = ? WHERE id = ?",
        ).run(now, runId);
        return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
      }
      throw new Error('No probe results were received.');
    }
    const profile = JSON.parse(run.plan_json) as ReturnType<typeof resolveProfile>['profile'];
    const aborted = jobs.some(j=>j.status==='aborted') || results.some((r) => r.aborted) || !!run.abort_requested;
    const abortReason = results.find((r) => r.aborted)?.abortReason ?? run.abort_reason ?? undefined;
    const startedAt = results.reduce(
      (min, r) => Math.min(min, r.startedAt || run.created_at),
      run.started_at ?? run.created_at,
    );
    const finishedAt = results.reduce((max,r)=>Math.max(max,r.finishedAt),startedAt);
    let regionLabels: string[] = [];
    try {
      regionLabels = JSON.parse(run.regions_json || '[]');
    } catch {
      regionLabels = [];
    }
    let warnings: string[] = [];
    try {
      warnings = JSON.parse(run.warnings_json || '[]');
    } catch {
      warnings = [];
    }
    const report = buildReport({
      run: {
        id: run.id,
        slug: run.slug,
        url: run.url,
        host: run.host,
        label: run.label ?? undefined,
        profile: run.profile as ProfileName,
        mode: run.mode as TestMode,
        visibility: run.visibility as Visibility,
        sandbox: !!run.sandbox,
        startedAt,
        finishedAt,
        status: aborted ? 'aborted' : 'completed',
        isDemo: !!run.is_demo,
      },
      profile,
      raw: results,
      regionLabels: regionLabels.length ? regionLabels.map((r) => r.toUpperCase()) : undefined,
      warnings,
      aborted,
      abortReason,
      toolVersion: BRAND.version,
    });
    const finalStatus: RunStatus = aborted ? 'aborted' : 'completed';
    // Strip base64 screenshots from compact raw_json since report_json already carries them,
    // and clear duplicate per-job result_json blobs to prevent 3× SQLite storage bloat.
    const compactRaw = results.map(({ screenshots: _shots, ...rest }) => rest);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare("SELECT id FROM runs WHERE id=? AND status='aggregating' AND aggregation_until=?").get(runId,lease)) {
        db.exec('ROLLBACK'); return getRunById(ctx,runId)??null;
      }
      db.prepare(
        'UPDATE runs SET status = ?, verdict = ?, report_json = ?, raw_json = ?, finished_at = ?, started_at = ?, abort_reason = ?, error = NULL WHERE id = ?',
      ).run(
        finalStatus,
        report.run.verdict,
        JSON.stringify(report),
        JSON.stringify(compactRaw),
        finishedAt,
        startedAt,
        abortReason ?? null,
        runId,
      );
      db.prepare('UPDATE jobs SET result_json = NULL, progress_json = NULL WHERE run_id = ?').run(runId);
      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }
  } catch (err) {
    db.prepare("UPDATE runs SET status='failed',error='Could not build report',finished_at=? WHERE id=? AND status='aggregating' AND aggregation_until=?")
      .run(Date.now(),runId,lease);
  }
  return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
}

export function watchdog(ctx: SchedulerContext): void {
  const { db, config } = ctx;
  const now = Date.now();
  const staleCutoff = now - config.probeStaleMs;
  db.prepare("UPDATE probes SET status = 'stale' WHERE status = 'active' AND last_seen_at < ?").run(staleCutoff);

  // 1) Fail running jobs whose probe lease expired (probe crashed or lost connectivity).
  const expiredJobs = db
    .prepare("SELECT id, run_id FROM jobs WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?")
    .all(now) as unknown as { id: string; run_id: string }[];
  for (const j of expiredJobs) {
    db.prepare("UPDATE jobs SET status = 'failed', error = 'Probe lease expired (probe went offline)', finished_at = ? WHERE id = ?").run(
      now,
      j.id,
    );
  }

  // 2) Fail any run past its hard deadline + grace period (including runs with wedged 'running' jobs).
  const stuck = db
    .prepare("SELECT * FROM runs WHERE status IN ('queued','running') AND deadline_at <= ?")
    .all(now) as unknown as RunRow[];
  for (const run of stuck) {
    db.prepare(
      "UPDATE jobs SET abort_requested = 1, status = 'failed', error = 'Timed out', finished_at = ? WHERE run_id = ? AND status IN ('queued','assigned','running')",
    ).run(now, run.id);
    db.prepare(
      "UPDATE runs SET status = 'failed', error = 'The test timed out before all probes reported back. Check that probes are online and try again.', finished_at = ? WHERE id = ?",
    ).run(now, run.id);
  }

  db.prepare("UPDATE jobs SET status='failed',error='Queue deadline expired',finished_at=? WHERE status='queued' AND created_at<?").run(now,now-30000);
  db.prepare("UPDATE jobs SET status='aborted',finished_at=? WHERE status='queued' AND run_id IN (SELECT id FROM runs WHERE abort_requested=1 OR status IN ('aborted','completed','failed'))").run(now);
  // 3) Finalize any runs whose jobs are all done (e.g. after an abort or lease expiry).
  const pending = db
    .prepare("SELECT id FROM runs WHERE status IN ('queued','running','aggregating')")
    .all() as unknown as { id: string }[];
  for (const p of pending) finalizeRun(ctx, p.id);

  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now);
  db.prepare('DELETE FROM intents WHERE created_at<? AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM runs))').run(now-30*86400000);
  db.prepare("UPDATE runs SET visibility='private',share_until=NULL WHERE share_until<=?").run(now);
  db.prepare("UPDATE runs SET raw_json=NULL,progress_json=NULL,progress_history_json='[]' WHERE finished_at<? AND status IN ('completed','aborted','failed') AND (raw_json IS NOT NULL OR progress_json IS NOT NULL)").run(now-86400000);
  db.prepare("UPDATE jobs SET result_json=NULL,progress_json=NULL WHERE finished_at<? AND (result_json IS NOT NULL OR progress_json IS NOT NULL) AND run_id IN (SELECT id FROM runs WHERE status IN ('completed','aborted','failed'))").run(now-86400000);
  db.prepare(`DELETE FROM runs WHERE status IN ('completed','failed','aborted') AND id NOT IN (SELECT run_id FROM jobs WHERE status='running')
    AND finished_at <= ? - 86400000 * CASE WHEN is_demo=1 THEN 1 WHEN status='failed' THEN 7 WHEN user_id IN (SELECT id FROM users WHERE plan IN ('pro','agency')) THEN 365 ELSE 30 END`).run(now);
  db.prepare("DELETE FROM probes WHERE status IN ('offline','stale') AND last_seen_at<? AND id NOT IN (SELECT probe_id FROM jobs)").run(now-7*86400000);
  db.prepare("DELETE FROM usage_ledger WHERE created_at<? AND run_id NOT IN (SELECT id FROM runs)").run(now-400*86400000);
}

type RunCursor = {time:number; id:string; newer:boolean};
export function encodeCursor(row:TestRunPublic,newer=false) {
  return Buffer.from(JSON.stringify([Date.parse(row.createdAt),row.id,newer])).toString('base64url');
}
export function decodeCursor(value:string): RunCursor {
  try {
    if (!/^[a-zA-Z0-9_-]{1,256}$/.test(value)) throw Error();
    const [time,id,newer]=JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
    if (!Number.isSafeInteger(time)||time<0||typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(id)||typeof newer!=='boolean') throw Error();
    return {time,id,newer};
  } catch {throw new SchedulerError('INVALID_PAGE','Invalid history cursor.',400);}
}
export function listRuns(ctx: SchedulerContext, userId:string,limit=50,offset=0,cursor?:RunCursor):TestRunPublic[] {
  const order=cursor?.newer?'ASC':'DESC';
  const after=cursor ? ' AND (created_at,id) '+(cursor.newer?'>':'<')+' (?,?)' : '';
  const params=cursor?[cursor.time,cursor.id]:[];
  const rows=ctx.db.prepare(`SELECT id,slug,url,host,label,profile,mode,status,verdict,visibility,share_until,is_demo,sandbox,
    created_at,started_at,finished_at,deadline_at,abort_reason,error,(report_json IS NOT NULL) AS report_json
    FROM runs WHERE user_id=?${after} ORDER BY created_at ${order},id ${order} LIMIT ? OFFSET ?`)
    .all(userId,...params,Math.max(1,Math.min(101,limit)),cursor?0:offset) as unknown as RunRow[];
  return rows.map(row=>ctx.config.privateMode ? {...toRunPublic(row), visibility:'private' as const} : toRunPublic(row));
}

export function getRunById(ctx: SchedulerContext, runId: string): RunRow | undefined {
  return ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
}

export function getRunBySlug(ctx: SchedulerContext, slug: string): RunRow | undefined {
  return ctx.db.prepare('SELECT * FROM runs WHERE slug = ?').get(slug) as unknown as RunRow | undefined;
}

export function buildRunDetail(ctx: SchedulerContext, run: RunRow): RunDetailResponse {
  let history: RunProgress[] = [];
  try {
    history = JSON.parse(run.progress_history_json || '[]') as RunProgress[];
  } catch {
    history = [];
  }
  const jobs = ctx.db.prepare('SELECT * FROM jobs WHERE run_id = ? ORDER BY created_at ASC').all(run.id) as unknown as JobRow[];
  let report;
  if (run.report_json) {
    try {
      report = JSON.parse(run.report_json);
      report.run.visibility=ctx.config.privateMode ? 'private' : toRunPublic(run).visibility;
      report.run.slug=run.slug;
    } catch {
      report = undefined;
    }
  }
  return {
    run: ctx.config.privateMode ? {...toRunPublic(run), visibility:'private'} : toRunPublic(run),
    report,
    progressHistory: history,
    jobs: jobs.map((j) => {
      let visitors = 0;
      try {
        const spec = JSON.parse(j.job_json) as JobSpec;
        visitors = spec.visitors + spec.protocolVisitors;
      } catch {
        visitors = 0;
      }
      return { probeId: j.probe_id, region: j.region, status: j.status, visitors };
    }),
  };
}

export function updateRunVisibility(ctx: SchedulerContext, userId: string, runId: string, visibility: Visibility): TestRunPublic {
  const run = ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
  if (!run) throw new SchedulerError('NOT_FOUND', 'Run not found.', 404);
  if (run.user_id !== userId) throw new SchedulerError('FORBIDDEN', 'You do not own this run.', 403);
  if (run.sandbox && visibility === 'public') throw new SchedulerError('SANDBOX_PRIVATE', 'Sandbox runs are always private.');
  if (run.is_demo) throw new SchedulerError('DEMO_FIXED', 'Demo sharing follows the instance policy.', 400);
  if (visibility==='public' && (ctx.config.privateMode || !run.report_json || run.status!=='completed'))
    throw new SchedulerError('PRIVATE_ONLY','Only completed reports on public instances may be shared.',403);
  const slug=shareSlug();
  ctx.db.prepare(`UPDATE runs SET visibility=?,slug=?,share_until=?,
    report_json=CASE WHEN report_json IS NULL THEN NULL ELSE json_set(report_json,'$.run.visibility',?,'$.run.slug',?) END WHERE id=?`)
    .run(visibility,slug,visibility==='public'?Date.now()+86400000:null,visibility,slug,runId);
  return toRunPublic(ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow);
}

export function deleteRun(ctx: SchedulerContext, userId: string, runId: string): void {
  const run = ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
  if (!run) throw new SchedulerError('NOT_FOUND', 'Run not found.', 404);
  if (run.user_id !== userId) throw new SchedulerError('FORBIDDEN', 'You do not own this run.', 403);
  if(ACTIVE_STATUSES.includes(run.status as RunStatus) || ctx.db.prepare("SELECT 1 FROM jobs WHERE run_id=? AND status IN ('queued','running')").get(runId))
    throw new SchedulerError('RUN_ACTIVE','Cancel and wait for every worker to stop before deletion.',409);
  ctx.db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
}

function checkBudget(ctx:SchedulerContext, key:string, seconds:number) {
  const result=quota(ctx,key,1,seconds*1000);
  return {allowed:result.allowed,retryAfterSeconds:result.allowed ? 0 : Math.ceil(result.retryAfterMs/1000)};
}
export function demoRateCheck(ctx: SchedulerContext, ip: string) { return checkBudget(ctx,'demo:'+ip,ctx.config.demoRateLimitSeconds); }
export function quickTestRateCheck(ctx: SchedulerContext, ip: string) { return checkBudget(ctx,'quick:'+ip,ctx.config.quickRateLimitSeconds); }
// Compatibility hooks for tests. Limits now live in each instance's own database.
export function resetQuickTestHits():void {}
export function resetDemoHits():void {}
