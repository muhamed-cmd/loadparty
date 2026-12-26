/**
 * Low-level helpers for the probe engine: networking, IP classification,
 * IPv6 prefix handling, the local egress forward-proxy, and HTTP transport
 * (direct with source binding, or via an HTTP/HTTPS CONNECT proxy for BYOP).
 *
 * Kept self-contained (depending only on `src/core`) so the engine has no
 * dependency on the server module.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import {
  compressIpv6Words,
  expandIpv6Words,
  isBlockedHostname,
  isPrivateAddress,
  isPrivateIPv4,
  isPrivateIPv6,
  normalizeIpLiteral,
} from '../core/net-safety.js';

export { isBlockedHostname, isPrivateAddress, isPrivateIPv4, isPrivateIPv6 };

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function sleepUntil(ts: number): Promise<void> {
  return sleep(Math.max(0, ts - Date.now()));
}

/** Nearest-rank percentile; null for an empty sample. */
export function p95(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil(0.95 * clean.length) - 1));
  return clean[idx]!;
}

export function normalizeIp(ip: string): string {
  return normalizeIpLiteral(ip);
}

export function isLoopback(ip: string): boolean {
  const clean = normalizeIp(ip);
  if (clean === '::1' || clean === '::') return true;
  if (net.isIPv4(clean)) return clean === '127.0.0.1' || clean.startsWith('127.');
  const words = expandIpv6Words(clean);
  if (words) {
    return (
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      ((words[5] === 0 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) ||
        (words[5] === 0xffff && (words[6]! >>> 8) === 127))
    );
  }
  return false;
}

/**
 * DNS lookup wrapper that rejects blocked hostnames and private/loopback/metadata
 * resolved addresses at socket-connect time (preventing TOCTOU DNS rebinding).
 */
export function createSafeLookup(): net.LookupFunction {
  return (hostname, options, callback) => {
    if (isBlockedHostname(hostname)) {
      callback(new Error(`Blocked private/metadata hostname: ${hostname}`), '', 4);
      return;
    }
    const opts = typeof options === 'number' ? { family: options } : { ...options };
    dns.lookup(hostname, opts, (err, address, family) => {
      if (err) {
        (callback as (e: NodeJS.ErrnoException | null, a?: unknown, f?: number) => void)(err);
        return;
      }
      if (Array.isArray(address)) {
        const bad = address.find((entry) => isPrivateAddress(entry.address));
        if (bad) {
          (callback as (e: Error) => void)(
            new Error(`DNS resolution for ${hostname} returned private address ${bad.address}`),
          );
          return;
        }
        (callback as (e: null, a: dns.LookupAddress[]) => void)(null, address);
        return;
      }
      if (typeof address === 'string' && isPrivateAddress(address)) {
        callback(new Error(`DNS resolution for ${hostname} returned private address ${address}`), '', family);
        return;
      }
      callback(null, address, family);
    });
  };
}

// ---------------------------------------------------------------------------
// IPv6 prefix -> distinct addresses (supports /64, GCE /96, etc.)
// ---------------------------------------------------------------------------

export function expandIpv6(ip: string): string[] {
  const words = expandIpv6Words(ip);
  if (!words) throw new Error(`invalid IPv6 address: ${ip}`);
  return words.map((w) => w.toString(16).padStart(4, '0'));
}

function bigIntToIpv6(v: bigint): string {
  const words: number[] = [];
  for (let i = 7; i >= 0; i--) words.push(Number((v >> BigInt(i * 16)) & 0xffffn));
  return compressIpv6Words(words);
}

