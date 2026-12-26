import { createServer, type Server } from 'node:http';

export interface FixtureTarget {
  url: string;
  origin: string;
  port: number;
  setToken: (token: string) => void;
  requests: { path: string; at: number }[];
  close: () => Promise<void>;
}

/** Small local target with a dynamic ownership-verification meta tag. */
export async function startFixtureTarget(): Promise<FixtureTarget> {
  let token = '';
  const requests: { path: string; at: number }[] = [];
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '/';
    requests.push({ path: url, at: Date.now() });
    if (url === '/.well-known/loadparty.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(token);
      return;
    }
    if (url === '/api/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Fixture target</title>${token ? `<meta name="loadparty-site-verification" content="${token}">` : ''}</head><body><h1>Fixture target</h1><p>Local test page.</p><img src="/pixel.png" width="64" height="64" alt=""><script>fetch('/api/ok').then(r=>r.json()).then(d=>{window.__ok=d.ok})</script></body></html>`);
  });
  await new Promise<void>((r,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',() => r());});
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://localhost:${port}/`,
    origin: `http://localhost:${port}`,
    port,
    setToken: (t: string) => { token = t; },
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
