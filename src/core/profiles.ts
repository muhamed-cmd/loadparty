import type {
  AbortPolicy,
  IpMode,
  PlanLimits,
  PlanName,
  ProfileName,
  ResolvedProfile,
  TestMode,
} from './types.js';

export const DEFAULT_ABORT: AbortPolicy = { errorRate: 0.15, p95TtfbMs: 10_000, windowSeconds: 10 };
export const GLOBAL_MAX_VISITORS = 1000;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const PLANS: PlanLimits[] = [
  {
    name: 'free',
    label: 'Free',
    priceMonthly: 0,
    priceLabel: '$0',
    maxVisitors: 40,
    maxHoldSeconds: 180,
    maxRampSeconds: 60,
    maxRegions: 2,
    maxTestsPerMonth: 3,
    allowCrowd: false,
    allowScale: false,
    allowCustomIpMode: false,
    retentionDays: 30,
    blurb: '3 launch tests a month, 40 real visitors, 2 regions. Enough to know if you survive launch day.',
  },
  {
    name: 'pro',
    label: 'Founder',
    priceMonthly: 19,
    priceLabel: '$19/mo',
    maxVisitors: 500,
    maxHoldSeconds: 600,
    maxRampSeconds: 120,
    maxRegions: 4,
    maxTestsPerMonth: 50,
    allowCrowd: true,
    allowScale: true,
    allowCustomIpMode: true,
    retentionDays: 365,
    blurb: 'Crowd IPv4 runs, hybrid 500-visitor tests, scheduled checks, history and CI budgets.',
  },
  {
    name: 'agency',
    label: 'Agency',
    priceMonthly: 79,
    priceLabel: '$79/mo',
    maxVisitors: 1000,
    maxHoldSeconds: 900,
    maxRampSeconds: 180,
    maxRegions: 6,
    maxTestsPerMonth: 200,
    allowCrowd: true,
    allowScale: true,
    allowCustomIpMode: true,
    retentionDays: 730,
    blurb: 'More sites, more tests, priority queue and white-label reports.',
  },
];

export const LAUNCH_PACK = {
  name: 'Launch Pack',
  price: 19,
  priceLabel: '$19 one-time',
  blurb:
    'One hero 40-IPv4 Crowd run (or 100–200 hybrid visitors), private report, copy-paste AI fix prompts and one re-test.',
};

export function planByName(name: PlanName): PlanLimits {
  return PLANS.find((p) => p.name === name) ?? PLANS[0]!;
}

export const PROFILE_DEFAULTS = {
  launch: { visitors: 40, rampSeconds: 30, holdSeconds: 120, downSeconds: 15 },
  crowd: { visitors: 40, rampSeconds: 30, holdSeconds: 60, downSeconds: 15 },
  scale: { visitors: 200, rampSeconds: 60, holdSeconds: 180, downSeconds: 30 },
} as const satisfies Record<ProfileName, { visitors: number; rampSeconds: number; holdSeconds: number; downSeconds: number }>;

export const TEST_DEFAULTS = {
  rampSeconds: 30,
  holdSeconds: 120,
  mobileShare: 0.3,
  coldCohort: 5,
  dwellSeconds: 8,
  thinkMinSeconds: 3,
  thinkMaxSeconds: 8,
  sessionTimeoutMs: 35_000,
};

export interface ResolveProfileOptions {
  visitors?: number;
  rampSeconds?: number;
  holdSeconds?: number;
  mobileShare?: number;
  ipMode?: IpMode;
  /** Sandbox limits for unverified preview URLs. */
  sandbox?: boolean;
  /** Demo runs get a lighter profile so the demo is quick and cheap. */
  demo?: boolean;
  /** Exact-count mode: each visitor runs at most N sessions (1 = one page view per visitor). */
  maxSessionsPerVisitor?: number;
  /** Retry a session once on a transient navigation failure. */
  retryTransient?: boolean;
}

export interface ResolveProfileResult {
  profile: ResolvedProfile;
  warnings: string[];
}