/** Generate `count` distinct host addresses inside an IPv6 prefix (e.g. `2a01:4f9:abcd:1234::/64` or GCE `/96`). */
export function generateIpv6FromPrefix(prefix: string, count: number): string[] {
  const trimmed = prefix.trim();
  const slash = trimmed.indexOf('/');
  const netPart = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const lenStr = slash === -1 ? '64' : trimmed.slice(slash + 1);
  if (!/^\d+$/.test(lenStr)) throw new Error(`invalid IPv6 prefix length: ${prefix}`);
  const len = Number(lenStr);
  if (!Number.isInteger(len) || len < 0 || len > 128) {
    throw new Error(`invalid IPv6 prefix length: ${prefix}`);
  }
  if (!Number.isFinite(count) || count <= 0) return [];

  const groups = expandIpv6(netPart);
  let base = 0n;
  for (const g of groups) base = (base << 16n) | BigInt(parseInt(g, 16));
  const hostBits = 128 - len;
  if (hostBits === 0) return [bigIntToIpv6(base)];
  const maxHosts = hostBits >= 64 ? BigInt(count) : (1n << BigInt(hostBits)) - 1n;
  const limit = BigInt(Math.floor(count)) > maxHosts ? Number(maxHosts) : Math.floor(count);
  const mask = hostBits >= 128 ? (1n << 128n) - 1n : (1n << BigInt(hostBits)) - 1n;
  base = base & ~mask;
  const out: string[] = [];
  for (let i = 0; i < limit; i++) out.push(bigIntToIpv6(base + BigInt(i + 1)));
  return out;
}

export function csvEnv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Bindability
// ---------------------------------------------------------------------------

/** Attempt a real listen() on the address to prove the OS can bind it. */
export function trialBind(ip: string): Promise<boolean> {
  return new Promise((resolve) => {
    const clean = normalizeIp(ip);
    if (!net.isIP(clean)) return resolve(false);
    const server = net.createServer();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try {
        server.close();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    server.once('error', () => done(false));
    server.listen(0, clean, () => done(true));
  });
}

export async function isBindable(ip: string): Promise<boolean> {
  const clean = normalizeIp(ip);
  if (!net.isIP(clean)) return false;
  if (isLoopback(clean)) return true;
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (normalizeIp(info.address) === clean) return true;
    }
  }
  // Public addresses (e.g. IPv6 /64 AnyIP) may not be listed per-interface; trial bind.
  return trialBind(clean);
}

// ---------------------------------------------------------------------------
// Local forward proxy (binds outbound socket to `localAddress`).
// Chromium routes per-context traffic through this so each visitor egresses
// from a distinct source IP. Supports absolute-form HTTP and CONNECT (HTTPS).
// ---------------------------------------------------------------------------

export interface EgressProxy {
  port: number;
  url: string;
  close(): Promise<void>;
}

export interface EgressProxyOptions {
  targetUrl: string;
  allowPrivateTargets?: boolean;
  socketTimeoutMs?: number;
}

