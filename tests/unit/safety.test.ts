import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPrivateAddress, isPrivateIPv4, isPrivateIPv6, validateTarget, verifyDomain, safeFetchText, buildDomainInstructions, isBlockedHostname } from '../../src/server/safety.js';
import { isPreviewHost } from '../../src/core/format.js';

let server: Server;
let port = 0;
let token = 'lpv_test_token_123';
let mode: 'meta' | 'well-known' | 'none' | 'cross-redirect' = 'meta';

describe('private address detection', () => {
  it('blocks loopback, RFC1918, link-local, ULA, metadata, and IPv4-embedded IPv6 ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.4.2',
      '192.168.1.7',
      '169.254.169.254',
      '100.64.1.1',
      '0.0.0.0',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b::7f00:1',
      '2002:7f00:0001::1',
      '2001:db8::1',
      '2001:2::1',
      '100::1',
      'ff02::1',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });
  it('allows public addresses and blocks internal/GCP metadata hostnames', () => {
    for (const ip of ['1.1.1.1', '8.8.8.8', '203.0.113.10', '2606:4700:4700::1111']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    expect(isPrivateIPv4('93.184.216.34')).toBe(false);
    expect(isPrivateIPv6('2606:4700::1')).toBe(false);
    expect(isPrivateIPv4('192.168.1.1')).toBe(true);
    expect(isPrivateIPv6('fd12::1')).toBe(true);
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    expect(isBlockedHostname('metadata.goog')).toBe(true);
    expect(isBlockedHostname('instance.metadata.goog')).toBe(true);
    expect(isBlockedHostname('example.com')).toBe(false);
  });
});

describe('validateTarget', () => {
  it('rejects private targets (including WHATWG hex IPv4-mapped IPv6) when allowPrivateTargets is false', async () => {
    await expect(validateTarget('http://127.0.0.1:4310/', { allowPrivateTargets: false })).rejects.toThrow(/Private|private/);
    await expect(validateTarget('http://localhost:4310/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://169.254.169.254/latest/meta-data', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://[::1]:4310/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://[::ffff:169.254.169.254]/computeMetadata/v1/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://[::ffff:127.0.0.1]/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://metadata.goog/computeMetadata/v1/', { allowPrivateTargets: false })).rejects.toThrow();
  });
  it('allows local targets in dev mode', async () => {
    const t = await validateTarget(`http://127.0.0.1:${port}/`, { allowPrivateTargets: true });
    expect(t.addresses).toContain('127.0.0.1');
    const t2 = await validateTarget(`http://localhost:${port}/`, { allowPrivateTargets: true });
    expect(t2.hostname).toBe('localhost');
    expect(t2.hasIpv6 || t2.addresses.length > 0).toBe(true);
  });
  it('rejects bad schemes, credentials and non-standard public ports', async () => {
    await expect(validateTarget('ftp://example.com/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('https://user:pass@example.com/', { allowPrivateTargets: false })).rejects.toThrow();
    await expect(validateTarget('http://example.com:8080/', { allowPrivateTargets: false })).rejects.toThrow(/ports/);
  });
});

describe('domain verification', () => {
  it('builds DNS, meta and well-known instructions', () => {
    const i = buildDomainInstructions('mysite.com', 'lpv_abc');
    expect(i.dnsTxt.name).toBe('_loadparty.mysite.com');
    expect(i.dnsTxt.value).toContain('lpv_abc');
    expect(i.metaTag).toContain('loadparty-site-verification');
    expect(i.wellKnown.path).toBe('/.well-known/loadparty.txt');
  });

  describe('owned HTTP receiver',()=>{
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/.well-known/loadparty.txt' && mode === 'well-known') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(token);
      return;
    }
    if (req.url === '/.well-known/loadparty.txt' && mode === 'none') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`${token}_spoofed_suffix`);
      return;
    }
    if (req.url === '/' && mode === 'meta') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><head><meta name="loadparty-site-verification" content="${token}"></head><body>ok</body></html>`);
      return;
    }
    if (req.url === '/' && mode === 'cross-redirect') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/spoofed-meta` });
      res.end();
      return;
    }
    if (req.url === '/spoofed-meta') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><head><meta name="loadparty-site-verification" content="${token}"></head><body>spoof</body></html>`);
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/final' });
      res.end();
      return;
    }
    if (req.url === '/final') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>final</html>');
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
  await new Promise<void>((r,reject) => {server.once('error',reject);server.listen(0, '127.0.0.1', () => r());});
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

  it('verifies via meta tag', async () => {
    mode = 'meta';
    const res = await verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token }, { allowPrivateTargets: true });
    expect(res.verified).toBe(true);
    expect(res.method).toBe('meta');
  });
  it('verifies via well-known file', async () => {
    mode = 'well-known';
    const res = await verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token }, { allowPrivateTargets: true });
    expect(res.verified).toBe(true);
    expect(res.method).toBe('well-known');
  });
  it('rejects substring suffix spoofing and cross-host redirects during verification', async () => {
    mode = 'none';
    const suffixAttempt = await verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token }, { allowPrivateTargets: true });
    expect(suffixAttempt.verified).toBe(false);

    (mode as string) = 'cross-redirect';
    const crossHost = await verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token }, { allowPrivateTargets: true });
    expect(crossHost.verified).toBe(false);
  });
  it('rejects a wrong token and handles same-origin redirects', async () => {
    mode = 'meta';
    const res = await verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token: 'wrong' }, { allowPrivateTargets: true });
    expect(res.verified).toBe(false);
    const fetched = await safeFetchText(`http://127.0.0.1:${port}/redirect`, { allowPrivateTargets: true });
    expect(fetched.finalUrl).toContain('/final');
    expect(fetched.text).toContain('final');
  });
  });
  it('never fetches private URLs when private targets are disallowed', async () => {
    mode = 'meta';
    await expect(verifyDomain({ hostname: 'localhost', origin: `http://localhost:${port}`, token }, { allowPrivateTargets: false })).rejects.toThrow();
  });
  it('detects preview hosts including Google Cloud Run and Firebase Hosting domains', () => {
    expect(isPreviewHost('demo.vercel.app')).toBe(true);
    expect(isPreviewHost('demo.lovable.app')).toBe(true);
    expect(isPreviewHost('my-app-xyz-ue.a.run.app')).toBe(true);
    expect(isPreviewHost('my-app.cloud.run')).toBe(true);
    expect(isPreviewHost('my-app.web.app')).toBe(true);
    expect(isPreviewHost('my-app.firebaseapp.com')).toBe(true);
    expect(isPreviewHost('my-app.appspot.com')).toBe(true);
    expect(isPreviewHost('demo.example.com')).toBe(false);
  });
});
