#!/usr/bin/env node
/**
 * Browser E2E: landing, demo run, login, domain verification, launch test, report,
 * API tokens, visibility, pricing, mobile responsiveness. Runs against the built app
 * with an embedded probe and the built-in demo target. No third-party traffic.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { fixtureEnv } from '../../scripts/fixture-env.mjs';

const root = resolve(process.cwd());
const PORT = process.env.E2E_PORT || '4397';
if (!/^\d+$/.test(PORT) || +PORT < 1024 || +PORT > 65535) throw new Error('Invalid loopback test port');
const base = `http://127.0.0.1:${PORT}`;
const artifacts = join(root, 'tests/e2e/artifacts');
const updateDocsShots = process.env.UPDATE_SCREENSHOTS === '1';
const shots = updateDocsShots ? join(root, 'docs/screenshots') : artifacts;
await mkdir(artifacts, { recursive: true });
if (updateDocsShots) await mkdir(shots, { recursive: true });

if (!existsSync(join(root, 'dist/server.js')) || !existsSync(join(root, 'dist/web/index.html'))) {
  console.error('Build artifacts missing. Run `pnpm build` first.');
  process.exit(2);
}

const dataDir = await mkdtemp(join(tmpdir(), 'loadparty-e2e-'));
const env = {
  ...fixtureEnv(),
  DATABASE_PATH: join(dataDir, 'e2e.db'),
  PORT,
  HOST: '127.0.0.1',
  PUBLIC_URL: base,
  DATA_DIR: dataDir,
  DEV_AUTH: 'true',
  ALLOW_PRIVATE_TARGETS: 'true',
  EGRESS_SOURCES: '127.0.0.1',
  DEMO_ENABLED: 'true',
  DEMO_VISITORS: '6',
  DEMO_HOLD_SECONDS: '8',
  DEMO_RATE_LIMIT_SECONDS: '0',
  DEMO_MAX_CONCURRENT: '2',
  QUICK_TEST_VISITORS: '6',
  QUICK_TEST_HOLD_SECONDS: '8',
  QUICK_TEST_RAMP_SECONDS: '2',
  QUICK_TEST_RATE_LIMIT_SECONDS: '0',
  PROBE_LOCAL: 'true',
  PROBE_REGION: 'eu',
  PROBE_MAX_BROWSERS: '60',
  PROBE_JOIN_TOKEN: 'e2e-join',
  EU50_VISITORS: '6',
  EU50_RAMP_SECONDS: '2',
  EU50_HOLD_SECONDS: '8',
};
const server = spawn('node', ['dist/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += String(d); });
server.stderr.on('data', (d) => { serverLog += String(d); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error('Test server exited during startup.');
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        for (let j = 0; j < 40; j++) {
          const m = await (await fetch(`${base}/api/meta`)).json();
          if (m.regions?.length > 0) return;
          await sleep(400);
        }
        throw new Error('Server became healthy, but embedded probe did not register:\n' + serverLog.slice(-2500));
      }
    } catch (err) {
      if (err instanceof Error && /embedded probe/.test(err.message)) throw err;
    }
    await sleep(500);
  }
  throw new Error('Server did not become healthy:\n' + serverLog.slice(-2500));
}

const results = [];
let failed = false;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = true;
}

async function noOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${label}: no horizontal overflow`, overflow <= 1, `${overflow}px`);
}

let browser;
try {
  await waitHealth();
  await sleep(1200);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`); });

  // ---------------- Landing ----------------
  console.log('\n1. Landing (instant URL drop bar)');
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('h1');
  const heroText = await page.locator('h1').first().innerText();
  check('headline describes a browser test', /slows down/i.test(heroText) && !/40 visitors/i.test(heroText));
  check('anonymous target entry unavailable', await page.locator('#hero-url').count() === 0);
  check('built-in demo CTA present', await page.getByRole('button', { name: /start demo/i }).isVisible());
  check('sample report link present', await page.getByRole('link', { name: /sample report/i }).first().isVisible());
  await noOverflow(page, 'Landing desktop');
  await page.screenshot({ path: join(artifacts, 'landing-desktop.png'), fullPage: false });
  if (updateDocsShots) await page.screenshot({ path: join(shots, 'landing-desktop.png'), fullPage: false });

  await page.getByRole('button', { name: /start demo/i }).click();
  await page.waitForURL(/\/app\/runs\//, { timeout: 15_000 });
  const demoRunId = page.url().split('/app/runs/')[1].split(/[?#]/)[0];
  check('Demo opens local live view', !!demoRunId, demoRunId);
  await page.getByRole('link', { name: /view full report/i }).first().waitFor({ timeout: 90_000 });
  await page.locator('.run-live-shot-img').first().waitFor({timeout:5000});
  await page.locator('.run-live-shot-img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
  const liveShotInfo = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('.run-live-shot-img')];
    return imgs.map((img) => ({
      srcOk: (img.getAttribute('src') || '').startsWith('data:image/jpeg;base64,'),
      w: img.naturalWidth,
      h: img.naturalHeight,
    }));
  });
  check(
    'completed run displays captured visitor viewport screenshots',
    liveShotInfo.length >= 1 && liveShotInfo.every((i) => i.srcOk && i.w > 100 && i.h > 100),
    `${liveShotInfo.length} live view(s)`,
  );
  await page.screenshot({ path: join(artifacts, 'live-run.png') });
  await page.getByRole('link', { name: /view full report/i }).first().click();
  await page.waitForURL(/\/r\//, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  const demoReportText = await page.locator('body').innerText();
  check('instant report renders verdict', /^(PASS( WITH CAVEATS)?|FAIL|INCONCLUSIVE)$/i.test((await page.locator('.hero .verdict').innerText()).trim()));
  check('demo report has measurements', /p95|TTFB|LCP/i.test(demoReportText));
  check('instant report contains method/honesty section', /What this test|doesn't prove|does not prove/i.test(demoReportText));
  await noOverflow(page, 'Instant report desktop');
  await page.screenshot({ path: join(artifacts, 'report-demo-desktop.png') });
  if (updateDocsShots) await page.screenshot({ path: join(shots, 'report-desktop.png') });
  const demoReportUrl = page.url();
  check('instant report URL is shareable path', /\/r\/[A-Za-z0-9_-]+$/.test(new URL(demoReportUrl).pathname), new URL(demoReportUrl).pathname);

  // Sample report page
  await page.goto(base + '/sample', { waitUntil: 'networkidle' });
  const sampleText = await page.locator('body').innerText();
  check('sample report page renders', sampleText.length > 1000 && /LoadParty/i.test(sampleText));

  // ---------------- Login + URL-only Dashboard ----------------
  console.log('\n3. Auth + zero-parameter URL-only Dashboard');
  await page.goto(base + '/login', { waitUntil: 'networkidle' });
  await page.fill('#login-email', 'founder@e2e.test');
  await page.fill('#login-name', 'E2E Founder');
  await page.locator('form button[type=submit]').click();
  await page.waitForURL(/\/app$/, { timeout: 15_000 });
  await page.getByRole('heading', { name: /run a launch test/i }).waitFor({ timeout: 15_000 });
  check('login lands on dashboard', true);
  let starts = 0;
  page.on('request', r => { if (r.url() === base + '/api/quick-test' && r.method() === 'POST') starts++; });
  await page.goto(base + '/app?preset=eu50&url=' + encodeURIComponent(base + '/demo-site/'), {waitUntil:'networkidle'});
  await page.reload({waitUntil:'networkidle'});
  check('navigation and reload never launch', starts === 0);
  check('Domains navigation available', await page.getByRole('button', {name:'Domains'}).isVisible());
  check('dashboard EU preset button present', await page.locator('[data-testid="preset-eu50"]').isVisible());
  await page.screenshot({ path: join(artifacts, 'dashboard-new-test.png') });
  if (updateDocsShots) await page.screenshot({ path: join(shots, 'dashboard.png') });

  // ---------------- One-click EU preset test from Dashboard ----------------
  console.log('\n4. Dashboard EU preset review with six requested browser visitors');
  await page.fill('#test-url', `${base}/demo-site/`);
  await page.locator('[data-testid="preset-eu50"]').click();
  await page.getByRole('dialog').waitFor();
  check('review does not start load', starts === 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="preset-eu50"]').click();
  await page.getByRole('button', {name:'Start test', exact:true}).click();
  await page.waitForURL(/\/app\/runs\//, { timeout: 15_000 });
  const runId = page.url().split('/app/runs/')[1].split(/[?#]/)[0];
  check('EU preset test started exactly once after confirmation', starts === 1 && !!runId, runId);
  await page.getByRole('link', { name: /view full report/i }).first().waitFor({ timeout: 90_000 });
  await page.screenshot({ path: join(artifacts, 'live-run-auth.png') });
  await page.getByRole('link', { name: /view full report/i }).first().click();
  await page.waitForURL(/\/r\//, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  const reportText = await page.locator('body').innerText();
  check('EU preset report contains target + verdict', /127\.0\.0\.1|localhost/i.test(reportText) && /^(PASS( WITH CAVEATS)?|FAIL|INCONCLUSIVE)$/i.test((await page.locator('.hero .verdict').innerText()).trim()));
  check('EU preset report contains KPI metrics', /p95|TTFB|LCP|Failed requests/i.test(reportText));
  check('EU preset report lists fixes or passed checks', /What to fix first|No launch-blocking issues|Checks/i.test(reportText));
  await noOverflow(page, 'Launch report desktop');
  await page.screenshot({ path: join(artifacts, 'report-launch-desktop.png') });
  const launchReportUrl = page.url();

  // ---------------- Runs tab: visibility ----------------
  console.log('\n5. Runs history + visibility');
  await page.goto(base + '/app', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^runs$/i }).click();
  const runCard = page.locator('.run-card').first();
  await runCard.waitFor({ timeout: 10_000 });
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  const read = async url => (await anonPage.goto(url, {waitUntil:'domcontentloaded'}))?.status();
  check('initial report is private', (await read(launchReportUrl)) === 404);
  await runCard.getByRole('button', {name:'Share summary'}).click();
  await page.getByRole('button', {name:'Publish for 24 hours'}).click();
  await runCard.getByRole('button', {name:'Revoke link'}).waitFor();
  const published = new URL(await runCard.getByRole('link', {name:/Report/}).getAttribute('href'),base).href;
  check('public summary uses rotated link', published !== launchReportUrl && await read(published) === 200);
  const sharedBody = await anonPage.locator('body').innerText();
  check('anonymous report contains only the summary', sharedBody.includes('Shared summary') && !/localhost|127\.0\.0\.1|demo-site/i.test(sharedBody));
  check('summary has no screenshots', await anonPage.locator('img[src^="data:image"]').count() === 0);
  await runCard.getByRole('button', {name:'Revoke link'}).click();
  await runCard.getByRole('button', {name:'Share summary'}).waitFor();
  check('revoked link fails', await read(published) === 404);
  await anon.close();

  // ---------------- API tokens ----------------
  console.log('\n6. API tokens');
  await page.getByRole('button', { name: /^api tokens$/i }).click();
  await page.fill('#token-name', 'E2E token');
  await page.getByRole('button', { name: /create token/i }).click();
  await page.locator('.token-value').waitFor({ timeout: 10_000 });
  const token = (await page.locator('.token-value').innerText()).trim();
  check('new token has the expected prefix', token.startsWith('lp_'), 'redacted');
  const runsRes = await fetch(`${base}/api/runs`, { headers: { authorization: `Bearer ${token}` } });
  const runsJson = await runsRes.json();
  check('API token can list own runs', runsRes.status === 200 && runsJson.runs.some((r) => r.id === runId), `${runsJson.runs?.length} runs`);
  await page.goto(base+'/app?tab=tokens', {waitUntil:'networkidle'});
  await page.getByRole('button', {name:'Revoke token E2E token'}).waitFor();
  check('reload hides token plaintext', await page.locator('.token-value').count()===0 && !(await page.locator('body').innerText()).includes(token));
  await page.getByRole('button', {name:'Revoke token E2E token'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Revoke'}).click();
  await page.locator('.token-value').waitFor({state:'detached'});
  const revoked = await fetch(base + '/api/runs',{headers:{authorization:'Bearer '+token}});
  check('revoked credential denied', [401,403].includes(revoked.status));

  // ---------------- Pricing ----------------
  console.log('\n7. Pricing');
  await page.goto(base + '/pricing', { waitUntil: 'networkidle' });
  check('sandbox checkout hidden by default', await page.getByRole('button',{name:'Open test checkout'}).count()===0);
  const pricingText = await page.locator('body').innerText();
  check('capabilities page has no purchase claims', /no live checkout/i.test(pricingText) && !/Buy Launch Pack|Switch to|Choose Founder/i.test(pricingText));
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:850});
    await noOverflow(page,'Capabilities ' + width);
    await page.goto(base + '/app', {waitUntil:'networkidle'});
    await noOverflow(page,'Dashboard ' + width);
    await page.goto(base + '/pricing', {waitUntil:'networkidle'});
  }
  await page.screenshot({ path: join(artifacts, 'pricing.png') });

  // ---------------- Mobile ----------------
  console.log('\n8. Mobile responsiveness');
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mpage = await mobile.newPage();
  await mpage.goto(base + '/', { waitUntil: 'networkidle' });
  await noOverflow(mpage, 'Landing mobile');
  await mpage.screenshot({ path: join(artifacts, 'landing-mobile.png') });
  await mpage.screenshot({ path: join(shots, 'landing-mobile.png') });
  await mpage.goto(demoReportUrl, { waitUntil: 'networkidle' });
  await noOverflow(mpage, 'Report mobile');
  await mpage.screenshot({ path: join(artifacts, 'report-mobile.png') });
  await mpage.screenshot({ path: join(shots, 'report-mobile.png') });
  await mobile.close();

  check('no uncaught browser errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  await context.close();
  await writeFile(join(artifacts, 'e2e-results.json'), JSON.stringify({ base, runId, demoRunId, checks: results, consoleErrors, timestamp: new Date().toISOString() }, null, 2));
  console.log(failed ? '\nBrowser E2E: FAILURES\n' : '\nBrowser E2E: PASS\n');
  await browser.close();
  server.kill('SIGTERM');
  await sleep(500);
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(failed ? 1 : 0);
} catch (err) {
  console.error('\nBrowser E2E error:', err?.message || err);
  console.error('Server log tail:\n' + serverLog.slice(-2500));
  try {
    if (browser) await browser.close();
  } catch {}
  try {
    await writeFile(join(artifacts, 'e2e-results.json'), JSON.stringify({ error: err?.message || String(err), checks: results, serverLog: serverLog.slice(-5000) }, null, 2));
  } catch {}
  server.kill('SIGTERM');
  await sleep(500);
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(1);
}
