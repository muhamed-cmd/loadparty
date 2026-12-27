import 'dotenv/config';
import { resolve } from 'node:path';
import { BRAND } from '../core/brand.js';
import { fleetFromEnv, type FleetConfig } from './fleet.js';

export type TrustProxyMode = 'auto' | 'cloudflare' | 'gcp-lb' | 'xff-rightmost' | 'xff-leftmost';

export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  dataDir: string;
  dbPath: string;
  nodeEnv: string;
  isProd: boolean;
  devAuth: boolean;
  /** True on a single-owner private instance: only OWNER_EMAIL may sign in or use tokens. */
  privateMode: boolean;
  /** Lowercased email of the only account allowed on a private instance. */
  ownerEmail?: string;
  /** Plan enforced for the owner account in private mode (default: agency, so a 7-day soak is not quota-blocked). */
  ownerPlan?: 'free' | 'pro' | 'agency';
  /** Shared access code required by the dev-email login when set. Required on a private instance with dev auth. */
  devAuthCode?: string;
  github: { clientId?: string; clientSecret?: string; enabled: boolean };
  sessionSecret: string;
  allowPrivateTargets: boolean;
  probeJoinToken: string;
  probeLocal: boolean;
  probeRegion: string;
  probeName: string;
  ipv4?: string;
  ipv6Prefix?: string;
  egressSources: string[];
  echoUrl?: string;
  crowdProvider: 'none' | 'gcp' | 'vultr';
  gcp?: { projectId?: string; regions: string[]; machineType: string; imageProject?: string; imageFamily?: string };
  vultr?: { apiKey?: string; snapshotId?: string; regions: string[] };
  demoEnabled: boolean;
  demoVisitors: number;
  demoHoldSeconds: number;
  demoRateLimitSeconds: number;
  demoMaxConcurrent: number;
  demoIpMode: 'auto' | 'crowd';
  /** Internal URL the embedded probe uses for the built-in demo target (defaults to PUBLIC_URL/demo-site/). */
  demoTargetUrl?: string;
  /** Egress sources used ONLY for demo runs (e.g. 127.0.0.1,::1 on a private instance whose public probe has no pool). */
  demoEgressSources: string[];
  /** Ownership proof is mandatory outside a local fixture. */
  requireDomainVerification: boolean;
  /** Allow anonymous visitors on non-private instances to trigger quick URL-only tests. */
  allowAnonymousQuickTest: boolean;
  quickVisitors: number;
  quickHoldSeconds: number;
  quickRampSeconds: number;
  quickRateLimitSeconds: number;
  /** One-click "50 EU visitors" preset: exactly `visitors` single-page-view sessions from `region`. */
  eu50: { region: string; visitors: number; rampSeconds: number; holdSeconds: number; label: string };
  /** On-demand probe VM (started by the preset, stopped when idle). Undefined = no fleet. */
  fleet?: FleetConfig;
  maxActiveTests: number;
  testDeadlineGraceMs: number;
  probeStaleMs: number;
  trustedProxyIps?: string[];
  trustProxy: boolean;
  trustProxyMode: TrustProxyMode;
  brand: typeof BRAND;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function csv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseTrustProxyMode(raw: string | undefined): TrustProxyMode {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'cloudflare' || v === 'gcp-lb' || v === 'xff-rightmost' || v === 'xff-leftmost') return v;
  return 'auto';
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const port = int(process.env.PORT, 4310);
  const host = process.env.HOST || '127.0.0.1';
  const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
  const dataDir = resolve(process.env.DATA_DIR || 'data');
  const githubClientId = process.env.GITHUB_CLIENT_ID?.trim();
  const githubClientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  const egressSources = csv(process.env.EGRESS_SOURCES);
  const devAuth = bool(process.env.DEV_AUTH, !isProd);
  const allowPrivateTargets = bool(process.env.ALLOW_PRIVATE_TARGETS, !isProd);
  const demoEnabled = bool(process.env.DEMO_ENABLED, true);
  const privateRequested = bool(process.env.PRIVATE_MODE, false);
  const ownerEmailRaw = process.env.OWNER_EMAIL?.trim().toLowerCase() || '';
  if (privateRequested && !ownerEmailRaw) {
    throw new Error('PRIVATE_MODE=true requires OWNER_EMAIL (the only account allowed to sign in).');
  }
  const ownerEmail = ownerEmailRaw || undefined;
  const privateMode = privateRequested || !!ownerEmail;
  const ownerPlanRaw = (process.env.OWNER_PLAN || '').trim().toLowerCase();
  const ownerPlan = ownerEmail
    ? ownerPlanRaw === 'free' || ownerPlanRaw === 'pro' || ownerPlanRaw === 'agency'
      ? ownerPlanRaw
      : 'agency'
    : undefined;
  const devAuthCode = process.env.DEV_AUTH_CODE?.trim() || undefined;
  if (privateMode && devAuth && !devAuthCode) {
    throw new Error('Private instance with DEV_AUTH=true requires DEV_AUTH_CODE (or set DEV_AUTH=false and configure GitHub OAuth).');
  }
  const resolvedEgressSources = egressSources.length ? egressSources : allowPrivateTargets ? [host === '::1' ? '::1' : '127.0.0.1'] : [];
  const demoEgressSources = csv(process.env.DEMO_EGRESS_SOURCES);
  const effectiveDemoEgress = demoEgressSources.length ? demoEgressSources : resolvedEgressSources;
  const demoIpMode: 'auto' | 'crowd' =
    process.env.DEMO_IP_MODE === 'crowd' || effectiveDemoEgress.length > 1 ? 'crowd' : 'auto';

  const crowdRaw = (process.env.CROWD_PROVIDER || '').trim().toLowerCase();
  const crowdProvider: Config['crowdProvider'] =
    crowdRaw === 'gcp' ? 'gcp' : crowdRaw === 'vultr' ? 'vultr' : 'none';

  const requireDomainVerification = bool(process.env.REQUIRE_DOMAIN_VERIFICATION, true);
  const allowAnonymousQuickTest = bool(process.env.ALLOW_ANONYMOUS_QUICK_TEST, false);

  const cfg: Config = {
    port,
    host,
    publicUrl,
    dataDir,
    dbPath: process.env.DATABASE_PATH || resolve(dataDir, 'loadparty.db'),
    nodeEnv,
    isProd,
    devAuth,
    privateMode,
    ownerEmail,
    ownerPlan,
    devAuthCode,
    github: {
      clientId: githubClientId,
      clientSecret: githubClientSecret,
      enabled: !!(githubClientId && githubClientSecret),
    },
    sessionSecret: process.env.SESSION_SECRET || '',
    allowPrivateTargets,
    probeJoinToken: process.env.PROBE_JOIN_TOKEN || 'dev-probe-join-token',
    probeLocal: bool(process.env.PROBE_LOCAL, !isProd),
    probeRegion: (process.env.PROBE_REGION || 'eu').toLowerCase(),
    probeName: process.env.PROBE_NAME || 'embedded-local',
    ipv4: process.env.PROBE_IPV4 || undefined,
    ipv6Prefix: process.env.PROBE_IPV6_PREFIX || undefined,
    egressSources: resolvedEgressSources,
    echoUrl: process.env.ECHO_URL || undefined,
    crowdProvider,
    gcp:
      crowdProvider === 'gcp'
        ? {
            projectId: process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || undefined,
            regions: csv(process.env.GCP_CROWD_REGIONS || 'us-east1,us-west1,europe-west1,europe-west4,asia-east1'),
            machineType: process.env.GCP_CROWD_MACHINE_TYPE || 'e2-medium',
            imageProject: process.env.GCP_CROWD_IMAGE_PROJECT || 'ubuntu-os-cloud',
            imageFamily: process.env.GCP_CROWD_IMAGE_FAMILY || 'ubuntu-2404-lts-amd64',
          }
        : undefined,
    vultr:
      crowdProvider === 'vultr'
        ? {
            apiKey: process.env.VULTR_API_KEY,
            snapshotId: process.env.VULTR_SNAPSHOT_ID,
            regions: csv(process.env.VULTR_REGIONS),
          }
        : undefined,
    demoEnabled,
    demoVisitors: Math.max(4, Math.min(40, int(process.env.DEMO_VISITORS, 24))),
    demoHoldSeconds: Math.max(8, Math.min(90, int(process.env.DEMO_HOLD_SECONDS, 20))),
    demoRateLimitSeconds: Math.max(0, int(process.env.DEMO_RATE_LIMIT_SECONDS, 60)),
    demoMaxConcurrent: Math.max(1, int(process.env.DEMO_MAX_CONCURRENT, 1)),
    demoIpMode,
    demoTargetUrl: process.env.DEMO_TARGET_URL?.trim() || undefined,
    demoEgressSources,
    requireDomainVerification,
    allowAnonymousQuickTest,
    quickVisitors: Math.max(4, Math.min(100, int(process.env.QUICK_TEST_VISITORS, 20))),
    quickHoldSeconds: Math.max(8, Math.min(90, int(process.env.QUICK_TEST_HOLD_SECONDS, 15))),
    quickRampSeconds: Math.max(0, Math.min(30, int(process.env.QUICK_TEST_RAMP_SECONDS, 4))),
    quickRateLimitSeconds: Math.max(0, int(process.env.QUICK_TEST_RATE_LIMIT_SECONDS, 15)),
    eu50: {
      region: (process.env.EU50_REGION || 'eu').trim().toLowerCase() || 'eu',
      visitors: Math.max(1, Math.min(200, int(process.env.EU50_VISITORS, 50))),
      rampSeconds: Math.max(0, Math.min(60, int(process.env.EU50_RAMP_SECONDS, 10))),
      holdSeconds: Math.max(5, Math.min(120, int(process.env.EU50_HOLD_SECONDS, 20))),
      label: process.env.EU50_LABEL?.trim() || '',
    },
    fleet: undefined, // Cloud mutations are not part of this release.
    maxActiveTests: Math.max(1, int(process.env.MAX_ACTIVE_TESTS, 6)),
    testDeadlineGraceMs: Math.max(10_000, int(process.env.TEST_DEADLINE_GRACE_MS, 30_000)),
    probeStaleMs: Math.max(5_000, int(process.env.PROBE_STALE_MS, 20_000)),
    trustedProxyIps: csv(process.env.TRUSTED_PROXY_IPS),
    trustProxy: bool(process.env.TRUST_PROXY, false),
    trustProxyMode: parseTrustProxyMode(process.env.TRUST_PROXY_MODE),
    brand: BRAND,
  };
  const merged: Config = { ...cfg, ...overrides };
  if (merged.privateMode && overrides.allowAnonymousQuickTest === undefined) {
    merged.allowAnonymousQuickTest = false;
  }
  if (overrides.demoIpMode === undefined) {
    const eff = merged.demoEgressSources.length ? merged.demoEgressSources : merged.egressSources;
    merged.demoIpMode = process.env.DEMO_IP_MODE === 'crowd' || eff.length > 1 ? 'crowd' : 'auto';
  }
  return merged;
}

