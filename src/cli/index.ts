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
  wait?: boolean;
  waitSeconds?: string;
  mode?: string;
  abortErrorRate?: string;
  abortP95?: string;
  budgetP95Ttfb?: string;
  budgetLcpMobile?: string;
  budgetErrorRate?: string;
  failOnCaveats?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errOut = (msg: string) => process.stderr.write(msg);

import { evaluateBudgets, apiOrigin, parseBudgets, pollDeadline } from '../../action/gate.mjs';
export { evaluateBudgets };

function checkNumber(raw: string | undefined, field: string, lower: number, upper: number, integer = true) {
  if (raw === undefined) return;
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n) || (integer && !Number.isSafeInteger(n)) || n < lower || n > upper)
    throw Error(field + ' must be ' + (integer ? 'an integer ' : '') + 'between ' + lower + ' and ' + upper + '.');
}

export function preflightOptions(opts: TestOpts, hosted: boolean) {
  if (!['launch','scale','crowd'].includes(opts.profile)) throw Error('Invalid profile');
  if (opts.ipMode && !['auto','probe','ipv6','crowd','byop'].includes(opts.ipMode)) throw Error('Invalid IP mode');
  if (opts.mode && !['release','report-only'].includes(opts.mode)) throw Error('Choose release or report-only');
  const limits = planByName(hosted ? 'agency' : 'pro');
  checkNumber(opts.visitors,'visitors',1,limits.maxVisitors);
  checkNumber(opts.hold,'hold',5,limits.maxHoldSeconds);
  checkNumber(opts.ramp,'ramp',0,limits.maxRampSeconds);
  checkNumber(opts.mobileShare,'mobile share',0,1,false);
  checkNumber(opts.abortErrorRate,'abort error rate',0.01,1,false);
  checkNumber(opts.abortP95,'abort p95',500,120000);
  parseBudgets(opts);
  pollDeadline(undefined,opts.waitSeconds);
  if (hosted && (opts.egressSources || opts.proxy?.length || opts.abortP95 || opts.abortErrorRate || opts.ipMode==='byop'))
    throw Error('Local-only parameters cannot be used with a hosted test.');
  if (!hosted && (opts.regions || opts.wait===false || opts.waitSeconds)) throw Error('Hosted-only options on a local run.');
  if (opts.wait===false && (opts.budgetLcpMobile || opts.budgetP95Ttfb || opts.budgetErrorRate || opts.failOnCaveats))
    throw Error('A detached test cannot apply budgets.');
  if (opts.ipMode==='byop' && !opts.proxy?.length) throw Error('BYOP requires a proxy.');
  if (opts.proxy?.length && opts.ipMode && opts.ipMode!=='byop') throw Error('Proxy conflicts with IP mode.');
}

function assertId(id:string) {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(id) || typeof id!=='string') throw Error('Invalid run identifier');
}

