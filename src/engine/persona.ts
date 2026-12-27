/**
 * Region-aware, per-session browser personas.
 *
 * Every session presents one internally consistent, current Chrome identity:
 * the User-Agent string, UA Client Hints (Sec-CH-UA / navigator.userAgentData),
 * navigator.platform, Accept-Language / navigator.languages, locale, timezone,
 * viewport and device scale factor all agree with each other and with the
 * probe's region (an EU probe presents European locales and timezones).
 *
 * Headless Chromium otherwise leaks "HeadlessChrome" in Sec-CH-UA while the
 * UA string claims regular Chrome, and reports Linux in navigator.platform —
 * an inconsistent fingerprint that WAFs commonly answer with 403s.
 */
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
  /** navigator.platform value (Win32, MacIntel, Linux x86_64, Linux armv81). */
  navigatorPlatform: string;
  /** UA Client Hints metadata for Emulation.setUserAgentOverride. */
  userAgentMetadata: {
    brands: { brand: string; version: string }[];
    fullVersionList: { brand: string; version: string }[];
    fullVersion: string;
    platform: string;
    platformVersion: string;
    architecture: string;
    model: string;
    mobile: boolean;
    bitness: string;
    wow64: boolean;
  };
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
  uaToken: string;
  navigatorPlatform: string;
  chPlatform: string;
  platformVersions: string[];
  viewports: { w: number; h: number; sw: number; sh: number; dsf: number }[];
  weight: number;
}

const DESKTOP_PLATFORMS: DesktopPlatform[] = [
  {
    label: 'Windows',
    uaToken: 'Windows NT 10.0; Win64; x64',
    navigatorPlatform: 'Win32',
    chPlatform: 'Windows',
    platformVersions: ['15.0.0', '19.0.0', '10.0.0'],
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
    uaToken: 'Macintosh; Intel Mac OS X 10_15_7',
    navigatorPlatform: 'MacIntel',
    chPlatform: 'macOS',
    platformVersions: ['14.6.1', '15.1.0', '13.6.9'],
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
    uaToken: 'X11; Linux x86_64',
    navigatorPlatform: 'Linux x86_64',
    chPlatform: 'Linux',
    platformVersions: ['6.8.0', '6.5.0'],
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

/** Parse the real Chromium major/full version (e.g. "131.0.6778.33"), falling back to a sane default. */
export function chromeVersionFrom(browserVersion: string | undefined): { major: string; full: string } {
  const m = /(\d+)\.(\d+)\.(\d+)\.(\d+)/.exec(browserVersion ?? '');
  if (!m) return { major: '131', full: '131.0.6778.85' };
  return { major: m[1]!, full: `${m[1]}.${m[2]}.${m[3]}.${m[4]}` };
}

/** GREASE brand used by real Chrome builds; its exact form rotates with the major version. */
function greaseBrand(major: number): { brand: string; version: string } {
  const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const versions = ['8', '99', '24'];
  const c1 = chars[major % chars.length]!;
  const c2 = chars[(major + 1) % chars.length]!;
  return { brand: `Not${c1}A${c2}Brand`, version: versions[major % versions.length]! };
}

function brandLists(major: string, full: string): {
  brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[];
} {
  const grease = greaseBrand(Number(major) || 131);
  return {
    brands: [
      { brand: 'Google Chrome', version: major },
      { brand: 'Chromium', version: major },
      grease,
    ],
    fullVersionList: [
      { brand: 'Google Chrome', version: full },
      { brand: 'Chromium', version: full },
      { brand: grease.brand, version: `${grease.version}.0.0.0` },
    ],
  };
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
  const { major, full } = chromeVersionFrom(input.browserVersion);
  const loc = weighted(regionPool(input.region), rnd);
  const { brands, fullVersionList } = brandLists(major, full);

  if (input.device === 'mobile') {
    const dev = weighted(MOBILE_DEVICES, rnd);
    return {
      device: 'mobile',
      // Chrome's reduced UA string always reports "Android 10; K"; real model/version live in Client Hints.
      userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
      navigatorPlatform: 'Linux armv81',
      userAgentMetadata: {
        brands,
        fullVersionList,
        fullVersion: full,
        platform: 'Android',
        platformVersion: dev.androidVersion,
        architecture: '',
        model: dev.model,
        mobile: true,
        bitness: '',
        wow64: false,
      },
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
    userAgent: `Mozilla/5.0 (${plat.uaToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    navigatorPlatform: plat.navigatorPlatform,
    userAgentMetadata: {
      brands,
      fullVersionList,
      fullVersion: full,
      platform: plat.chPlatform,
      platformVersion: pick(plat.platformVersions, rnd),
      architecture: plat.label === 'macOS' && rnd() < 0.6 ? 'arm' : 'x86',
      model: '',
      mobile: false,
      bitness: '64',
      wow64: false,
    },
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

/** "de-DE,de;q=0.9,en-US;q=0.8" -> "de-DE,de,en-US" (CDP adds q-values itself). */
export function cdpLanguageList(acceptLanguage: string): string {
  return acceptLanguage
    .split(',')
    .map((part) => part.split(';')[0]!.trim())
    .filter(Boolean)
    .join(',');
}

/** Parameters for CDP Emulation.setUserAgentOverride / Network.setUserAgentOverride. */
export function userAgentOverride(p: BrowserPersona): {
  userAgent: string;
  acceptLanguage: string;
  platform: string;
  userAgentMetadata: BrowserPersona['userAgentMetadata'];
} {
  return {
    userAgent: p.userAgent,
    acceptLanguage: cdpLanguageList(p.acceptLanguage),
    platform: p.navigatorPlatform,
    userAgentMetadata: p.userAgentMetadata,
  };
}
