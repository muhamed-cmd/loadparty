import { Command } from 'commander';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { BRAND } from '../core/brand.js';
import { formatBytes, formatMs, formatPercent, hostnameOf, newId, normalizeUrl, shareSlug } from '../core/format.js';
import { PROFILE_DEFAULTS, planByName, resolveProfile, ProfileError } from '../core/profiles.js';
import { buildReport } from '../core/report.js';
import { renderReportHTML } from '../report/index.js';
import { runJob } from '../engine/index.js';
import type { CreateTestInput, IpMode, ProfileName, RawRunData, RunReport, TestRunPublic, Verdict } from '../core/types.js';
import { validateTarget } from '../server/safety.js';

interface TestOpts {
  profile: ProfileName;
  visitors?: string;
  hold?: string;
  ramp?: string;
  mobileShare?: string;
  ipMode?: IpMode;
  egressSources?: string;
  proxy?: string[];
  regions?: string;
  local?: boolean;
  apiUrl?: string;
  apiKey?: string;
  out?: string;
  json?: boolean;
  open?: boolean;
  iOwnThisSite?: boolean;
  noWait?: boolean;
  abortErrorRate?: string;
  abortP95?: string;
  budgetP95Ttfb?: string;
  budgetLcpMobile?: string;
  budgetErrorRate?: string;
  failOnCaveats?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errOut = (msg: string) => process.stderr.write(msg);

export function evaluateBudgets(
  report: RunReport,
  opts: { budgetP95Ttfb?: string; budgetLcpMobile?: string; budgetErrorRate?: string; failOnCaveats?: boolean },
): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  const p95 = report.summary.ttfb?.p95;
  const lcp = report.summary.lcpMobile?.p75 ?? report.summary.lcpDesktop?.p75;
  const err = report.summary.requestFailureRate;
  if (opts.budgetP95Ttfb != null && opts.budgetP95Ttfb !== '') {
    const limit = Number(opts.budgetP95Ttfb);
    if (!Number.isFinite(limit) || limit < 0) failures.push(`invalid p95 TTFB budget: ${opts.budgetP95Ttfb}`);
    else if (p95 == null) failures.push(`p95 TTFB unavailable (budget ${formatMs(limit)})`);
    else if (p95 > limit) failures.push(`p95 TTFB ${formatMs(p95)} > budget ${formatMs(limit)}`);
  }
  if (opts.budgetLcpMobile != null && opts.budgetLcpMobile !== '') {
    const limit = Number(opts.budgetLcpMobile);
    if (!Number.isFinite(limit) || limit < 0) failures.push(`invalid mobile LCP budget: ${opts.budgetLcpMobile}`);
    else if (lcp == null) failures.push(`mobile LCP p75 unavailable (budget ${formatMs(limit)})`);
    else if (lcp > limit) failures.push(`mobile LCP p75 ${formatMs(lcp)} > budget ${formatMs(limit)}`);
  }
  if (opts.budgetErrorRate != null && opts.budgetErrorRate !== '') {
    const pctLimit = Number(opts.budgetErrorRate);
    if (!Number.isFinite(pctLimit) || pctLimit < 0) failures.push(`invalid error rate budget: ${opts.budgetErrorRate}`);
    else {
      const limit = pctLimit / 100;
      if (err == null || !Number.isFinite(err)) failures.push(`request failure rate unavailable (budget ${formatPercent(limit)})`);
      else if (err > limit) failures.push(`request failure rate ${formatPercent(err)} > budget ${formatPercent(limit)}`);
    }
  }
  if (opts.failOnCaveats && (report.run.verdict === 'caveats' || report.run.verdict === 'fail' || report.run.verdict === 'inconclusive')) {
    failures.push(`verdict is ${report.run.verdict}`);
  }
  return { ok: failures.length === 0, failures };
}

