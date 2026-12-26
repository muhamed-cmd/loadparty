#!/usr/bin/env node
/**
 * Verifies the non-UI integrations end-to-end:
 *  - remote probe process (dist/probe.js) registering and executing jobs
 *  - GitHub Action script (action/index.mjs): pass path + budget-failure path
 *  - hosted CLI (credential passed in environment)
 */
import { fixtureEnv } from '../../scripts/fixture-env.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd());
const PORT = process.env.ACTION_TEST_PORT || '4395';
if (!/^\d+$/.test(PORT) || Number(PORT)<1024 || Number(PORT)>65535) throw Error('Invalid loopback fixture port');
const base = `http://127.0.0.1:${PORT}`;
const artifacts = join(root, 'tests/e2e/artifacts');
await mkdir(artifacts, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'loadparty-action-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(join(root, 'dist/server.js')) || !existsSync(join(root, 'dist/probe.js')) || !existsSync(join(root, 'dist/cli.js'))) {
  console.error('Build artifacts missing. Run `pnpm build` first.');
  process.exit(2);
}

const env = {
  ...fixtureEnv(),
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
  PROBE_LOCAL: 'false',
  PROBE_JOIN_TOKEN: 'action-e2e-join',
  PROBE_STALE_MS: '60000',
  MAX_ACTIVE_TESTS: '4',
};
const server = spawn('node', ['dist/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += String(d); });
server.stderr.on('data', (d) => { serverLog += String(d); });
let probe;
let probeLog = '';
let revokeFixtureToken;

const checks = [];
let failed = false;
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = true;
}
async function api(path, opts = {}) {
  const headers = { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) };
  const res = await fetch(`${base}${path}`, { redirect:'error',signal:AbortSignal.timeout(10000), method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}
async function waitFor(fn, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode) throw new Error('Fixture listener failed to start. '+serverLog.slice(-900));
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

try {
  await waitFor(async () => (await fetch(`${base}/api/health`)).ok, 'server health');
  // Remote probe (no embedded probe on this server).
  probe = spawn('node', ['dist/probe.js', '--server', base, '--token', 'action-e2e-join', '--region', 'eu', '--name', 'remote-e2e', '--max-browsers', '20', '--egress-sources', '127.0.0.1'], { cwd: root, env: { ...fixtureEnv() }, stdio: ['ignore', 'pipe', 'pipe'] });
  probe.stdout.on('data', (d) => { probeLog += String(d); });
  probe.stderr.on('data', (d) => { probeLog += String(d); });
  await waitFor(async () => {
    const r = await (await fetch(`${base}/api/meta`)).json();
    return r.regions?.length;
  }, 'remote probe registration', 30_000);
  check('remote probe registered (PROBE_LOCAL=false)', true, 'region eu');

  // Login, verify localhost demo domain, create token, switch to pro.
  const login = await api('/api/auth/dev', { body: { email: 'integrations@e2e.test', name: 'Integrations' } });
  const cookie = (login.setCookie ?? '').split(';')[0];
  await api('/api/me/plan', { cookie, method: 'PATCH', body: { plan: 'pro' } });
  const add = await api('/api/domains', { cookie, body: { url: `http://localhost:${PORT}/demo-site/` } });
  const verify = await api(`/api/domains/${add.data.domain.id}/verify`, { cookie, method: 'POST' });
  check('domain verified for integration target', verify.data.domain.verified === true);
  const tok = await api('/api/tokens', { cookie, body: { name: 'actions-and-cli' } });
  revokeFixtureToken=()=>api('/api/tokens/'+tok.data.tokenInfo.id,{cookie,method:'DELETE'});
  const apiKey = tok.data.token;
  check('API token created', apiKey.startsWith('lp_'));

  // ---- GitHub Action: passing path ----
  const out1 = join(artifacts, 'gh-output-pass.txt');
  const sum1 = join(artifacts, 'gh-summary-pass.md');
  await writeFile(out1, '');
  await writeFile(sum1, '');
  const actionEnv = {
    ...fixtureEnv(),
    INPUT_API_URL: base,
    INPUT_MODE:'report-only',
    INPUT_API_KEY: apiKey,
    INPUT_URL: `${base}/demo-site/`,
    INPUT_PROFILE: 'launch',
    INPUT_VISITORS: '6',
    INPUT_HOLD_SECONDS: '8',
    INPUT_RAMP_SECONDS: '2',
    INPUT_REGIONS: 'eu',
    INPUT_VISIBILITY: 'private',
    INPUT_WAIT_SECONDS: '120',
    GITHUB_OUTPUT: out1,
    GITHUB_STEP_SUMMARY: sum1,
  };
  const runAction = () => new Promise((res) => {
    const c = spawn('node', ['action/index.mjs'], { cwd: root, env: actionEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += String(d); });
    c.stderr.on('data', (d) => { err += String(d); });
    c.on('exit', (code) => res({ code: code ?? 1, out, err }));
  });
  const a1 = await runAction();
  check('Action passing run exits 0', a1.code === 0, a1.code === 0 ? 'ok' : a1.err.slice(-200));
  const summary1 = await readFile(sum1, 'utf8');
  const outputs1 = await readFile(out1, 'utf8');
  const reportUrl1 = (outputs1.match(/report_url=(.+)/) ?? [])[1]?.trim() ?? '';
  check('Action wrote summary with verdict and metrics', /LoadParty launch test/.test(summary1) && /p95 TTFB/.test(summary1));
  check('Action set report_url output', /\/r\/[A-Za-z0-9_-]+/.test(reportUrl1), reportUrl1);
  if (new URL(reportUrl1).origin!==base) throw Error('Unexpected report origin');
  const reportRes = await fetch(reportUrl1, { redirect:'error',headers: { authorization: `Bearer ${apiKey}` } });
  check('Action report URL is reachable', reportRes.status === 200, String(reportRes.status));

  // ---- GitHub Action: budget failure path ----
  const out2 = join(artifacts, 'gh-output-fail.txt');
  const sum2 = join(artifacts, 'gh-summary-fail.md');
  await writeFile(out2, '');
  await writeFile(sum2, '');
  const a2 = await new Promise((res) => {
    const c = spawn('node', ['action/index.mjs'], { cwd: root, env: { ...actionEnv, INPUT_BUDGET_LCP_MOBILE: '100', GITHUB_OUTPUT: out2, GITHUB_STEP_SUMMARY: sum2 }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += String(d); });
    c.stderr.on('data', (d) => { err += String(d); });
    c.on('exit', (code) => res({ code: code ?? 1, out, err }));
  });
  const summary2 = await readFile(sum2, 'utf8');
  check('Action fails when a budget is exceeded', a2.code === 1, `exit ${a2.code}`);
  check('Action summary lists budget failure', /Budget failures/.test(summary2) && /mobile LCP/i.test(summary2));

  // ---- Hosted CLI ----
  const cliOut = join(artifacts, 'cli-hosted');
  await rm(cliOut, { recursive: true, force: true });
  const cli = await new Promise((res) => {
    const c = spawn('node', ['dist/cli.js', 'test', `${base}/demo-site/`, '--visitors', '6', '--hold', '8', '--ramp', '2', '--api-url', base, '--mode','report-only', '--out', cliOut, '--json'], { cwd: root, env: { ...fixtureEnv(),LOADPARTY_API_KEY:apiKey }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += String(d); });
    c.stderr.on('data', (d) => { err += String(d); });
    c.on('exit', (code) => res({ code: code ?? 1, out, err }));
  });
  let cliJson = null;
  try { cliJson = JSON.parse(cli.out.slice(cli.out.indexOf('{'))); } catch {}
  check('Hosted CLI run succeeds', cli.code === 0 && !!cliJson?.report, cli.code === 0 ? 'ok' : cli.err.slice(-250));
  check('Hosted CLI writes report.html + report.json', existsSync(join(cliOut, 'report.html')) && existsSync(join(cliOut, 'report.json')));
  check('Hosted CLI report uses remote probe region', cliJson?.report?.method?.probeRegions?.includes('EU') === true, JSON.stringify(cliJson?.report?.method?.probeRegions));
  check('Remote probe produced browser sessions', (cliJson?.report?.summary?.sessions ?? 0) >= 6, String(cliJson?.report?.summary?.sessions));

  const revoked=await revokeFixtureToken();
  revokeFixtureToken=undefined;
  check('fixture token revoked',revoked.status>=200 && revoked.status<300);
  await writeFile(join(artifacts, 'action-cli-checks.json'), JSON.stringify({ checks, probeLog: probeLog.slice(-3000), timestamp: new Date().toISOString() }, null, 2));
  console.log(failed ? '\nAction/CLI/remote-probe verification: FAILURES\n' : '\nAction/CLI/remote-probe verification: PASS\n');
  probe?.kill('SIGTERM');
  server.kill('SIGTERM');
  await sleep(400);
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(failed ? 1 : 0);
} catch (err) {
  if(revokeFixtureToken) await revokeFixtureToken().catch(()=>{});
  console.error('\nAction/CLI/remote-probe error:', err?.message || err);
  console.error('Server log tail:\n' + serverLog.slice(-2000));
  console.error('Probe log tail:\n' + probeLog.slice(-1500));
  try { await writeFile(join(artifacts, 'action-cli-checks.json'), JSON.stringify({ error: err?.message || String(err), checks, probeLog: probeLog.slice(-3000), serverLog: serverLog.slice(-3000) }, null, 2)); } catch {}
  probe?.kill('SIGTERM');
  server.kill('SIGTERM');
  await sleep(400);
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(1);
}
