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
    visibility: row.visibility as Visibility,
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
  const rows = ctx.db
    .prepare("SELECT * FROM probes WHERE status = 'active' AND last_seen_at >= ? ORDER BY created_at ASC")
    .all(cutoff) as unknown as ProbeRow[];
  const fleet = ctx.fleet;
  // A fleet VM that is shutting down must not receive new jobs even if its last heartbeat is fresh.
  if (fleet && fleet.isDraining()) return rows.filter((p) => p.region !== fleet.region);
  return rows;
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
  const available = ready || (!!fleet && probes.length === 0);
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
    visitors: cfg.visitors,
    available,
    ready,
    fleet: fleet ? (ready ? 'running' : fleet.state) : 'none',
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
    if (!cur.ipv4 && p.ipv4) cur.ipv4 = p.ipv4;
    byRegion.set(p.region, cur);
  }
  const regions = [...byRegion.values()].sort((a, b) => a.region.localeCompare(b.region));
  const defaults = PROFILE_DEFAULTS.launch;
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
      enabled: ctx.config.demoEnabled && regions.length > 0,
      visitors: ctx.config.demoVisitors,
      holdSeconds: ctx.config.demoHoldSeconds,
      url: ctx.config.demoEnabled ? `${ctx.config.publicUrl}/demo-site/` : undefined,
    },
    quickTest: {
      enabled: regions.length > 0,
      requireDomainVerification: ctx.config.requireDomainVerification,
      allowAnonymous: !ctx.config.privateMode && ctx.config.allowAnonymousQuickTest,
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
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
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
  clientIp?: string;
}

export interface CreateRunResult {
  run: TestRunPublic;
  row: RunRow;
  warnings: string[];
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
  const probes = activeProbes(ctx);
  if (!probes.length && !preset) {
    throw new SchedulerError(
      'NO_PROBES',
      'No probes are online yet. Start the server with its embedded probe or connect a remote probe, then try again.',
      503,
    );
  }