function printSummary(report: RunReport, outDir: string, local: boolean, reportUrl?: string): void {
  const s = report.summary;
  const v = report.run.verdict.toUpperCase();
  console.log(`\n  ${BRAND.name} launch report — ${report.run.host}`);
  console.log(`  Verdict: ${v}`);
  console.log(`  Sessions: ${s.sessions} browser · ${s.requests} requests · ${formatPercent(s.requestFailureRate)} failed`);
  if (s.ttfb) console.log(`  TTFB: p50 ${formatMs(s.ttfb.p50)} · p95 ${formatMs(s.ttfb.p95)} · p99 ${formatMs(s.ttfb.p99)}`);
  if (s.lcpMobile) console.log(`  LCP: mobile p75 ${formatMs(s.lcpMobile.p75)} · desktop p75 ${formatMs(s.lcpDesktop?.p75)}`);
  if (s.lcpMobile == null && s.lcpDesktop) console.log(`  LCP: desktop p75 ${formatMs(s.lcpDesktop.p75)}`);
  console.log(`  IPs: ${s.uniqueIps} unique (${s.verifiedIps} verified) · page weight ${formatBytes(s.bytesMedian)} median`);
  if (report.findings.length) {
    console.log('  Top fixes:');
    for (const f of report.findings.slice(0, 3)) console.log(`    • [${f.severity}] ${f.title}`);
  }
  const htmlPath = join(outDir, 'report.html');
  console.log(`\n  Report: ${htmlPath}`);
  if (reportUrl) console.log(`  Share:  ${reportUrl}`);
  else if (local) console.log('  (Local run — report saved to disk; run hosted for a share link.)');
}

function openFile(path: string): void {
  try {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', path] : [path];
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.unref();
  } catch {
    /* ignore */
  }
}

