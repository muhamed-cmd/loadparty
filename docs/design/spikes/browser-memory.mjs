// Spike: estimate memory/CPU cost of N concurrent Playwright Chromium contexts
// serving a synthetic ~2MB page from a local server. No third-party traffic.
import { execSync } from "node:child_process";
import http from 'node:http';
import { chromium } from 'playwright';

const PORT = 8799;
const bigImage = Buffer.alloc(1_500_000, 7);
const js = `let x=0; for(let i=0;i<8e6;i++){x+=Math.sqrt(i)}; window.__done=x;`;
const html = `<!doctype html><html><head><title>spike</title>
<link rel="stylesheet" href="/style.css"></head><body>
<h1>Memory spike</h1><img src="/hero.png" width="1200" height="800">
<p>${'Lorem ipsum dolor sit amet. '.repeat(300)}</p>
<script src="/app.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url === '/hero.png') { res.writeHead(200, {'content-type':'image/png','content-length':bigImage.length,'cache-control':'max-age=60'}); return res.end(bigImage); }
  if (req.url === '/app.js') { res.writeHead(200, {'content-type':'application/javascript'}); return res.end(js); }
  if (req.url === '/style.css') { res.writeHead(200, {'content-type':'text/css'}); return res.end('body{font-family:sans-serif}'); }
  res.writeHead(200, {'content-type':'text/html'}); res.end(html);
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

function vmStat() {
  const out = execSync('vm_stat', {encoding:'utf8'});
  const pageSize = Number((out.match(/page size of (\d+)/)||[])[1] || 16384);
  const get = (k) => Number((out.match(new RegExp(k + ':\\s+(\\d+)'))||[])[1] || 0) * pageSize / 1048576;
  return { activeMb: get('Pages active'), wiredMb: get('Pages wired down'), freeMb: get('Pages free'), inactiveMb: get('Pages inactive') };
}
function chromiumRssMb() { return vmStat().activeMb + vmStat().wiredMb; }

const N = Number(process.argv[2] || 10);
const before = vmStat();
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const baseRss = chromiumRssMb();
const t0 = Date.now();
const contexts = [];
for (let i = 0; i < N; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  contexts.push(ctx);
}
const pages = await Promise.all(contexts.map(async (ctx) => {
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 30000 });
  return page;
}));
await new Promise(r => setTimeout(r, 4000));
const rss = chromiumRssMb();
const lcp = await pages[0].evaluate(() => new Promise(resolve => {
  new PerformanceObserver(list => { const e = list.getEntries().at(-1); resolve(e ? e.startTime : null); }).observe({type:'largest-contentful-paint', buffered:true});
  setTimeout(() => resolve(null), 1500);
}));
const heaps = await Promise.all(pages.map(p => p.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0)));
const after = vmStat();
const elapsed = Date.now() - t0;
console.log(JSON.stringify({ contexts: N, elapsedMs: elapsed, vmBefore: before, vmAfter: after, activePlusWiredDeltaMb: Math.round((after.activeMb + after.wiredMb) - (before.activeMb + before.wiredMb)), totalJsHeapMb: +(heaps.reduce((a,b)=>a+b,0)/1048576).toFixed(1), avgJsHeapMb: +(heaps.reduce((a,b)=>a+b,0)/1048576/N).toFixed(2), lcpMs: lcp, note: 'vm_stat delta is system-wide and noisy; JS heap is per-page lower bound' }, null, 2));
await browser.close();
server.close();