  const basePlan = user ? planByName(user.plan as 'free' | 'pro' | 'agency') : planByName('pro');
  // Presets are server-defined; their size is part of the preset, not a user knob.
  const plan = preset
    ? {
        ...basePlan,
        maxVisitors: Math.max(basePlan.maxVisitors, preset.visitors),
        maxHoldSeconds: Math.max(basePlan.maxHoldSeconds, preset.holdSeconds),
        maxRampSeconds: Math.max(basePlan.maxRampSeconds, preset.rampSeconds),
      }
    : basePlan;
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
    const regionProbes = probes;
    // The demo target is served by this instance (often via localhost), so prefer the embedded probe's region.
    const homeRegion = regionProbes.some((p) => p.region === config.probeRegion)
      ? config.probeRegion
      : regionProbes[0]!.region;
    const firstRegion = input.regions && input.regions[0] ? String(input.regions[0]).toLowerCase() : homeRegion;
    const selected = regionProbes.filter((p) => p.region === firstRegion);
    if (!selected.length) selected.push(...regionProbes.filter((p) => p.region === homeRegion));
    const demoUrl = config.demoTargetUrl || `${config.publicUrl}/demo-site/`;
    const target = await validateTarget(demoUrl, { allowPrivateTargets: true });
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
      visibility: 'public',
      regionLabels: [selected[0]!.region],
      warnings: [],
      label: 'Demo site',
      onBeforeJobs: () => ctx.onDemoReset?.(),
    });
  }

  if (!user) {
    if (!quick || config.privateMode || !config.allowAnonymousQuickTest) {
      throw new SchedulerError(
        config.privateMode ? 'PRIVATE_INSTANCE' : 'UNAUTHORIZED',
        config.privateMode ? 'Sign in with the owner account to run a test.' : 'Sign in to run a test.',
        401,
      );
    }
  }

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
        .prepare('SELECT COUNT(*) AS c FROM runs WHERE user_id = ? AND is_demo = 0 AND created_at >= ?')
        .get(user.id, monthStart(now)) as { c: number };
      if (usedThisMonth.c >= plan.maxTestsPerMonth) {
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
    if (!config.allowPrivateTargets) {
      await validateRedirectChain(target.url, {
        allowPrivateTargets: false,
        sameSiteHost: config.requireDomainVerification ? target.hostname : undefined,
      });
    }
  } catch (err) {
    if (err instanceof SafetyError) throw new SchedulerError(err.code, err.message, err.status);
    throw err;
  }
  const hostname = target.hostname;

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

  // Ownership verification: skipped when config.requireDomainVerification is false (zero-setup URL-only default).
  let sandbox = false;
  if (config.requireDomainVerification) {
    const row = user
      ? (db
          .prepare('SELECT * FROM domains WHERE user_id = ? AND hostname = ?')
          .get(user.id, hostname) as unknown as DomainRow | undefined)
      : undefined;
    if (row) {
      const verified = await verifyAndUpdateDomain(ctx, row);
      if (!verified.verified) {
        if (previewEligible(hostname)) {
          sandbox = true;
        } else {
          throw new SchedulerError(
            'DOMAIN_UNVERIFIED',
            `We couldn't verify ${hostname} right now. Add the DNS TXT record, meta tag or /.well-known file and check verification again.`,
            403,
            { hostname, domainId: row.id },
          );
        }
      }
    } else if (previewEligible(hostname)) {
      sandbox = true;
    } else {
      throw new SchedulerError(
        'DOMAIN_UNVERIFIED',
        `Verify ${hostname} before running a test. Add it under Domains and publish the DNS TXT record, meta tag or /.well-known file.`,
        403,
        { hostname },
      );
    }
  }

  if (sandbox) {
    if (!quick && (input.visibility ?? 'private') === 'public') {
      throw new SchedulerError('SANDBOX_PRIVATE', 'Sandbox runs for unverified preview URLs are always private.');
    }
  }

  const activeForDomain = db
    .prepare("SELECT COUNT(*) AS c FROM runs WHERE host = ? AND status IN ('queued','running','aggregating')")
    .get(hostname) as { c: number };
  if (activeForDomain.c > 0) {
    throw new SchedulerError('DOMAIN_ACTIVE', 'A test is already running for this domain. Wait for it to finish.', 409);
  }

  if (sandbox) {
    // Sandbox always uses one region.
    requested = [requested[0]!];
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
        'BYOP proxies are supported in the open-source CLI. Hosted BYOP is coming later.',
        400,
      );
    }
    if ((profileName === 'crowd' || ipModeInput === 'crowd') && !plan.allowCrowd) {
      throw new SchedulerError(
        'PLAN_REQUIRED',
        'Crowd mode (unique IPv4s / owned IP pool) is a Founder feature. Upgrade to run it, or use the open-source CLI with your own egress IPs.',
        403,
      );
    }
    if (!plan.allowCustomIpMode && ipModeInput && ipModeInput !== 'auto') {
      throw new SchedulerError('PLAN_REQUIRED', 'Custom IP modes are a Founder feature.', 403);
    }
    const defaultVisitors = preset
      ? preset.visitors
      : useFastDefaults
        ? Math.max(1, Math.min(config.quickVisitors, availableCap))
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
    if (preset) {
      profile = { ...profile, abort: { errorRate: 0.5, p95TtfbMs: 25_000, windowSeconds: 15 } };
    }
    warnings = resolved.warnings;
  } catch (err) {
    if (err instanceof ProfileError) throw new SchedulerError('PLAN_REQUIRED', err.message, 403);
    throw err;
  }

  const visibility: Visibility = sandbox
    ? 'private'
    : !user
      ? 'public'
      : !quick && input.visibility === 'public'
        ? 'public'
        : 'private';
  if (preset && ctx.fleet && ctx.fleet.region === preset.region) ctx.fleet.noteActivity();
  return persistRun({
    ctx,
    user,
    plan,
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
      allowPrivateTargets: config.allowPrivateTargets || isDemo,
      allowCrossSiteRedirects: !config.requireDomainVerification,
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
            .prepare('SELECT COUNT(*) AS c FROM runs WHERE user_id = ? AND is_demo = 0 AND created_at >= ?')
            .get(user.id, monthStart(now)) as { c: number };
          if (usedThisMonth.c >= plan.maxTestsPerMonth) {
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
  const oldProbes = db
    .prepare("SELECT id FROM probes WHERE name = ? AND region = ? AND status = 'active'")
    .all(name, region) as unknown as { id: string }[];
  db.prepare("UPDATE probes SET status = 'offline' WHERE name = ? AND region = ? AND status = 'active'").run(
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
  for (const old of oldProbes) {
    db.prepare("UPDATE jobs SET probe_id = ? WHERE probe_id = ? AND status = 'queued'").run(id, old.id);
  }
  if (ctx.fleet && ctx.fleet.region === region) ctx.fleet.noteActivity();
  return { probeId: id, secret, heartbeatSeconds: 8 };
}

export function heartbeatProbe(
  ctx: SchedulerContext,
  probeId: string,
  payload?: { load?: number; currentJobId?: string | null },
): { ok: true; abortAll: boolean } {
  const now = Date.now();
  ctx.db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probeId);
  if (payload?.currentJobId) {
    ctx.db
      .prepare("UPDATE jobs SET lease_expires_at = ? WHERE id = ? AND probe_id = ? AND status = 'running'")
      .run(now + jobLeaseMs(ctx.config), payload.currentJobId, probeId);
  }
  return { ok: true, abortAll: false };
}

export function claimJob(ctx: SchedulerContext, probe: ProbeRow): { job: JobSpec | null } {
  const { db, config } = ctx;
  const now = Date.now();
  db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probe.id);
  const row = db
    .prepare("SELECT * FROM jobs WHERE probe_id = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1")
    .get(probe.id) as unknown as JobRow | undefined;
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
  const freshDeadline = Math.max(run.deadline_at, computeRunDeadline(now, spec.profile, config.testDeadlineGraceMs));
  spec.deadlineAt = freshDeadline;
  db.prepare(
    "UPDATE jobs SET status = 'running', job_json = ?, assigned_at = ?, started_at = ?, lease_expires_at = ? WHERE id = ?",
  ).run(JSON.stringify(spec), now, now, now + jobLeaseMs(config), row.id);
  db.prepare(
    "UPDATE runs SET status = 'running', started_at = COALESCE(started_at, ?), deadline_at = ? WHERE id = ? AND status IN ('queued','running')",
  ).run(now, freshDeadline, run.id);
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
  let maxP95: number | null = null;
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
    const isRunning = j.status === 'running';
    if (p.t > maxT) maxT = p.t;
    if (isRunning) {
      totalActive += Math.max(0, p.active || 0);
      totalRps += Math.max(0, p.rps || 0);
    }
    if (p.p95TtfbMs != null && Number.isFinite(p.p95TtfbMs)) {
      maxP95 = maxP95 == null ? p.p95TtfbMs : Math.max(maxP95, p.p95TtfbMs);
    }
    totalSessions += Math.max(0, p.sessions || 0);
    totalRequests += Math.max(0, p.requests || 0);
    const weight = Math.max(1, p.requests || p.active || 1);
    weightedErrors += (p.errorRate || 0) * weight;
    weightSum += weight;
    if (p.screenshots) {
      screenshots = sanitizeLiveScreenshots(p.screenshots, screenshots);
    }
  }

  return {
    t: maxT,
    active: totalActive,
    rps: totalRps,
    p95TtfbMs: maxP95,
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
  db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probe.id);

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
  const abort = !!(job.abort_requested || run.abort_requested);
  return { ok: true, abort, reason: abort ? run.abort_reason || 'Aborted by user' : undefined };
}

