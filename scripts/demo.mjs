#!/usr/bin/env node
// One-command demo: start the server, run a 24-visitor local test against the built-in
// deliberately fragile demo site, write a report, then stop the server.
import { fixtureEnv } from './fixture-env.mjs';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const PORT = process.env.DEMO_PORT || '4310';
if (!/^\d+$/.test(PORT) || Number(PORT)<1024 || Number(PORT)>65535) throw Error('Invalid loopback fixture port');
const base = `http://127.0.0.1:${PORT}`;
const env = { ...fixtureEnv(), PORT, PUBLIC_URL: base, DATA_DIR: resolve('.demo-data'), ALLOW_PRIVATE_TARGETS: 'true', DEMO_RATE_LIMIT_SECONDS: '0' };
const server = spawn('pnpm', ['exec', 'tsx', 'src/server/main.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env });
server.stdout.on('data', (d) => process.stdout.write(String(d)));
server.stderr.on('data', (d) => process.stderr.write(String(d)));

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not start');
}

async function main() {
  await waitHealth();
  await new Promise((r) => setTimeout(r, 1200));
  console.log('\nRunning a 24-visitor local Crowd test against the demo site...\n');
  const cli = spawn(
    'pnpm',
    ['exec', 'tsx', 'src/cli/index.ts', 'test', '--local','--mode','report-only', `${base}/demo-site/`, '--profile', 'crowd', '--visitors', '24', '--hold', '20', '--ramp', '8', '--abort-error-rate', '0.5', '--i-own-this-site', '--out', 'demo-report'],
    { stdio: 'inherit', env: { ...env, EGRESS_SOURCES: '127.0.0.1' } },
  );
  const code = await new Promise((res) => cli.on('exit', (c) => res(c ?? 1)));
  console.log(code === 0 ? '\nDemo complete. Report saved in ./demo-report/report.html — open it in your browser.\n' : `\nDemo finished with exit code ${code}\n`);
  server.kill('SIGTERM');
  await new Promise((res) => {
    const t = setTimeout(res, 3000);
    server.once('exit', () => { clearTimeout(t); res(); });
  });
  process.exit(code);
}

main().catch(async (err) => {
  console.error(err);
  server.kill('SIGTERM');
  await new Promise((res) => {
    const t = setTimeout(res, 2000);
    server.once('exit', () => { clearTimeout(t); res(); });
  });
  process.exit(1);
});
