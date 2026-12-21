/**
 * Client-side brand fallbacks. The authoritative values arrive from `GET /api/meta`
 * (`MetaResponse.brand`) and `GET /api/auth/me` (`MeResponse.brand`); these mirror
 * `src/core/brand.ts` so the app renders correctly before/without the API.
 */
import type { PlanLimits } from '@core/types';

export const BRAND = {
  name: 'LoadParty',
  short: 'LoadParty',
  tagline: 'Meet your first 40 visitors before launch day does.',
  description:
    'Open-source crowd load test: 40 real visitors from different IPs hit your site at once, then a plain-English report shows what broke and what to fix.',
  version: '0.1.0',
  repo: 'https://github.com/muhamed-cmd/loadparty',
  verificationMeta: 'loadparty-site-verification',
  verificationDnsPrefix: '_loadparty',
  verificationWellKnown: '/.well-known/loadparty.txt',
  tokenPrefix: 'lp_',
} as const;

/** Hosted pricing fallbacks when `/api/meta` is unavailable. Matches `src/core/profiles.ts`. */
export const STATIC_PLANS: PlanLimits[] = [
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
} as const;

export const GITHUB_REPO = BRAND.repo;