function parseConnectAuthority(rawTarget: string): { host: string; port: number } | null {
  const target = rawTarget.trim().split(' ')[0] ?? '';
  if (!target) return null;
  let host: string;
  let port = 443;
  if (target.startsWith('[')) {
    const m = target.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (!m) return null;
    host = m[1]!;
    if (m[2]) port = Number(m[2]);
  } else {
    const idx = target.lastIndexOf(':');
    if (idx > 0 && !target.slice(0, idx).includes(':')) {
      host = target.slice(0, idx);
      port = Number(target.slice(idx + 1));
    } else {
      host = target;
    }
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

export function approvedTunnel(target: URL, host: string, port: number): boolean {
  return target.protocol === 'https:' && normalizeIp(target.hostname) === host.toLowerCase() &&
    port === Number(target.port || 443);
}

export function createEgressProxy(localAddress: string, opts: EgressProxyOptions): Promise<EgressProxy> {
  const clean = normalizeIp(localAddress);
  const family: 4 | 6 = net.isIPv6(clean) ? 6 : 4;
  const approved = new URL(opts.targetUrl);
  const allowPrivateTargets = opts.allowPrivateTargets === true;
  const socketTimeoutMs = opts.socketTimeoutMs ?? 45_000;
  const lookup = allowPrivateTargets ? undefined : createSafeLookup();
  const sockets = new Set<net.Socket>();

  const trackSocket = (sock: net.Socket): void => {
    if (sockets.has(sock)) return;
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
  };

  const isTargetForbidden = (hostname: string): boolean => {
    if (allowPrivateTargets) return false;
    const stripped = normalizeIp(hostname);
    if (isBlockedHostname(stripped)) return true;
    if (net.isIP(stripped) && isPrivateAddress(stripped)) return true;
    return false;
  };

  const proxy = http.createServer((req, res) => {
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400);
      res.end('bad request');
      return;
    }
    if (target.protocol !== 'http:') {
      res.writeHead(400);
      res.end('absolute-form https unsupported');
      return;
    }
    if (req.method !== 'GET' || target.origin !== approved.origin || target.username || target.password ||
        isTargetForbidden(target.hostname)) {
      res.writeHead(403);
      res.end('forbidden destination');
      return;
    }

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    headers.host = target.host;

    const up = http.request(
      {
        hostname: normalizeIp(target.hostname),
        port: Number(target.port || 80),
        path: target.pathname + target.search,
        method: req.method,
        headers,
        localAddress: clean,
        family,
        lookup,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    up.on('socket', (sock) => trackSocket(sock));
    up.setTimeout(socketTimeoutMs, () => up.destroy(new Error('upstream proxy timeout')));
    up.on('error', (e) => {
      if (!res.headersSent) {
        res.writeHead(502);
        res.end(`proxy error: ${e.message}`);
      } else {
        res.destroy();
      }
    });
    req.on('error', () => up.destroy());
    res.on('error', () => up.destroy());
    req.pipe(up);
  });

  proxy.on('connection', (sock) => trackSocket(sock));

  proxy.on('connect', (req, clientSocket, head) => {
    const netClient = clientSocket as net.Socket;
    trackSocket(netClient);
    let up: net.Socket | null = null;

    netClient.on('error', () => {
      up?.destroy();
    });

    const parsed = parseConnectAuthority(req.url ?? '');
    if (!parsed) {
      try {
        netClient.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        netClient.destroy();
      }
      return;
    }
    if (!approvedTunnel(approved, parsed.host, parsed.port) || isTargetForbidden(parsed.host)) {
      try {
        netClient.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      } catch {
        netClient.destroy();
      }
      return;
    }

    up = net.connect(
      {
        host: parsed.host,
        port: parsed.port,
        localAddress: clean,
        family,
        lookup,
      },
      () => {
        if (netClient.destroyed || !up || up.destroyed) {
          up?.destroy();
          netClient.destroy();
          return;
        }
        netClient.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) up.write(head);
        up.pipe(netClient);
        netClient.pipe(up);
      },
    );
    trackSocket(up);

    const destroyBoth = () => {
      up?.destroy();
      netClient.destroy();
    };
    netClient.setTimeout(socketTimeoutMs, destroyBoth);
    up.setTimeout(socketTimeoutMs, destroyBoth);
    netClient.once('close', () => up?.destroy());
    up.once('close', () => netClient.destroy());

    up.on('error', () => {
      if (!netClient.destroyed && netClient.writable) {
        try {
          netClient.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          return;
        } catch {
          /* fall through */
        }
      }
      netClient.destroy();
    });
  });

  return new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', () => {
      const addr = proxy.address() as AddressInfo | null;
      const port = addr ? addr.port : 0;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((r) => {
            proxy.closeAllConnections?.();
            for (const sock of [...sockets]) {
              try {
                sock.destroy();
              } catch {
                /* ignore */
              }
            }
            sockets.clear();
            proxy.close(() => r());
          }),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// HTTP transport
// ---------------------------------------------------------------------------

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  ttfbMs: number;
  bytes: number;
}

export interface ViaOptions {
  /** HTTP/HTTPS proxy URL (BYOP proxy, or a local egress proxy for echo). */
  proxy?: string;
  /** Bind the outbound socket to this source address (direct source binding). */
  localAddress?: string;
}

function collectBody(res: http.IncomingMessage, ttfbMs: number): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cap = 16 * 1024 * 1024;
    res.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= cap) chunks.push(c);
    });
    res.on('end', () =>
      resolve({
        status: res.statusCode ?? 0,
        headers: (res.headers ?? {}) as Record<string, string>,
        body: Buffer.concat(chunks),
        ttfbMs,
        bytes: size,
      }),
    );
    res.on('error', reject);
  });
}

