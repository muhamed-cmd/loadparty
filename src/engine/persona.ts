/* Synthetic viewport, timezone and locale profiles. All traffic keeps the same bot identity. */
import { BRAND } from '../core/brand.js';
import type { DeviceClass } from '../core/types.js';

export interface PersonaLocale {
  locale: string;
  timezoneId: string;
  acceptLanguage: string;
  /** Relative weight inside its region pool. */
  weight: number;
}

export interface BrowserPersona {
  device: DeviceClass;
  userAgent: string;
  locale: string;
  timezoneId: string;
  acceptLanguage: string;
  viewport: { width: number; height: number };
  screen: { width: number; height: number };
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  /** Short label for reports, e.g. "Windows". */
  platformLabel: string;
}

const al = (primary: string, base: string): string =>
  primary === 'en-US'
    ? 'en-US,en;q=0.9'
    : primary.startsWith('en-')
      ? `${primary},en;q=0.9,en-US;q=0.8`
      : `${primary},${base};q=0.9,en-US;q=0.8,en;q=0.7`;

export const REGION_LOCALES: Record<string, PersonaLocale[]> = {
  eu: [
    { locale: 'de-DE', timezoneId: 'Europe/Berlin', acceptLanguage: al('de-DE', 'de'), weight: 30 },
    { locale: 'fr-FR', timezoneId: 'Europe/Paris', acceptLanguage: al('fr-FR', 'fr'), weight: 14 },
    { locale: 'en-GB', timezoneId: 'Europe/London', acceptLanguage: al('en-GB', 'en'), weight: 12 },
    { locale: 'nl-NL', timezoneId: 'Europe/Amsterdam', acceptLanguage: al('nl-NL', 'nl'), weight: 9 },
    { locale: 'es-ES', timezoneId: 'Europe/Madrid', acceptLanguage: al('es-ES', 'es'), weight: 8 },
    { locale: 'it-IT', timezoneId: 'Europe/Rome', acceptLanguage: al('it-IT', 'it'), weight: 8 },
    { locale: 'pl-PL', timezoneId: 'Europe/Warsaw', acceptLanguage: al('pl-PL', 'pl'), weight: 6 },
    { locale: 'de-AT', timezoneId: 'Europe/Vienna', acceptLanguage: al('de-AT', 'de'), weight: 4 },
    { locale: 'sv-SE', timezoneId: 'Europe/Stockholm', acceptLanguage: al('sv-SE', 'sv'), weight: 3 },
    { locale: 'en-IE', timezoneId: 'Europe/Dublin', acceptLanguage: al('en-IE', 'en'), weight: 3 },
    { locale: 'pt-PT', timezoneId: 'Europe/Lisbon', acceptLanguage: al('pt-PT', 'pt'), weight: 3 },
  ],
  us: [
    { locale: 'en-US', timezoneId: 'America/New_York', acceptLanguage: al('en-US', 'en'), weight: 50 },
    { locale: 'en-US', timezoneId: 'America/Chicago', acceptLanguage: al('en-US', 'en'), weight: 25 },
    { locale: 'en-US', timezoneId: 'America/Denver', acceptLanguage: al('en-US', 'en'), weight: 7 },
    { locale: 'en-US', timezoneId: 'America/Los_Angeles', acceptLanguage: al('en-US', 'en'), weight: 18 },
  ],
  apac: [
    { locale: 'en-SG', timezoneId: 'Asia/Singapore', acceptLanguage: al('en-SG', 'en'), weight: 30 },
    { locale: 'ja-JP', timezoneId: 'Asia/Tokyo', acceptLanguage: al('ja-JP', 'ja'), weight: 25 },
    { locale: 'en-AU', timezoneId: 'Australia/Sydney', acceptLanguage: al('en-AU', 'en'), weight: 25 },
    { locale: 'en-IN', timezoneId: 'Asia/Kolkata', acceptLanguage: al('en-IN', 'en'), weight: 20 },
  ],
};

/** Region labels that map onto the pools above. */
export function regionPool(region: string): PersonaLocale[] {
  const r = (region || '').toLowerCase();
  if (REGION_LOCALES[r]) return REGION_LOCALES[r]!;
  if (/^(eu|europe)/.test(r)) return REGION_LOCALES.eu!;
  if (/^(ap|asia|apac|au|jp|sg|in)/.test(r)) return REGION_LOCALES.apac!;
  return REGION_LOCALES.us!;
}

interface DesktopPlatform {
  label: string;
  viewports: { w: number; h: number; sw: number; sh: number; dsf: number }[];
  weight: number;
}