async function confirmOwnership(opts: TestOpts): Promise<void> {
  if (opts.iOwnThisSite) return;
  if (!process.stdin.isTTY) {
    throw new Error('Local mode runs load against a URL. Re-run with --i-own-this-site to confirm you own or are authorized to test it.');
  }
  const rl = readline.createInterface({ input, output });
  const answer = await rl.question('Do you own or have written permission to load-test this site? (yes/no) ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error('Aborted: only test sites you own or are authorized to test.');
}

async function runLocal(urlInput: string, opts: TestOpts): Promise<number> {
  await confirmOwnership(opts);
  const url = normalizeUrl(urlInput);
  const target = await validateTarget(url, { allowPrivateTargets: true });
  const profileName: ProfileName = opts.profile;
  let profile;
  try {
    profile = resolveProfile(
      profileName,
      {
        visitors: opts.visitors != null ? Number(opts.visitors) : PROFILE_DEFAULTS[profileName].visitors,
        holdSeconds: opts.hold != null ? Number(opts.hold) : undefined,
        rampSeconds: opts.ramp != null ? Number(opts.ramp) : undefined,
        mobileShare: opts.mobileShare != null ? Number(opts.mobileShare) : undefined,
        ipMode: opts.ipMode ?? (opts.proxy?.length ? 'byop' : profileName === 'crowd' ? 'crowd' : 'auto'),
      },
      planByName('pro'),
    ).profile;
  } catch (err) {
    if (err instanceof ProfileError) throw new Error(err.message);
    throw err;
  }
  if (opts.proxy?.length) profile.ipMode = 'byop';
  if (opts.egressSources) process.env.EGRESS_SOURCES = opts.egressSources;
  if (opts.abortErrorRate != null && Number.isFinite(Number(opts.abortErrorRate))) profile.abort.errorRate = Math.min(1, Math.max(0.01, Number(opts.abortErrorRate)));
  if (opts.abortP95 != null && Number.isFinite(Number(opts.abortP95))) profile.abort.p95TtfbMs = Math.max(500, Number(opts.abortP95));

  // Local echo endpoint (dual-stack) so egress verification works offline.
  const echo = createServer((req, res) => {
    let ip = req.socket.remoteAddress ?? '';
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ip: ip === '::1' ? '::1' : ip }));
  });
  await new Promise<void>((resolveListen, reject) => {
    echo.once('error', reject);
    echo.listen(0, () => resolveListen());
  });
  const addr = echo.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const echoUrl = `http://localhost:${port}/ip`;

  const runId = newId('run');
  const slug = shareSlug();
  const jobId = newId('job');
  const runStartedAt = Date.now();
  let abortedByUser = false;
  const onSigint = () => {
    abortedByUser = true;
    errOut('\n  Stopping test…\n');
  };
  process.once('SIGINT', onSigint);

  const job = {
    jobId,
    runId,
    targetUrl: target.url,
    profile,
    region: 'local',
    visitorStart: 0,
    visitors: profile.browserVisitors,
    protocolVisitors: profile.protocolVisitors,
    coldSessions: profile.coldCohort,
    mobileShare: profile.mobileShare,
    ipMode: profile.ipMode,
    proxyUrls: opts.proxy,
    echoUrl,
    allowPrivateTargets: true,
    deadlineAt: Date.now() + (profile.rampSeconds + profile.holdSeconds + profile.downSeconds + 40) * 1000,
    abortPolicy: profile.abort,
  };

  let lastPrint = 0;
  let raw: RawRunData;
  try {
    raw = await runJob(job, {
      onProgress: (p) => {
        if (opts.json) return;
        const now = Date.now();
        if (now - lastPrint < 1200) return;
        lastPrint = now;
        errOut(`\r  t=${String(Math.round(p.t)).padStart(3)}s · active ${String(p.active).padStart(2)} · ${p.rps.toFixed(1)} req/s · p95 ${formatMs(p.p95TtfbMs)} · errors ${formatPercent(p.errorRate)}   `);
      },
      shouldAbort: () => abortedByUser,
      log: () => undefined,
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
    echo.close();
  }
  if (!opts.json) errOut('\n');
  raw.visitorsAssigned = profile.browserVisitors;
  raw.protocolVisitorsAssigned = profile.protocolVisitors;

  const finishedAt = raw.finishedAt || Date.now();
  const report = buildReport({
    run: {
      id: runId,
      slug,
      url: target.url,
      host: target.hostname,
      profile: profile.name,
      mode: profile.mode,
      visibility: 'private',
      sandbox: false,
      startedAt: raw.startedAt || runStartedAt,
      finishedAt,
      status: raw.aborted ? 'aborted' : 'completed',
      isDemo: false,
    },
    profile,
    raw: [raw],
    regionLabels: ['LOCAL'],
    aborted: raw.aborted,
    abortReason: raw.abortReason,
    toolVersion: BRAND.version,
  });
  report.run.regionLabels = ['LOCAL'];

  const outDir = resolve(opts.out || `loadparty-report-${runId}`);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  let html = '';
  try {
    html = renderReportHTML(report, { local: true, siteUrl: BRAND.domain });
  } catch (err) {
    errOut(`  Warning: could not render HTML report (${err instanceof Error ? err.message : String(err)}). JSON was saved.\n`);
  }
  if (html) await writeFile(join(outDir, 'report.html'), html);

  const budgets = evaluateBudgets(report, opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ report, outDir, budgets }, null, 2) + '\n');
  } else {
    printSummary(report, outDir, true);
    if (budgets.failures.length) {
      console.error('\n  Budget failures:');
      for (const f of budgets.failures) console.error(`    ✗ ${f}`);
    } else if (opts.budgetP95Ttfb != null || opts.budgetLcpMobile != null || opts.budgetErrorRate != null || opts.failOnCaveats) {
      console.log('\n  ✓ All budgets passed.');
    }
    if (opts.open && html) openFile(join(outDir, 'report.html'));
  }
  if (!budgets.ok) return 1;
  return report.run.status === 'failed' ? 2 : 0;
}

