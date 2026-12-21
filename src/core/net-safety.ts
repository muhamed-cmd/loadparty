import { realpathSync } from 'node:fs';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

export function normalizeIpLiteral(ip: string): string {
  return ip.trim().replace(/^\[|\]$/g, '').split('%')[0]!;
}

export function isPrivateIPv4(ip: string): boolean {
  const clean = normalizeIpLiteral(ip);
  const parts = clean.split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast + reserved
  return false;
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Expand any valid IPv6 literal (including WHATWG URL hex-normalized IPv4-mapped
 * forms like `::ffff:a9fe:a9fe` or dotted forms like `::ffff:169.254.169.254`)
 * into 8 16-bit unsigned integers, or null if invalid.
 */
export function expandIpv6Words(ip: string): number[] | null {
  let clean = normalizeIpLiteral(ip).toLowerCase();
  if (!clean || !clean.includes(':')) return null;

  if (clean.includes('.')) {
    const lastColon = clean.lastIndexOf(':');
    const prefix = clean.slice(0, lastColon + 1);
    const v4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = (((octets[0]! << 8) | octets[1]!) >>> 0).toString(16);
    const lo = (((octets[2]! << 8) | octets[3]!) >>> 0).toString(16);
    clean = `${prefix}${hi}:${lo}`;
  }

  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 2 && missing < 1)) return null;

  const groups = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16) & 0xffff);
  }
  return words;
}

export function compressIpv6Words(words: number[]): string {
  const hex = words.map((w) => (w & 0xffff).toString(16));
  let bestStart = -1;
  let bestLen = 0;
  let i = 0;
  while (i < 8) {
    if (words[i] === 0) {
      let j = i;
      while (j < 8 && words[j] === 0) j++;
      if (j - i > bestLen) {
        bestLen = j - i;
        bestStart = i;
      }
      i = j;
    } else {
      i++;
    }
  }
  if (bestLen < 2) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLen).join(':');
  return `${left}::${right}`;
}

export function canonicalizeIp(ip: string): string {
  const clean = normalizeIpLiteral(ip);
  if (net.isIPv4(clean)) return clean;
  const words = expandIpv6Words(clean);
  if (words) {
    // Normalize ::ffff:w6:w7 IPv4-mapped addresses to dotted IPv4 when appropriate
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
      return wordsToIpv4(words[6]!, words[7]!);
    }
    return compressIpv6Words(words);
  }
  return clean.toLowerCase();
}

export function isPrivateIPv6(ip: string): boolean {
  const words = expandIpv6Words(ip);
  if (!words) return true;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];

  // ::/128 unspecified and ::1/128 loopback
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
    return isPrivateIPv4(wordsToIpv4(w6, w7));
  }
  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    return isPrivateIPv4(wordsToIpv4(w6, w7));
  }
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48 (RFC 6052 / RFC 8215)
  if (w0 === 0x0064 && w1 === 0xff9b && ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 0x0001)) {
    return isPrivateIPv4(wordsToIpv4(w6, w7));
  }
  // 6to4 2002::/16 embeds IPv4 in w1:w2
  if (w0 === 0x2002) {
    return isPrivateIPv4(wordsToIpv4(w1, w2));
  }
  // Teredo 2001:0000::/32, Benchmarking 2001:0002::/48, Documentation 2001:0db8::/32
  if (w0 === 0x2001 && (w1 === 0x0000 || (w1 === 0x0002 && w2 === 0x0000) || w1 === 0x0db8)) {
    return true;
  }
  // Discard-only 100::/64 (RFC 6666)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  // Unique Local fc00::/7, Link-Local fe80::/10, Multicast ff00::/8
  if ((w0 & 0xfe00) === 0xfc00) return true;
  if ((w0 & 0xffc0) === 0xfe80) return true;
  if ((w0 & 0xff00) === 0xff00) return true;
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const clean = normalizeIpLiteral(ip);
  if (net.isIPv4(clean)) return isPrivateIPv4(clean);
  if (net.isIPv6(clean) || expandIpv6Words(clean) !== null) return isPrivateIPv6(clean);
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal' ||
    h === 'metadata.goog' ||
    h.endsWith('.metadata.goog') ||
    h === 'metadata' ||
    h === 'instance-data'
  );
}

/**
 * Returns true if `candidateHost` is the exact same hostname as `baseHost` or
 * its direct `www.` counterpart. Prevents domain-verification and runtime
 * load-test bypasses via cross-domain HTTP 3xx redirects.
 */
export function isSameSiteHost(baseHost: string, candidateHost: string): boolean {
  const strip = (h: string) => h.trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  const a = strip(baseHost);
  const b = strip(candidateHost);
  return !!a && a === b;
}

/**
 * Reliable ESM entrypoint guard supporting symlinks (`npm`/`pnpm`/`npx` bin links),
 * relative paths, spaces, and Windows paths.
 */
export function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return metaUrl === pathToFileURL(realpathSync(entry)).href;
  } catch {
    try {
      return metaUrl === pathToFileURL(entry).href;
    } catch {
      return false;
    }
  }
}