const DESKTOP_PLATFORMS: DesktopPlatform[] = [
  {
    label: 'Windows',
    viewports: [
      { w: 1920, h: 945, sw: 1920, sh: 1080, dsf: 1 },
      { w: 1536, h: 730, sw: 1536, sh: 864, dsf: 1.25 },
      { w: 1366, h: 641, sw: 1366, sh: 768, dsf: 1 },
      { w: 1280, h: 585, sw: 1280, sh: 720, dsf: 1.5 },
      { w: 1600, h: 765, sw: 1600, sh: 900, dsf: 1 },
      { w: 2560, h: 1305, sw: 2560, sh: 1440, dsf: 1 },
    ],
    weight: 64,
  },
  {
    label: 'macOS',
    viewports: [
      { w: 1440, h: 789, sw: 1440, sh: 900, dsf: 2 },
      { w: 1512, h: 857, sw: 1512, sh: 982, dsf: 2 },
      { w: 1728, h: 992, sw: 1728, sh: 1117, dsf: 2 },
      { w: 1280, h: 689, sw: 1280, sh: 800, dsf: 2 },
    ],
    weight: 29,
  },
  {
    label: 'Linux',
    viewports: [
      { w: 1920, h: 963, sw: 1920, sh: 1080, dsf: 1 },
      { w: 1366, h: 657, sw: 1366, sh: 768, dsf: 1 },
    ],
    weight: 7,
  },
];

interface MobileDevice {
  model: string;
  androidVersion: string;
  w: number;
  h: number;
  dsf: number;
  weight: number;
}

const MOBILE_DEVICES: MobileDevice[] = [
  { model: 'Pixel 8', androidVersion: '15.0.0', w: 412, h: 915, dsf: 2.625, weight: 18 },
  { model: 'Pixel 7', androidVersion: '14.0.0', w: 412, h: 915, dsf: 2.625, weight: 14 },
  { model: 'SM-S921B', androidVersion: '14.0.0', w: 384, h: 832, dsf: 2.8125, weight: 22 },
  { model: 'SM-A546B', androidVersion: '14.0.0', w: 384, h: 854, dsf: 2.8125, weight: 22 },
  { model: 'SM-G991B', androidVersion: '13.0.0', w: 360, h: 800, dsf: 3, weight: 12 },
  { model: '2311DRK48G', androidVersion: '14.0.0', w: 393, h: 873, dsf: 2.75, weight: 12 },
];

/** FNV-1a 32-bit string hash. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic mulberry32 PRNG so a session's persona is reproducible from its seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted<T extends { weight: number }>(items: T[], rnd: () => number): T {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let x = rnd() * total;
  for (const item of items) {
    x -= item.weight;
    if (x < 0) return item;
  }
  return items[items.length - 1]!;
}

function pick<T>(items: T[], rnd: () => number): T {
  return items[Math.floor(rnd() * items.length) % items.length]!;
}

export interface PersonaInput {
  region: string;
  device: DeviceClass;
  /** Stable seed, e.g. `${runId}:${visitorIndex}:${sessionIndex}`. */
  seed: string;
  /** Chromium version string from browser.version(). */
  browserVersion?: string;
}

export function pickPersona(input: PersonaInput): BrowserPersona {
  const rnd = seededRandom(hashSeed(`${input.seed}|${input.region}|${input.device}`));

  const loc = weighted(regionPool(input.region), rnd);


  if (input.device === 'mobile') {
    const dev = weighted(MOBILE_DEVICES, rnd);
    return {
      device: 'mobile',
      userAgent: BRAND.botUa,
      locale: loc.locale,
      timezoneId: loc.timezoneId,
      acceptLanguage: loc.acceptLanguage,
      viewport: { width: dev.w, height: dev.h },
      screen: { width: dev.w, height: dev.h },
      deviceScaleFactor: dev.dsf,
      isMobile: true,
      hasTouch: true,
      platformLabel: 'Android',
    };
  }

  const plat = weighted(DESKTOP_PLATFORMS, rnd);
  const vp = pick(plat.viewports, rnd);
  return {
    device: 'desktop',
    userAgent: BRAND.botUa,
    locale: loc.locale,
    timezoneId: loc.timezoneId,
    acceptLanguage: loc.acceptLanguage,
    viewport: { width: vp.w, height: vp.h },
    screen: { width: vp.sw, height: vp.sh },
    deviceScaleFactor: vp.dsf,
    isMobile: false,
    hasTouch: false,
    platformLabel: plat.label,
  };
}