/**
 * Fail closed on an invalid private configuration. Called at startup with the
 * final (post-override) config so a misconfigured instance never boots open.
 */
export function validatePrivateConfig(c: Config): void {
  const weak = (value: string | undefined): boolean =>
    !value || value.length < 16 || /replace-with|change-me|changeme|dev-probe-join-token/i.test(value);

  if (c.isProd && weak(c.probeJoinToken)) {
    throw new Error(
      'PROBE_JOIN_TOKEN must be a random secret of at least 16 characters in production (not the dev placeholder). Try: openssl rand -hex 24',
    );
  }
  if (c.isProd && c.sessionSecret && weak(c.sessionSecret)) {
    throw new Error(
      'SESSION_SECRET must be at least 16 characters (or left empty to auto-generate in SQLite). Try: openssl rand -hex 32',
    );
  }

  if (c.allowAnonymousQuickTest) throw new Error('Anonymous testing is restricted to the built-in demo. Disable ALLOW_ANONYMOUS_QUICK_TEST.');
  if (c.fleet) throw new Error('Automatic VM lifecycle is disabled. Connect a provisioned, isolated worker.');
  if (!c.isProd && (!['127.0.0.1', 'localhost', '::1'].includes(c.host) ||
      !['localhost','127.0.0.1','[::1]'].includes(new URL(c.publicUrl).hostname))) {
    throw new Error('Development mode requires a loopback listener and URL.');
  }
  if (c.isProd) {
    const url = new URL(c.publicUrl);
    if ((!c.requireDomainVerification && !c.privateMode) || c.allowPrivateTargets || c.probeLocal || (c.devAuth && !c.privateMode))
      throw new Error('Production requires verified public targets, isolated probes and no public developer login.');
    if (url.protocol !== 'https:' || c.publicUrl !== url.origin) throw new Error('Set PUBLIC_URL to the HTTPS origin.');
    if (!c.github.enabled && !c.devAuth) throw new Error('Configure authentication before starting production.');
    if (c.demoTargetUrl && c.demoTargetUrl !== c.publicUrl + '/demo-site/') throw new Error('Demo URL must be the built-in fixture.');
    if (c.trustProxy && (!c.trustedProxyIps?.length || ['auto','xff-leftmost'].includes(c.trustProxyMode)))
      throw new Error('Use an explicit proxy mode and TRUSTED_PROXY_IPS.');
  }
  if (!c.privateMode) return;
  if (!c.ownerEmail) throw new Error('Private instance requires OWNER_EMAIL.');
  if (c.devAuth && !c.devAuthCode) {
    throw new Error(
      'Private instance with DEV_AUTH=true requires DEV_AUTH_CODE (or disable dev auth and configure GitHub OAuth).',
    );
  }
  if (!c.devAuth && !c.github.enabled) {
    throw new Error('Private instance has no sign-in method: enable DEV_AUTH + DEV_AUTH_CODE or configure GitHub OAuth.');
  }
  if (c.devAuth && weak(c.devAuthCode)) {
    throw new Error(
      'DEV_AUTH_CODE must be a random secret of at least 16 characters (not the example placeholder). Try: openssl rand -hex 24',
    );
  }
  if (weak(c.probeJoinToken)) {
    throw new Error(
      'PROBE_JOIN_TOKEN must be a random secret of at least 16 characters (not the example placeholder). Try: openssl rand -hex 24',
    );
  }
  if (c.sessionSecret && /replace-with|change-me|changeme/i.test(c.sessionSecret)) {
    throw new Error('SESSION_SECRET contains an example placeholder. Generate a real secret with: openssl rand -hex 32');
  }
}