export function resolveProfile(
  name: ProfileName,
  opts: ResolveProfileOptions = {},
  plan: PlanLimits = planByName('pro'),
): ResolveProfileResult {
  const defaults = PROFILE_DEFAULTS[name];
  const warnings: string[] = [];

  let mode: TestMode;
  let browserVisitors: number;
  let protocolVisitors: number;
  let ipMode: IpMode = opts.ipMode ?? (name === 'crowd' ? 'crowd' : 'auto');

  if (name === 'scale') {
    mode = 'hybrid';
    const total = opts.visitors ?? defaults.visitors;
    browserVisitors = Math.max(4, Math.min(12, Math.round(total * 0.06)));
    if (total <= browserVisitors + 5) browserVisitors = Math.max(1, total - 10);
    protocolVisitors = Math.max(0, total - browserVisitors);
  } else {
    mode = name === 'crowd' ? 'crowd' : 'browser';
    browserVisitors = opts.visitors ?? defaults.visitors;
    protocolVisitors = 0;
  }

  let visitors = browserVisitors + protocolVisitors;
  let rampSeconds = opts.rampSeconds ?? defaults.rampSeconds;
  let holdSeconds = opts.holdSeconds ?? defaults.holdSeconds;
  let mobileShare = opts.mobileShare ?? TEST_DEFAULTS.mobileShare;
  let coldCohort = Math.min(TEST_DEFAULTS.coldCohort, browserVisitors);
  const downSeconds = defaults.downSeconds;
  const dwellSeconds = name === 'crowd' ? 15 : TEST_DEFAULTS.dwellSeconds;

  // Global and plan caps.
  const planMax = Math.min(plan.maxVisitors, GLOBAL_MAX_VISITORS);
  if (visitors > planMax) {
    warnings.push(`Visitors capped at ${planMax} for the ${plan.label} plan (requested ${visitors}).`);
    visitors = planMax;
    if (name === 'scale') {
      browserVisitors = Math.min(browserVisitors, Math.max(1, Math.round(planMax * 0.06)));
      protocolVisitors = Math.max(0, planMax - browserVisitors);
      visitors = browserVisitors + protocolVisitors;
    } else {
      browserVisitors = visitors;
    }
  }
  if (holdSeconds > plan.maxHoldSeconds) {
    warnings.push(`Hold time capped at ${plan.maxHoldSeconds}s for the ${plan.label} plan.`);
    holdSeconds = plan.maxHoldSeconds;
  }
  if (rampSeconds > plan.maxRampSeconds) {
    warnings.push(`Ramp capped at ${plan.maxRampSeconds}s for the ${plan.label} plan.`);
    rampSeconds = plan.maxRampSeconds;
  }
  if (name === 'crowd' && !plan.allowCrowd) {
    warnings.push('Crowd mode is a Founder feature; running with standard probe IPs.');
    ipMode = 'auto';
    mode = 'browser';
  }
  if (!opts.demo && !plan.allowCustomIpMode && !['auto', 'probe'].includes(ipMode)) {
    warnings.push(`Custom IP modes (${ipMode}) require the Founder plan; running with standard probe IPs.`);
    ipMode = 'auto';
  }
  if (name === 'scale' && !plan.allowScale) {
    throw new ProfileError('Scale tests (100–500 visitors) are available on the Founder plan. Free tests run 40 real browsers.');
  }

  if (opts.sandbox) {
    visitors = Math.min(visitors, 5);
    browserVisitors = visitors;
    protocolVisitors = 0;
    holdSeconds = Math.min(holdSeconds, 30);
    rampSeconds = Math.min(rampSeconds, 10);
    coldCohort = Math.min(2, browserVisitors);
    ipMode = 'probe';
    mode = 'browser';
    warnings.push('Sandbox run for an unverified preview URL: 5 visitors, 1 region, 30 seconds, private report.');
  }

  if (opts.demo) {
    visitors = Math.max(4, Math.min(opts.visitors ?? 24, 40));
    browserVisitors = visitors;
    protocolVisitors = 0;
    rampSeconds = Math.max(0, Math.min(opts.rampSeconds ?? 8, 20));
    holdSeconds = Math.max(8, Math.min(opts.holdSeconds ?? 20, 60));
    coldCohort = Math.min(4, visitors);
    ipMode = opts.ipMode ?? 'auto';
    mode = 'browser';
    mobileShare = 0.3;
    warnings.length = 0;
  }

  // Clamp inputs.
  visitors = Math.max(1, Math.round(visitors));
  browserVisitors = Math.max(0, Math.round(browserVisitors));
  protocolVisitors = Math.max(0, Math.round(protocolVisitors));
  if (browserVisitors + protocolVisitors !== visitors) {
    if (mode === 'browser' || mode === 'crowd') browserVisitors = visitors;
    else protocolVisitors = Math.max(0, visitors - browserVisitors);
    visitors = browserVisitors + protocolVisitors;
  }
  rampSeconds = Math.max(0, Math.round(rampSeconds));
  holdSeconds = Math.max(5, Math.round(holdSeconds));
  mobileShare = Math.min(1, Math.max(0, mobileShare));
  coldCohort = Math.min(coldCohort, browserVisitors);

  const abort: AbortPolicy = opts.demo
    ? { errorRate: 0.4, p95TtfbMs: 30_000, windowSeconds: 10 }
    : { ...DEFAULT_ABORT };

  return {
    profile: {
      name,
      mode,
      visitors,
      browserVisitors,
      protocolVisitors,
      rampSeconds,
      holdSeconds,
      downSeconds,
      mobileShare,
      coldCohort,
      dwellSeconds,
      thinkMinSeconds: TEST_DEFAULTS.thinkMinSeconds,
      thinkMaxSeconds: TEST_DEFAULTS.thinkMaxSeconds,
      ipMode,
      abort,
      sessionTimeoutMs: TEST_DEFAULTS.sessionTimeoutMs,
      ...(opts.maxSessionsPerVisitor && opts.maxSessionsPerVisitor > 0
        ? { maxSessionsPerVisitor: Math.max(1, Math.min(100, Math.round(opts.maxSessionsPerVisitor))) }
        : {}),
      ...(opts.retryTransient ? { retryTransient: true } : {}),
    },
    warnings,
  };
}

export class ProfileError extends Error {
  readonly code = 'PROFILE_LIMIT';
  constructor(message: string) {
    super(message);
    this.name = 'ProfileError';
  }
}

export function profileSupportsMode(name: ProfileName, plan: PlanLimits): boolean {
  if (name === 'crowd') return plan.allowCrowd;
  if (name === 'scale') return plan.allowScale;
  return true;
}

export function describeProfile(profile: ResolvedProfile): string {
  if (profile.mode === 'hybrid') {
    return `${profile.browserVisitors} real browsers + ${profile.protocolVisitors} protocol visitors`;
  }
  if (profile.mode === 'crowd') return `${profile.browserVisitors} crowd browser visitors`;
  return `${profile.browserVisitors} real browser visitors`;
}
