/**
 * Egress planning and verification.
 *
 * Resolves which source-IP strategy actually runs (probe/crowd/ipv6/byop),
 * validates bindability, starts one local forward proxy per bindable source,
 * and verifies each unique source through the IP echo endpoint.
 */
import net from 'node:net';
import { canonicalizeIp } from '../core/net-safety.js';
import type { EgressInfo, IpMode, IpModeUsed, JobSpec } from '../core/types.js';
import {
  csvEnv,
  createEgressProxy,
  generateIpv6FromPrefix,
  isBindable,
  redactProxyUrl,
  requestVia,
  type EgressProxy,
  type ViaOptions,
} from './support.js';

export interface TargetInfo {
  url: string;
  host: string;
  addresses: string[];
  hasIpv6: boolean;
}

export interface EgressEntry {
  info: EgressInfo;
  kind: 'direct' | 'bind' | 'proxy';
  localAddress?: string;
  /** Local forward-proxy URL for `bind` (browser contexts route through it). */
  proxyServer?: string;
  /** Remote proxy URL for `byop`. */
  proxyUrl?: string;
  proxyUsername?: string;
  proxyPassword?: string;
  /** Handles to close at the end of the run. */
  proxyHandle?: EgressProxy;
}

export interface EgressPlan {
  mode: IpModeUsed;
  entries: EgressEntry[];
  warnings: string[];
}

interface Env {
  EGRESS_SOURCES?: string;
  PROBE_IPV6_PREFIX?: string;
}

function directPlan(region: string): EgressPlan {
  return {
    mode: 'probe',
    entries: [
      {
        info: { source: 'probe-direct', family: 'v4', verified: false, region, role: 'probe' },
        kind: 'direct',
      },
    ],
    warnings: [],
  };
}

function proxyPlan(job: JobSpec, region: string): EgressPlan {
  const proxies = (job.proxyUrls ?? []).map((s) => s.trim()).filter(Boolean);
  if (!proxies.length) {
    return {
      ...directPlan(region),
      warnings: ['BYOP requested but no proxyUrls were provided; falling back to the probe IP.'],
    };
  }
  const entries: EgressEntry[] = [];
  const warnings: string[] = [];
  for (const proxyUrl of proxies) {
    try {
      const u = new URL(proxyUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        warnings.push(`Ignoring unsupported proxy protocol (${u.protocol}): ${redactProxyUrl(proxyUrl)}`);
        continue;
      }
      entries.push({
        info: { source: redactProxyUrl(proxyUrl), family: 'v4', verified: false, region, role: 'byop' },
        kind: 'proxy',
        proxyUrl,
        proxyUsername: u.username ? decodeURIComponent(u.username) : undefined,
        proxyPassword: u.password ? decodeURIComponent(u.password) : undefined,
      });
    } catch {
      warnings.push(`Ignoring invalid proxy URL: ${redactProxyUrl(proxyUrl)}`);
    }
  }
  if (!entries.length) {
    return { ...directPlan(region), warnings: [...warnings, 'No valid proxyUrls; falling back to the probe IP.'] };
  }
  return { mode: 'byop', entries, warnings };
}

function bindEntries(addresses: string[], role: 'crowd' | 'ipv6', region: string): EgressEntry[] {
  return addresses.map((addr) => {
    const family: 'v4' | 'v6' = net.isIPv6(addr) ? 'v6' : 'v4';
    return {
      info: { source: addr, family, verified: false, region, role },
      kind: 'bind' as const,
      localAddress: addr,
    };
  });
}

export async function planEgress(job: JobSpec, target: TargetInfo, env: Env = process.env): Promise<EgressPlan> {
  const region = job.region;
  const ipMode: IpMode = job.ipMode;
  // Per-job override keeps demo loopback sources from leaking into real-target runs.
  const egressSources = job.egressSources?.length ? job.egressSources : csvEnv(env.EGRESS_SOURCES);
  const ipv6Prefix = env.PROBE_IPV6_PREFIX?.trim();
  const bindable = async (ips: string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const ip of ips) {
      if (await isBindable(ip)) out.push(ip);
    }
    return out;
  };

  if (ipMode === 'probe') return directPlan(region);
  if (ipMode === 'byop') return proxyPlan(job, region);

  if (ipMode === 'crowd') {
    const usable = await bindable(egressSources);
    if (!usable.length) {
      return {
        ...directPlan(region),
        warnings: ['Crowd mode: no bindable EGRESS_SOURCES; falling back to the probe IP.'],
      };
    }
    return { mode: 'crowd', entries: bindEntries(usable, 'crowd', region), warnings: [] };
  }

  if (ipMode === 'ipv6') {
    const warnings: string[] = [];
    let addresses: string[] = [];
    if (ipv6Prefix) {
      try {
        addresses = generateIpv6FromPrefix(ipv6Prefix, Math.max(1, job.visitors));
      } catch (err) {
        warnings.push(`Invalid PROBE_IPV6_PREFIX: ${(err as Error).message}`);
      }
    }
    if (!addresses.length) addresses = egressSources.filter((s) => net.isIPv6(s));
    if (addresses.length) {
      const usable = await bindable(addresses);
      if (usable.length) return { mode: 'ipv6', entries: bindEntries(usable, 'ipv6', region), warnings };
      warnings.push('ipv6 mode: generated/configured IPv6 sources are not bindable.');
    }
    const v4 = await bindable(egressSources.filter((s) => net.isIPv4(s)));
    if (v4.length) {
      warnings.push('ipv6 mode fell back to EGRESS_SOURCES (IPv4).');
      return { mode: 'crowd', entries: bindEntries(v4, 'crowd', region), warnings };
    }
    warnings.push('ipv6 mode: no usable sources; falling back to the probe IP.');
    return { ...directPlan(region), warnings };
  }

  // auto: use IPv6 pool only when the target has AAAA and such env exists.
  if (target.hasIpv6) {
    const warnings: string[] = [];
    let addresses: string[] = [];
    if (ipv6Prefix) {
      try {
        addresses = generateIpv6FromPrefix(ipv6Prefix, Math.max(1, job.visitors));
      } catch {
        /* fall through */
      }
    }
    if (!addresses.length) addresses = egressSources.filter((s) => net.isIPv6(s));
    if (addresses.length) {
      const usable = await bindable(addresses);
      if (usable.length) return { mode: 'ipv6', entries: bindEntries(usable, 'ipv6', region), warnings };
    }
  }
  return directPlan(region);
}

