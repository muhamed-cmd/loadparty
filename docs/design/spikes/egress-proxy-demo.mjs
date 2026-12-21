// Spike: prove per-context egress IPs with Playwright + a tiny local forward proxy.
// Each browser context uses its own proxy port; the proxy binds outbound sockets to a
// distinct local source address (127.0.0.2 / 127.0.0.3). The target reports the source
// it sees. This is the same mechanism proposed for IPv6 /64 source binding on cloud VMs.
import http from 'node:http';
import net from 'node:net';
import { chromium } from 'playwright';

const TARGET_PORT = 8798;
const seen = [];

const target = http.createServer((req, res) => {
  seen.push({ path: req.url, source: req.socket.remoteAddress, ua: req.headers['user-agent'] });
  if (req.url === '/ip') {
    res.writeHead(200, {'content-type':'application/json'});
    return res.end(JSON.stringify({ source: req.socket.remoteAddress }));
  }
  res.writeHead(200, {'content-type':'text/html'});
  res.end(`<!doctype html><title>target</title><h1>target</h1><script>fetch('/ip').then(r=>r.json()).then(d=>window.__seen=d.source)</script>`);
});
// Dual-stack loopback target so we can demonstrate two distinct source addresses on macOS
// (which does not alias 127.0.0.2 by default; Linux cloud VMs do).
await new Promise(r => target.listen(TARGET_PORT, r));

function startProxy(localAddress, connectHost, listenPort) {
  const proxy = http.createServer((req, res) => {
    const u = new URL(req.url);
    const opts = {
      hostname: connectHost, port: Number(u.port || 80), path: u.pathname + u.search,
      method: req.method, headers: {...req.headers, host: u.host}, localAddress, family: localAddress.includes(':') ? 6 : 4,
    };
    const up = http.request(opts, upRes => { res.writeHead(upRes.statusCode, upRes.headers); upRes.pipe(res); });
    up.on('error', e => { res.writeHead(502); res.end('proxy error: ' + e.message); });
    req.pipe(up);
  });
  proxy.on('connect', (req, clientSocket, head) => {
    const [host, port] = req.url.split(':');
    const up = net.connect({ host: connectHost, port: Number(port || 443), localAddress, family: localAddress.includes(':') ? 6 : 4 }, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(clientSocket);
      clientSocket.pipe(up);
    });
    up.on('error', () => clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  });
  return new Promise(r => proxy.listen(listenPort, '127.0.0.1', () => r(proxy)));
}

const proxies = [];
// On Linux, sources would be two public IPv6 addresses from the VM's /64 (or 127.0.0.2/.3).
// On macOS we use one IPv4 loopback + one IPv6 loopback to prove distinct egress sources.
const sources = ['127.0.0.1', '::1'];
for (let i = 0; i < sources.length; i++) proxies.push(await startProxy(sources[i], sources[i], 9002 + i));

const browser = await chromium.launch({ headless: true });
const results = [];
for (let i = 0; i < sources.length; i++) {
  const ctx = await browser.newContext({ proxy: { server: `http://127.0.0.1:${9002 + i}` } });
  const page = await ctx.newPage();
  await page.goto('http://target.test:8798/', { waitUntil: 'load', timeout: 15000 });
  await page.waitForFunction(() => window.__seen, null, { timeout: 5000 }).catch(() => {});
  const echo = await page.evaluate(() => window.__seen || null);
  results.push({ visitor: i + 1, expected: sources[i], echo });
  await ctx.close();
}
const observed = seen.filter(s => s.path === '/ip').map(s => s.source);
const distinct = [...new Set(observed)];
console.log(JSON.stringify({ mechanism: 'Playwright per-context proxy -> local CONNECT/HTTP proxy -> bind(localAddress)', expectedSources: sources, echoPerVisitor: results, targetObservedSources: observed, distinctObserved: distinct, uniqueCount: distinct.length, ok: distinct.length === sources.length }, null, 2));

await browser.close();
for (const p of proxies) p.close();
target.close();