function proxyAuth(proxyUrl: string): string | undefined {
  try {
    const p = new URL(proxyUrl);
    if (!p.username) return undefined;
    const user = decodeURIComponent(p.username);
    const pass = decodeURIComponent(p.password || '');
    return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  } catch {
    return undefined;
  }
}

function proxyEndpoint(proxyUrl: string): { protocol: 'http:' | 'https:'; host: string; port: number } {
  const p = new URL(proxyUrl);
  if (p.protocol !== 'http:' && p.protocol !== 'https:') {
    throw new Error(`Unsupported proxy protocol: ${p.protocol}`);
  }
  return {
    protocol: p.protocol,
    host: normalizeIp(p.hostname),
    port: Number(p.port || (p.protocol === 'https:' ? 443 : 80)),
  };
}

function httpsAgentViaProxy(proxyUrl: string, timeoutMs: number, signal?: AbortSignal): https.Agent {
  const { protocol, host, port } = proxyEndpoint(proxyUrl);
  const auth = proxyAuth(proxyUrl);
  const agent = new https.Agent({ keepAlive: false });
  const createConnection = (
    opts: { host: string; port: number },
    cb: (err: Error | null, socket?: net.Socket) => void,
  ): void => {
    let settled = false;
    const done = (err: Error | null, sock?: net.Socket): void => {
      if (settled) return;
      settled = true;
      cb(err, sock);
    };

    const onReadyEvent = protocol === 'https:' ? 'secureConnect' : 'connect';
    const socket: net.Socket =
      protocol === 'https:' ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });

    const fail = (err: Error): void => {
      socket.destroy();
      done(err);
    };

    const cancel = () => fail(new Error('Request cancelled'));
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    socket.once('close',()=>signal?.removeEventListener('abort',cancel));
    socket.setTimeout(timeoutMs, () => fail(new Error('proxy CONNECT timeout')));
    socket.once('error', (e) => fail(e as Error));
    socket.once(onReadyEvent, () => {
      const cleanHost = normalizeIp(opts.host);
      const authority = net.isIPv6(cleanHost) ? `[${cleanHost}]:${opts.port}` : `${cleanHost}:${opts.port}`;
      const connectHeaders = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
      if (auth) connectHeaders.push(`Proxy-Authorization: ${auth}`);
      socket.write(`${connectHeaders.join('\r\n')}\r\n\r\n`);
      let buf = '';
      const onData = (d: Buffer): void => {
        buf += d.toString('latin1');
        if (buf.length > 32_768) {
          socket.removeListener('data', onData);
          fail(new Error('proxy CONNECT header exceeded 32KB'));
          return;
        }
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        socket.removeListener('data', onData);
        socket.setTimeout(0);
        const statusLine = buf.slice(0, idx).split('\r\n')[0] ?? '';
        const code = Number(statusLine.split(' ')[1]);
        if (code !== 200) {
          fail(new Error(`proxy CONNECT failed: ${code}`));
          return;
        }
        const rest = buf.slice(idx + 4);
        if (rest) socket.unshift(Buffer.from(rest, 'latin1'));
        done(null, socket);
      };
      socket.on('data', onData);
    });
  };
  (agent as unknown as { createConnection: typeof createConnection }).createConnection = createConnection;
  return agent;
}

function directRequest(
  u: URL,
  method: string,
  headers: Record<string, string>,
  via: ViaOptions,
  timeoutMs: number,
  allowPrivateTargets: boolean,
  signal?: AbortSignal,
): Promise<RawResponse> {
  const mod = u.protocol === 'https:' ? https : http;
  const localAddr = via.localAddress ? normalizeIp(via.localAddress) : undefined;
  const family = localAddr ? (net.isIPv6(localAddr) ? 6 : 4) : undefined;
  const lookup = allowPrivateTargets ? undefined : createSafeLookup();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = mod.request(
      {
        signal,
        hostname: normalizeIp(u.hostname),
        port: u.port ? Number(u.port) : undefined,
        path: u.pathname + u.search,
        method,
        headers,
        localAddress: localAddr,
        family,
        lookup,
      },
      (res) => {
        const ttfbMs = Date.now() - started;
        collectBody(res, ttfbMs).then(resolve, reject);
      },
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timeout')));
    req.end();
  });
}