export function abortCheck(ctx: SchedulerContext, probe: ProbeRow, jobId: string): { abort: boolean; reason?: string } {
  const now = Date.now();
  ctx.db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probe.id);
  const row = ctx.db
    .prepare(
      'SELECT j.abort_requested AS ja, r.abort_requested AS ra, r.abort_reason AS reason FROM jobs j JOIN runs r ON r.id = j.run_id WHERE j.id = ? AND j.probe_id = ?',
    )
    .get(jobId, probe.id) as { ja: number; ra: number; reason: string | null } | undefined;
  if (!row) return { abort: false };
  return { abort: !!(row.ja || row.ra), reason: row.reason ?? 'Aborted by user' };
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
  const status = body.status === 'aborted' || body.result?.aborted ? 'aborted' : 'completed';
  if (job.status === 'completed' || job.status === 'aborted') return { ok: true };
  db.prepare('UPDATE jobs SET status = ?, result_json = ?, finished_at = ?, error = ? WHERE id = ?').run(
    status,
    JSON.stringify(body.result),
    now,
    status === 'aborted' ? body.result?.abortReason || 'Aborted' : null,
    jobId,
  );
  db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probe.id);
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
  db.prepare("UPDATE probes SET last_seen_at = ?, status = 'active' WHERE id = ?").run(now, probe.id);
  db.prepare("UPDATE jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(
    error.slice(0, 2000),
    now,
    jobId,
  );
  db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(
    `Probe failed: ${error}`.slice(0, 2000),
    now,
    job.run_id,
  );
  db.prepare("UPDATE jobs SET abort_requested = 1 WHERE run_id = ? AND status IN ('queued','running')").run(job.run_id);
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
  const now = Date.now();
  db.prepare(
    "UPDATE runs SET abort_requested = 1, abort_reason = 'Aborted by user', finished_at = COALESCE(finished_at, ?) WHERE id = ?",
  ).run(now, runId);
  db.prepare("UPDATE jobs SET abort_requested = 1 WHERE run_id = ? AND status IN ('queued','running')").run(runId);
  // If nothing is running, finish immediately.
  const running = db
    .prepare("SELECT COUNT(*) AS c FROM jobs WHERE run_id = ? AND status = 'running'")
    .get(runId) as { c: number };
  if (running.c === 0) {
    db.prepare(
      "UPDATE jobs SET status = 'aborted', finished_at = COALESCE(finished_at, ?), error = 'Aborted before start' WHERE run_id = ? AND status IN ('queued','assigned')",
    ).run(now, runId);
    finalizeRun(ctx, runId);
  }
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
  // Claim aggregation.
  const claimed = db
    .prepare("UPDATE runs SET status = 'aggregating' WHERE id = ? AND status IN ('queued','running')")
    .run(runId);
  if (Number(claimed.changes) === 0) return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
  try {
    const results: RawRunData[] = [];
    for (const j of jobs) {
      if (j.result_json) {
        try {
          results.push(JSON.parse(j.result_json) as RawRunData);
        } catch {
          /* skip corrupt result */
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
    const aborted = results.some((r) => r.aborted) || !!run.abort_requested;
    const abortReason = results.find((r) => r.aborted)?.abortReason ?? run.abort_reason ?? undefined;
    const startedAt = results.reduce(
      (min, r) => Math.min(min, r.startedAt || run.created_at),
      run.started_at ?? run.created_at,
    );
    const finishedAt = results.reduce((max, r) => Math.max(max, r.finishedAt || 0), Date.now());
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
    db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(
      `Could not build report: ${err instanceof Error ? err.message : String(err)}`.slice(0, 2000),
      Date.now(),
      runId,
    );
  }
  return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
}

let lastPruneAt = 0;

export function watchdog(ctx: SchedulerContext): void {
  const { db, config } = ctx;
  const now = Date.now();
  const staleCutoff = now - config.probeStaleMs;
  db.prepare("UPDATE probes SET status = 'stale' WHERE status = 'active' AND last_seen_at < ?").run(staleCutoff);

  // 1) Fail running jobs whose probe lease expired (probe crashed or lost connectivity).
  const expiredJobs = db
    .prepare("SELECT id, run_id FROM jobs WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?")
    .all(staleCutoff) as unknown as { id: string; run_id: string }[];
  for (const j of expiredJobs) {
    db.prepare("UPDATE jobs SET status = 'failed', error = 'Probe lease expired (probe went offline)', finished_at = ? WHERE id = ?").run(
      now,
      j.id,
    );
  }

  // 2) Fail any run past its hard deadline + grace period (including runs with wedged 'running' jobs).
  const stuck = db
    .prepare("SELECT * FROM runs WHERE status IN ('queued','running') AND deadline_at < ?")
    .all(now - config.testDeadlineGraceMs) as unknown as RunRow[];
  for (const run of stuck) {
    db.prepare(
      "UPDATE jobs SET abort_requested = 1, status = 'failed', error = 'Timed out', finished_at = ? WHERE run_id = ? AND status IN ('queued','assigned','running')",
    ).run(now, run.id);
    db.prepare(
      "UPDATE runs SET status = 'failed', error = 'The test timed out before all probes reported back. Check that probes are online and try again.', finished_at = ? WHERE id = ?",
    ).run(now, run.id);
  }

  // 3) Finalize any runs whose jobs are all done (e.g. after an abort or lease expiry).
  const pending = db
    .prepare("SELECT id FROM runs WHERE status IN ('queued','running','aggregating')")
    .all() as unknown as { id: string }[];
  for (const p of pending) finalizeRun(ctx, p.id);

  // 4) Periodic retention cleanup for ancient demo runs (>14 days beyond latest 500 demo runs) + stale offline probes (>7 days).
  if (now - lastPruneAt > 10 * 60_000) {
    lastPruneAt = now;
    const oldDemoCutoff = now - 14 * 24 * 60 * 60 * 1000;
    db.prepare(
      `DELETE FROM runs
       WHERE is_demo = 1
         AND status IN ('completed','failed','aborted')
         AND created_at < ?
         AND id NOT IN (SELECT id FROM runs WHERE is_demo = 1 ORDER BY created_at DESC LIMIT 500)`,
    ).run(oldDemoCutoff);
    const deadProbeCutoff = now - 7 * 24 * 60 * 60 * 1000;
    db.prepare(
      `DELETE FROM probes
       WHERE status = 'stale'
         AND last_seen_at < ?
         AND id NOT IN (SELECT DISTINCT probe_id FROM jobs WHERE status IN ('queued','running'))`,
    ).run(deadProbeCutoff);
  }
}

export function listRuns(ctx: SchedulerContext, userId: string, limit = 50): TestRunPublic[] {
  const rows = ctx.db
    .prepare('SELECT * FROM runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, Math.max(1, Math.min(100, limit))) as unknown as RunRow[];
  return rows.map(toRunPublic);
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
    } catch {
      report = undefined;
    }
  }
  return {
    run: toRunPublic(run),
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
  if (run.is_demo) throw new SchedulerError('DEMO_FIXED', 'Demo runs are always public.', 400);
  ctx.db.prepare('UPDATE runs SET visibility = ? WHERE id = ?').run(visibility, runId);
  return toRunPublic(ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow);
}

export function deleteRun(ctx: SchedulerContext, userId: string, runId: string): void {
  const run = ctx.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
  if (!run) throw new SchedulerError('NOT_FOUND', 'Run not found.', 404);
  if (run.user_id !== userId) throw new SchedulerError('FORBIDDEN', 'You do not own this run.', 403);
  ctx.db.prepare('UPDATE jobs SET abort_requested = 1 WHERE run_id = ?').run(runId);
  ctx.db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
}

export function demoRateCheck(ctx: SchedulerContext, ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const windowMs = ctx.config.demoRateLimitSeconds * 1000;
  if (windowMs <= 0) return { allowed: true, retryAfterSeconds: 0 };
  const bucket = demoHits.get(ip);
  const now = Date.now();
  const hits = (bucket ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= 1) {
    demoHits.set(ip, hits);
    return { allowed: false, retryAfterSeconds: Math.ceil((windowMs - (now - hits[0]!)) / 1000) };
  }
  hits.push(now);
  demoHits.set(ip, hits);
  if (demoHits.size > 5000) {
    for (const [k, v] of demoHits) {
      if (!v.some((t) => now - t < windowMs)) demoHits.delete(k);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
const demoHits = new Map<string, number[]>();

/** Give back the most recent quick-test slot (used when a request only polled a warming fleet). */
export function refundQuickTestHit(ip: string): void {
  const hits = quickHits.get(ip);
  if (hits && hits.length) {
    hits.pop();
    if (!hits.length) quickHits.delete(ip);
  }
}

export function quickTestRateCheck(ctx: SchedulerContext, ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const windowMs = ctx.config.quickRateLimitSeconds * 1000;
  if (windowMs <= 0) return { allowed: true, retryAfterSeconds: 0 };
  const bucket = quickHits.get(ip);
  const now = Date.now();
  const hits = (bucket ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= 1) {
    quickHits.set(ip, hits);
    return { allowed: false, retryAfterSeconds: Math.ceil((windowMs - (now - hits[0]!)) / 1000) };
  }
  hits.push(now);
  quickHits.set(ip, hits);
  if (quickHits.size > 5000) {
    for (const [k, v] of quickHits) {
      if (!v.some((t) => now - t < windowMs)) quickHits.delete(k);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
const quickHits = new Map<string, number[]>();

export function resetQuickTestHits(): void {
  quickHits.clear();
}

export function resetDemoHits(): void {
  demoHits.clear();
  quickHits.clear();
}