async function apiRequest<T>(apiUrl: string, apiKey: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiUrl.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      authorization: `Bearer ${apiKey}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = data as { error?: string; message?: string } | null;
    const e = new Error(err?.message || `API request failed (${res.status})`);
    (e as Error & { code?: string; status?: number; details?: unknown }).code = err?.error;
    (e as Error & { code?: string; status?: number; details?: unknown }).status = res.status;
    (e as Error & { code?: string; status?: number; details?: unknown }).details = (data as { details?: unknown } | null)?.details;
    throw e;
  }
  return data as T;
}

async function runHosted(urlInput: string, opts: TestOpts): Promise<number> {
  const apiUrl = (opts.apiUrl || process.env.LOADPARTY_API_URL || 'http://localhost:4310').replace(/\/$/, '');
  const apiKey = opts.apiKey || process.env.LOADPARTY_API_KEY || '';
  if (!apiKey) throw new Error('Hosted mode needs an API key. Create one in the dashboard under API tokens, or run with --local.');
  let url: string;
  try {
    url = normalizeUrl(urlInput);
  } catch (err) {
    throw new Error((err as Error).message);
  }
  const profileName: ProfileName = opts.profile;
  const input: CreateTestInput = {
    url,
    profile: profileName,
    visitors: opts.visitors != null ? Number(opts.visitors) : undefined,
    holdSeconds: opts.hold != null ? Number(opts.hold) : undefined,
    rampSeconds: opts.ramp != null ? Number(opts.ramp) : undefined,
    mobileShare: opts.mobileShare != null ? Number(opts.mobileShare) : undefined,
    ipMode: opts.ipMode,
    regions: opts.regions ? opts.regions.split(',').map((r) => r.trim()).filter(Boolean) : undefined,
    visibility: 'private',
  };
  let run: TestRunPublic;
  try {
    const created = await apiRequest<{ run: TestRunPublic }>(apiUrl, apiKey, '/api/tests', { method: 'POST', body: JSON.stringify(input) });
    run = created.run;
  } catch (err) {
    const e = err as Error & { code?: string; status?: number };
    if (e.code === 'DOMAIN_UNVERIFIED') {
      throw new Error(`${e.message}\n  Add and verify it in the dashboard: ${apiUrl}/app (Domains tab).`);
    }
    throw err;
  }
  if (opts.noWait) {
    if (opts.json) process.stdout.write(JSON.stringify({ run }, null, 2) + '\n');
    else console.log(`\n  Test queued: ${run.id}\n  Live: ${apiUrl}/app/runs/${run.id}`);
    return 0;
  }
  if (!opts.json) {
    console.log(`\n  ${BRAND.name} test queued (${run.id}) — ${run.host}`);
    console.log(`  Live: ${apiUrl}/app/runs/${run.id}`);
  }
  let lastStatus = '';
  let report: RunReport | null = null;
  let finalRun: TestRunPublic = run;
  for (let attempt = 0; attempt < 600; attempt++) {
    await sleep(1200);
    const detail = await apiRequest<{ run: TestRunPublic; report?: RunReport; progressHistory?: { t: number; active: number; rps: number; p95TtfbMs: number | null; errorRate: number }[] }>(apiUrl, apiKey, `/api/runs/${run.id}`);
    finalRun = detail.run;
    const p = detail.run.progress;
    const line = p ? `active ${p.active} · ${p.rps.toFixed(1)} req/s · p95 ${formatMs(p.p95TtfbMs)} · errors ${formatPercent(p.errorRate)}` : detail.run.status;
    if (line !== lastStatus) {
      lastStatus = line;
      if (opts.json) errOut(`  ${detail.run.status.padEnd(11)} ${line}\n`);
      else console.log(`  ${detail.run.status.padEnd(11)} ${line}`);
    }
    if (['completed', 'aborted', 'failed'].includes(detail.run.status)) {
      report = detail.report ?? null;
      break;
    }
  }
  if (!report && finalRun.reportUrl) {
    try {
      const r = await apiRequest<{ report: RunReport }>(apiUrl, apiKey, `/api/runs/${run.id}/report`);
      report = r.report;
    } catch {
      /* handled below */
    }
  }
  if (finalRun.status === 'failed' || !report) {
    console.error(`\n  Test failed: ${finalRun.error || 'no report was produced.'}`);
    return 2;
  }
  const shareUrl = `${apiUrl}/r/${finalRun.slug}`;
  const outDir = resolve(opts.out || `loadparty-report-${run.id}`);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  let html = '';
  try {
    html = renderReportHTML(report, { shareUrl, siteUrl: apiUrl });
  } catch (err) {
    errOut(`  Warning: could not render local copy of report (${err instanceof Error ? err.message : String(err)}).\n`);
  }
  if (html) await writeFile(join(outDir, 'report.html'), html);
  const budgets = evaluateBudgets(report, opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ report, outDir, shareUrl, budgets }, null, 2) + '\n');
  } else {
    printSummary(report, outDir, false, shareUrl);
    if (budgets.failures.length) {
      console.error('\n  Budget failures:');
      for (const f of budgets.failures) console.error(`    ✗ ${f}`);
    } else if (opts.budgetP95Ttfb != null || opts.budgetLcpMobile != null || opts.budgetErrorRate != null || opts.failOnCaveats) {
      console.log('\n  ✓ All budgets passed.');
    }
    if (opts.open) openFile(shareUrl);
  }
  if (!budgets.ok) return 1;
  return 0;
}

async function runTestCommand(url: string, opts: TestOpts): Promise<void> {
  const hosted = !opts.local && !!(opts.apiKey || process.env.LOADPARTY_API_KEY);
  try {
    const code = hosted ? await runHosted(url, opts) : await runLocal(url, opts);
    process.exitCode = code;
  } catch (err) {
    const e = err as Error & { code?: string; details?: unknown };
    console.error(`\n  Error: ${e.message}`);
    if (e.code === 'PLAN_REQUIRED' || e.code === 'QUOTA') console.error('  Tip: the open-source CLI can run locally with your own probes/IPs — no plan limits: loadparty test <url> --local --i-own-this-site');
    process.exitCode = 2;
  }
}

async function reportCommand(target: string, opts: { apiUrl?: string; apiKey?: string; out?: string; open?: boolean }): Promise<void> {
  const apiUrl = (opts.apiUrl || process.env.LOADPARTY_API_URL || 'http://localhost:4310').replace(/\/$/, '');
  const apiKey = opts.apiKey || process.env.LOADPARTY_API_KEY || '';
  if (!apiKey) throw new Error('Set LOADPARTY_API_KEY or pass --api-key to fetch a hosted report.');
  const detail = await apiRequest<{ run: TestRunPublic; report?: RunReport }>(apiUrl, apiKey, `/api/runs/${target}`);
  if (!detail.report) throw new Error(`Report for ${target} is not ready yet (status: ${detail.run.status}).`);
  const outDir = resolve(opts.out || `loadparty-report-${detail.run.id}`);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'report.json'), JSON.stringify(detail.report, null, 2));
  const html = renderReportHTML(detail.report, { shareUrl: `${apiUrl}/r/${detail.run.slug}`, siteUrl: apiUrl });
  await writeFile(join(outDir, 'report.html'), html);
  console.log(`Report written to ${join(outDir, 'report.html')}\nShare: ${apiUrl}/r/${detail.run.slug}`);
  if (opts.open) openFile(join(outDir, 'report.html'));
}

export function buildCli(): Command {
  const program = new Command();
  program
    .name('loadparty')
    .description(`${BRAND.name} — ${BRAND.tagline}`)
    .version(BRAND.version, '-v, --version', 'Print version')
    .helpOption('-h, --help', 'Show help');

  program
    .command('test <url>')
    .description('Run a crowd load test locally (default) or against a hosted LoadParty instance')
    .option('--profile <profile>', 'launch | scale | crowd', 'launch')
    .option('--visitors <n>', 'Concurrent visitors (default: 40 for launch/crowd, 200 for scale)')
    .option('--hold <seconds>', 'Hold duration in seconds')
    .option('--ramp <seconds>', 'Ramp-up duration in seconds')
    .option('--mobile-share <fraction>', 'Share of browser visitors that are mobile-emulated (0–1)', '0.3')
    .option('--ip-mode <mode>', 'auto | probe | ipv6 | crowd | byop')
    .option('--egress-sources <ips>', 'Local: comma-separated source IPs / owned pool (e.g. 127.0.0.1,::1)')
    .option('--proxy <url>', 'Local BYOP: sticky proxy URL (repeatable)', (v, prev: string[]) => [...prev, v], [])
    .option('--regions <csv>', 'Hosted: regions to use (e.g. eu,us)')
    .option('--local', 'Force local mode (no hosted account)')
    .option('--api-url <url>', 'Hosted control plane URL', process.env.LOADPARTY_API_URL || 'http://localhost:4310')
    .option('--api-key <key>', 'Hosted API token (or LOADPARTY_API_KEY)')
    .option('--out <dir>', 'Output directory for report.json / report.html')
    .option('--json', 'Print JSON report to stdout (progress goes to stderr)')
    .option('--open', 'Open the report in your browser')
    .option('--i-own-this-site', 'Confirm you own or are authorized to test the target (required for local mode)')
    .option('--no-wait', 'Hosted: queue the test and exit immediately')
    .option('--abort-error-rate <fraction>', 'Local: override auto-abort error-rate threshold (e.g. 0.5)')
    .option('--abort-p95 <ms>', 'Local: override auto-abort p95 TTFB threshold in ms')
    .option('--budget-p95-ttfb <ms>', 'Fail (exit 1) if p95 TTFB exceeds this budget')
    .option('--budget-lcp-mobile <ms>', 'Fail if mobile LCP p75 exceeds this budget')
    .option('--budget-error-rate <pct>', 'Fail if request failure rate exceeds this percent')
    .option('--fail-on-caveats', 'Fail if verdict is not PASS')
    .action(async (url: string, opts: TestOpts) => {
      await runTestCommand(url, opts);
    });

  program
    .command('report <runId>')
    .description('Download a hosted report as JSON + HTML')
    .option('--api-url <url>', 'Control plane URL', process.env.LOADPARTY_API_URL || 'http://localhost:4310')
    .option('--api-key <key>', 'API token (or LOADPARTY_API_KEY)')
    .option('--out <dir>', 'Output directory')
    .option('--open', 'Open the HTML report')
    .action(reportCommand);

  program
    .command('probe')
    .description('Run a probe that executes jobs from a control plane')
    .option('--server <url>', 'Control plane URL', process.env.LOADPARTY_API_URL || 'http://localhost:4310')
    .option('--token <token>', 'Probe join token', process.env.PROBE_JOIN_TOKEN || 'dev-probe-join-token')
    .option('--name <name>', 'Probe name')
    .option('--region <region>', 'Region label', process.env.PROBE_REGION || 'eu')
    .option('--ipv4 <ip>', 'Public IPv4', process.env.PROBE_IPV4)
    .option('--ipv6-prefix <cidr>', 'Routed IPv6 /64 prefix', process.env.PROBE_IPV6_PREFIX)
    .option('--egress-sources <ips>', 'Comma-separated source IPs', process.env.EGRESS_SOURCES)
    .option('--max-browsers <n>', 'Max concurrent browser contexts', (v) => Number(v), Number(process.env.PROBE_MAX_BROWSERS || 40))
    .option('--once', 'Run one job then exit')
    .option('--verbose', 'Verbose logs')
    .action(async (opts) => {
      const { runProbeCLI } = await import('../probe/agent.js');
      await runProbeCLI({
        serverUrl: opts.server,
        joinToken: opts.token,
        name: opts.name || `probe-${Math.random().toString(36).slice(2, 6)}`,
        region: String(opts.region).toLowerCase(),
        ipv4: opts.ipv4,
        ipv6Prefix: opts.ipv6Prefix,
        egressSources: opts.egressSources ? String(opts.egressSources).split(',').map((s: string) => s.trim()).filter(Boolean) : undefined,
        maxBrowsers: opts.maxBrowsers,
        once: !!opts.once,
        verbose: !!opts.verbose,
        version: BRAND.version,
      });
    });

  program
    .command('serve')
    .description('Start the LoadParty control plane + embedded probe')
    .action(async () => {
      const { startServer } = await import('../server/index.js');
      const running = await startServer();
      console.log(`${BRAND.name} is running at ${running.url}`);
      const shutdown = async () => {
        await running.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    });

  return program;
}

export async function main(argv = process.argv): Promise<void> {
  const program = buildCli();
  await program.parseAsync(argv);
}

import { isMainModule } from '../core/net-safety.js';

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
