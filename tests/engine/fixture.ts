/**
 * Local dual-stack HTTP fixture for engine tests. Listens on `::` (dual-stack
 * on macOS/Linux) and serves a small HTML page with subresources plus an
 * `/api/ip` echo that reports the source IP (with IPv4-mapped `::ffff:` normalized).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Fixture {
  /** http://localhost:PORT/ (dual-stack hostname). */
  url: string;
  /** http://127.0.0.1:PORT/ (IPv4 literal). */
  ipv4Url: string;
  /** http://localhost:PORT/api/ip */
  echoUrl: string;
  port: number;
  seen: { path: string; source: string; headers: Record<string, string | string[] | undefined> }[];
  close: () => Promise<void>;
}

const IMG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export function startFixture(): Promise<Fixture> {
  const seen: Fixture['seen'] = [];
  const server = http.createServer((req, res) => {
    let ip = req.socket.remoteAddress ?? '';
    if (ip.startsWith('::ffff:')) ip = ip.slice('::ffff:'.length);
    seen.push({ path: req.url ?? '/', source: ip, headers: { ...req.headers } });

    if (req.url === '/api/ip') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ip }));
      return;
    }
    if (req.url === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('body{font-family:system-ui,sans-serif;margin:0}h1{font-size:48px}');
      return;
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('window.__appLoaded=true;');
      return;
    }
    if (req.url === '/img.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': IMG.length });
      res.end(IMG);
      return;
    }
    if (req.url === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      '<!doctype html><html><head><title>fixture</title><link rel="stylesheet" href="/style.css"></head>' +
        '<body><h1 id="hero">LoadParty fixture</h1><p>Hello world.</p>' +
        '<img src="/img.png" width="100" height="100" alt="hero">' +
        '<script src="/app.js"></script></body></html>',
    );
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '::', () => {
      const addr = server.address() as AddressInfo;
      const port = addr.port;
      resolve({
        url: `http://localhost:${port}/`,
        ipv4Url: `http://127.0.0.1:${port}/`,
        echoUrl: `http://localhost:${port}/api/ip`,
        port,
        seen,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}