/** Start local proxies for bind entries and fill their proxyServer URL. */
export async function startBindProxies(plan: EgressPlan, allowPrivateTargets = true): Promise<string[]> {
  const warnings: string[] = [];
  for (const entry of plan.entries) {
    if (entry.kind !== 'bind' || !entry.localAddress) continue;
    try {
      const proxy = await createEgressProxy(entry.localAddress, { allowPrivateTargets });
      entry.proxyHandle = proxy;
      entry.proxyServer = proxy.url;
    } catch (err) {
      warnings.push(`Could not start egress proxy for ${entry.localAddress}: ${(err as Error).message}`);
      entry.kind = 'direct';
      entry.localAddress = undefined;
    }
  }
  return warnings;
}

/** Build the transport options for a request through one egress entry. */
export function viaFor(entry: EgressEntry): ViaOptions {
  if (entry.kind === 'bind' && entry.proxyServer) return { proxy: entry.proxyServer };
  if (entry.kind === 'proxy' && entry.proxyUrl) return { proxy: entry.proxyUrl };
  return {};
}

/** Build the transport options for the protocol engine (direct source binding). */
export function protocolViaFor(entry: EgressEntry): ViaOptions {
  if (entry.kind === 'bind' && entry.localAddress) return { localAddress: entry.localAddress };
  if (entry.kind === 'proxy' && entry.proxyUrl) return { proxy: entry.proxyUrl };
  return {};
}

interface EchoResult {
  observedIp?: string;
  ok: boolean;
  error?: string;
}

async function echoOnce(echoUrl: string, via: ViaOptions): Promise<EchoResult> {
  try {
    const res = await requestVia(echoUrl, {
      method: 'GET',
      headers: { accept: 'application/json,text/plain,*/*', 'accept-encoding': 'identity' },
      via,
      timeoutMs: 10_000,
    });
    if (res.status >= 400) return { ok: false, error: `echo returned HTTP ${res.status}` };
    const text = res.body.toString('utf8').trim();
    let ip: string | undefined;
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      ip = (j.ip ?? j.source ?? j.address) as string | undefined;
    } catch {
      ip = text;
    }
    ip = ip ? ip.replace(/^\[|\]$/g, '').trim() : undefined;
    if (!ip) return { ok: false, error: `echo response had no IP (${text.slice(0, 80)})` };
    return { observedIp: ip, ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Verify every unique egress entry through the echo endpoint and fill the
 * EgressInfo. Returns warnings when verification fails.
 */
export async function verifyEgress(plan: EgressPlan, echoUrl: string): Promise<string[]> {
  const warnings: string[] = [];
  for (const entry of plan.entries) {
    // For bound entries, bind directly during echo verification if the echo endpoint
    // is a trusted local/control-plane endpoint and allowPrivateTargets blocked the proxy,
    // or route via the local egress proxy when reachable.
    let result = await echoOnce(echoUrl, viaFor(entry));
    if (!result.ok && entry.kind === 'bind' && entry.localAddress && /403|echo returned HTTP 403/i.test(result.error ?? '')) {
      result = await echoOnce(echoUrl, { localAddress: entry.localAddress });
    }
    if (result.ok) {
      const observed = result.observedIp!;
      const canonObserved = canonicalizeIp(observed);
      entry.info.observedIp = observed;
      const isNativeV6 = net.isIPv6(observed) && !observed.toLowerCase().startsWith('::ffff:');
      entry.info.family = isNativeV6 ? 'v6' : entry.info.family === 'v6' && net.isIPv6(canonObserved) ? 'v6' : 'v4';
      if (entry.kind === 'bind') {
        entry.info.verified =
          canonObserved === canonicalizeIp(entry.info.source) ||
          (entry.localAddress != null && canonObserved === canonicalizeIp(entry.localAddress));
      } else {
        // Direct probe and BYOP proxies have no fixed expected IP; echo success proves egress.
        entry.info.verified = true;
      }
    } else {
      entry.info.verified = false;
      warnings.push(`Egress ${entry.info.source} (${entry.info.role}) could not be verified: ${result.error}`);
    }
  }
  return warnings;
}

export function collectEgressInfo(plan: EgressPlan): EgressInfo[] {
  return plan.entries.map((e) => ({ ...e.info }));
}