function proxyHttpRequest(
  proxyUrl: string,
  u: URL,
  method: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RawResponse> {
  const { protocol, host, port } = proxyEndpoint(proxyUrl);
  const mod = protocol === 'https:' ? https : http;
  const auth = proxyAuth(proxyUrl);
  const reqHeaders: Record<string, string> = { ...headers, host: u.host };
  if (auth) reqHeaders['proxy-authorization'] = auth;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = mod.request(
      {
        signal,
        host,
        port,
        method,
        path: u.href,
        headers: reqHeaders,
      },
      (res) => {
        const ttfbMs = Date.now() - started;
        collectBody(res, ttfbMs).then(resolve, reject);
      },
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timeout')));
    req.end();
  });
}

function proxyHttpsRequest(
  proxyUrl: string,
  u: URL,
  method: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = https.request(
      {
        signal,
        hostname: normalizeIp(u.hostname),
        port: u.port ? Number(u.port) : 443,
        path: u.pathname + u.search,
        method,
        headers,
        agent: httpsAgentViaProxy(proxyUrl, timeoutMs,signal),
      },
      (res) => {
        const ttfbMs = Date.now() - started;
        collectBody(res, ttfbMs).then(resolve, reject);
      },
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timeout')));
    req.end();
  });
}

export interface RequestViaOptions {
  signal?: AbortSignal;
  method?: string;
  headers?: Record<string, string>;
  via?: ViaOptions;
  timeoutMs?: number;
  allowPrivateTargets?: boolean;
}

/**
 * Issue one GET/HEAD request, either directly (optionally source-bound via
 * `localAddress`) or through an HTTP/HTTPS proxy (absolute-form HTTP, CONNECT
 * for HTTPS). Does not follow redirects.
 */
export function requestVia(url: string, opts: RequestViaOptions = {}): Promise<RawResponse> {
  opts.signal?.throwIfAborted();
  const method = opts.method ?? 'GET';
  const headers = opts.headers ?? {};
  const via = opts.via ?? {};
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const allowPrivateTargets = opts.allowPrivateTargets ?? true;
  let u: URL;
  try {
    u = new URL(url);
  } catch (err) {
    return Promise.reject(err);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return Promise.reject(new Error(`Unsupported protocol: ${u.protocol}`));
  }
  if (!allowPrivateTargets) {
    const stripped = normalizeIp(u.hostname);
    if (isBlockedHostname(stripped) || (net.isIP(stripped) && isPrivateAddress(stripped))) {
      return Promise.reject(new Error(`Target ${u.hostname} is a private/blocked address and allowPrivateTargets is disabled.`));
    }
  }
  if (via.proxy) {
    try {
      if (u.protocol === 'https:') return proxyHttpsRequest(via.proxy, u, method, headers, timeoutMs, opts.signal);
      return proxyHttpRequest(via.proxy, u, method, headers, timeoutMs, opts.signal);
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return directRequest(u, method, headers, via, timeoutMs, allowPrivateTargets,opts.signal);
}

/** Lowercase header names (Node http already lowercases; Playwright does not). */
export function lowerHeaderObject(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

export function endpointPath(rawUrl: string, method = 'GET'): string {
  try {
    const u = new URL(rawUrl);
    return method.toUpperCase()+' '+u.origin+(u.pathname || '/');
  } catch {
    return '/';
  }
}

export function hostOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function redactProxyUrl(proxyUrl: string): string {
  try {
    const u = new URL(proxyUrl);
    if (u.username) u.username = '***';
    if (u.password) u.password = '***';
    return u.toString().replace(/\/$/, '');
  } catch {
    return proxyUrl;
  }
}