function printSummary(report: RunReport, outDir: string, local: boolean, reportUrl?: string): void {
  const s = report.summary;
  const v = report.run.verdict.toUpperCase();
  console.log(`\n  ${BRAND.name} launch report — ${report.run.host}`);
  console.log(`  Verdict: ${v}`);
  console.log(`  Sessions: ${s.sessions} browser · ${s.requests} requests · ${formatPercent(s.requestFailureRate)} failed`);
  if (s.ttfb) console.log(`  TTFB: p50 ${formatMs(s.ttfb.p50)} · p95 ${formatMs(s.ttfb.p95)} · p99 ${formatMs(s.ttfb.p99)}`);
  if (s.lcpMobile && s.lcpMobile.count>=2) console.log(`  LCP: mobile p75 ${formatMs(s.lcpMobile.p75)} · desktop p75 ${formatMs(s.lcpDesktop?.p75)}`);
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
  if (!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))
    throw Error('Local execution is limited to loopback fixtures until isolation is verified.');
  const target = await validateTarget(url, { allowPrivateTargets: true });
  const profileName: ProfileName = opts.profile;
  let profile;
  try {
    const resolved = resolveProfile(
      profileName,
      {
        visitors: opts.visitors != null ? Number(opts.visitors) : PROFILE_DEFAULTS[profileName].visitors,
        holdSeconds: opts.hold != null ? Number(opts.hold) : undefined,
        rampSeconds: opts.ramp != null ? Number(opts.ramp) : undefined,
        mobileShare: opts.mobileShare != null ? Number(opts.mobileShare) : undefined,
        ipMode: opts.ipMode ?? (opts.proxy?.length ? 'byop' : profileName === 'crowd' ? 'crowd' : 'auto'),
      },
      planByName('pro'),
    );
    if (resolved.warnings.length) throw Error('Workload adjusted. Set explicit supported values and retry.');
    profile = resolved.profile;
  } catch (err) {
    if (err instanceof ProfileError) throw new Error(err.message);
    throw err;
  }
  if (opts.proxy?.length) profile.ipMode = 'byop';
  if (opts.egressSources) process.env.EGRESS_SOURCES = opts.egressSources;
  if (opts.abortErrorRate != null && Number.isFinite(Number(opts.abortErrorRate))) profile.abort.errorRate = Math.min(1, Math.max(0.01, Number(opts.abortErrorRate)));
  if (opts.abortP95 != null && Number.isFinite(Number(opts.abortP95))) profile.abort.p95TtfbMs = Math.max(500, Number(opts.abortP95));

  const requested = {profile:profileName, visitors:Number(opts.visitors ?? PROFILE_DEFAULTS[profileName].visitors),
    rampSeconds:Number(opts.ramp ?? PROFILE_DEFAULTS[profileName].rampSeconds),
    holdSeconds:Number(opts.hold ?? PROFILE_DEFAULTS[profileName].holdSeconds), mobileShare:Number(opts.mobileShare ?? 0.3)};
  const effective = {profile:profile.name,visitors:profile.visitors,rampSeconds:profile.rampSeconds,
    holdSeconds:profile.holdSeconds,mobileShare:profile.mobileShare};
  if (JSON.stringify(requested)!==JSON.stringify(effective)) throw Error('Workload would be reduced. Specify valid parameters.');
  const workload = {requested,effective,limits:{visitors:500,holdSeconds:600,rampSeconds:120}};
  if(!opts.json) errOut('Local workload '+JSON.stringify(workload)+'\n');
  // Local echo endpoint for fixture IP verification.
  const echo = createServer((req, res) => {
    let ip = req.socket.remoteAddress ?? '';
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ip: ip === '::1' ? '::1' : ip }));
  });
  await new Promise<void>((resolveListen, reject) => {
    echo.once('error', reject);
    echo.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = echo.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const echoUrl = `http://127.0.0.1:${port}/ip`;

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
    process.stdout.write(JSON.stringify({ report, outDir, budgets, workload }, null, 2) + '\n');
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
    redirect:'error',
    signal: init.signal ?? AbortSignal.timeout(30000),
    headers: {
      ...(init.body ? { 'content-type': 'application/json','Idempotency-Key':crypto.randomUUID() } : {}),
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
    const e = new Error(`API request failed (${res.status})`);
    (e as Error & { code?: string; status?: number; details?: unknown }).code = err?.error;
    (e as Error & { code?: string; status?: number; details?: unknown }).status = res.status;
    (e as Error & { code?: string; status?: number; details?: unknown }).details = (data as { details?: unknown } | null)?.details;
    throw e;
  }
  return data as T;
}

async function runHosted(urlInput: string, opts: TestOpts): Promise<number> {
  const apiUrl = apiOrigin(opts.apiUrl || process.env.LOADPARTY_API_URL || '');
  if(opts.apiKey) errOut('Use LOADPARTY_API_KEY. Command arguments may appear in process listings.\n');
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
  assertId(run.id);
  if (opts.wait === false) {
    if (opts.json) process.stdout.write(JSON.stringify({run:{id:run.id},detached:true}, null, 2) + '\n');
    else console.log(`\n  Test queued: ${run.id}\n  Live: ${apiUrl}/app/runs/${run.id}`);
    return 0;
  }
  if (!opts.json) {
    console.log(`\n  ${BRAND.name} test queued (${run.id})`);
    console.log(`  Live: ${apiUrl}/app/runs/${run.id}`);
  }
  let lastStatus = '';
  let report: RunReport | null = null;
  let finalRun: TestRunPublic = run;
  const deadline = pollDeadline(run.deadlineAt,opts.waitSeconds);
  let consecutiveErrors = 0;
  if (opts.json) errOut('Run ID ' + run.id + '\n');
  while (Date.now() < deadline) {
    await sleep(Math.min(1200, Math.max(1,deadline-Date.now())));
    if(Date.now()>=deadline) break;
    let detail: {run:TestRunPublic;report?:RunReport};
    try {
      detail = await apiRequest(apiUrl,apiKey,`/api/runs/${run.id}`,{
        signal: AbortSignal.timeout(Math.max(1, Math.min(30000,deadline-Date.now())))
      });
      if(detail.run.id!==run.id) throw Error('Mismatched run');
      consecutiveErrors=0;
    } catch {
      if (++consecutiveErrors>=5) break;
      continue;
    }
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
  if (!['completed','aborted','failed'].includes(finalRun.status)) {
    if(opts.json) process.stdout.write(JSON.stringify({run:{id:run.id},detached:true})+'\n');
    errOut('Detached. The run may continue. Resume with loadparty report '+run.id+'\n');
    return 2;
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
    console.error('Test failed or no report was produced.');
    return 2;
  }
  if(report.run.id!==run.id || report.run.status!==finalRun.status || (finalRun.verdict && finalRun.verdict!==report.run.verdict))
    throw Error('Inconsistent report');
  assertId(finalRun.slug);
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
  const hosted = !opts.local && !!(opts.apiKey || process.env.LOADPARTY_API_KEY || opts.apiUrl);
  try {
    if (/[?#]/.test(url)) throw Error('Use an authorised URL without parameters or fragments.');
    preflightOptions(opts,hosted);
    const code = hosted ? await runHosted(url, opts) : await runLocal(url, opts);
    process.exitCode = code;
  } catch (err) {
    const e = err as Error & { code?: string; details?: unknown };
    console.error(`\n  Error: ${e.message}`);
    if (e.code === 'PLAN_REQUIRED' || e.code === 'QUOTA') console.error('  Tip: the open-source CLI can run locally with your own probes/IPs — subject to local limits: loadparty test <url> --local --i-own-this-site');
    process.exitCode = 2;
  }
}

async function reportCommand(target: string, opts: { apiUrl?: string; apiKey?: string; out?: string; open?: boolean }): Promise<void> {
  const apiUrl = apiOrigin(opts.apiUrl || process.env.LOADPARTY_API_URL || '');
  if(opts.apiKey) errOut('Use LOADPARTY_API_KEY. Command arguments may appear in process listings.\n');
  const apiKey = opts.apiKey || process.env.LOADPARTY_API_KEY || '';
  assertId(target);
  if (!apiKey) throw new Error('Set LOADPARTY_API_KEY to fetch a hosted report.');
  const detail = await apiRequest<{ run: TestRunPublic; report?: RunReport }>(apiUrl, apiKey, `/api/runs/${target}`);
  if(detail.run?.id!==target || (detail.report && detail.report.run.id!==target)) throw Error('Mismatched report');
  assertId(detail.run.slug);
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
    .option('--api-url <url>', 'Hosted control plane origin, also set by LOADPARTY_API_URL')
    .option('--api-key <key>', 'Deprecated. Supply through LOADPARTY_API_KEY instead.')
    .option('--out <dir>', 'Output directory for report.json / report.html')
    .option('--json', 'Print JSON report to stdout (progress goes to stderr)')
    .option('--open', 'Open the report in your browser')
    .option('--i-own-this-site', 'Confirm you own or are authorized to test the target (required for local mode)')
    .option('--mode <mode>', 'release requires PASS. report-only accepts completed diagnostic reports.', 'release')
    .option('--wait-seconds <seconds>', 'Hosted deadline override. Detaches without cancelling on timeout.')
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
    .option('--api-url <url>', 'Control plane URL or LOADPARTY_API_URL')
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
    .description('Start the LoadParty control plane')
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
