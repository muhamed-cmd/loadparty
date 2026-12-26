#!/usr/bin/env node
/**
 * LoadParty 24/7 soak harness (runs inside the `soak` container, image Node 24).
 *
 * Every cycle: health check → due run (small / medium / heavy) → validate the
 * report came back → append JSONL + host stats → update summary → alert on failure.
 *
 * Schedule defaults (7 days): small every 20 min (6 browsers), medium every 4 h
 * (24 browsers), heavy every 24 h (40 browsers); ~553 full pipeline runs/week.
 * Demo mode uses the built-in fragile demo site (safe, no third-party traffic,
 * no quota). target mode runs against SOAK_TARGET_URL (must be added + verified).
 *
 * Auth: SOAK_API_KEY (Bearer) or SOAK_OWNER_EMAIL + SOAK_DEV_AUTH_CODE (login).
 * Exits 0 only when the independent acceptance policy passes.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {minimumSessions,accept,checkController} from './soak-policy.mjs';

const env = process.env;
const num = (key, fallback) => {
  const raw = env[key];
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (key, fallback) => {
  const raw = env[key];
  if (raw == null || raw === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(raw).toLowerCase());
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t = Date.now()) => new Date(t).toISOString();

const cfg = {
  apiUrl: (env.SOAK_API_URL || 'http://app:4310').replace(/\/+$/, ''),
  apiKey: env.SOAK_API_KEY?.trim() || '',
  ownerEmail: (env.SOAK_OWNER_EMAIL || env.OWNER_EMAIL || '').trim().toLowerCase(),
  devAuthCode: env.SOAK_DEV_AUTH_CODE || env.DEV_AUTH_CODE || '',
  mode: (env.SOAK_MODE || 'demo').toLowerCase() === 'target' ? 'target' : 'demo',
  targetUrl: env.SOAK_TARGET_URL?.trim() || '',
  stateDir: env.SOAK_STATE_DIR || '/var/lib/loadparty-soak',
  dataDir: env.SOAK_DATA_DIR || env.DATA_DIR || '/data',
  days: num('SOAK_DAYS', 7),
  durationSeconds: num('SOAK_DURATION_SECONDS', 0),
  healthEverySec: Math.max(15, num('SOAK_HEALTH_EVERY_SEC', 60)),
  small: {
    everyMin: Math.max(0.1, num('SOAK_SMALL_EVERY_MIN', 20)),
    visitors: clamp(Math.trunc(num('SOAK_SMALL_VISITORS', 6)), 4, 40),
    hold: Math.max(8, num('SOAK_SMALL_HOLD', 8)),
    ramp: Math.max(0, num('SOAK_SMALL_RAMP', 2)),
  },
  medium: {
    everyMin: num('SOAK_MEDIUM_EVERY_HOURS', 4) > 0 ? Math.max(1, num('SOAK_MEDIUM_FIRST_MIN', 5)) : 0,
    everyHours: num('SOAK_MEDIUM_EVERY_HOURS', 4),
    visitors: clamp(Math.trunc(num('SOAK_MEDIUM_VISITORS', 24)), 4, 40),
    hold: Math.max(8, num('SOAK_MEDIUM_HOLD', 12)),
    ramp: Math.max(0, num('SOAK_MEDIUM_RAMP', 6)),
  },
  heavy: {
    enabled: bool('SOAK_HEAVY_ENABLED', true),
    everyHours: num('SOAK_HEAVY_EVERY_HOURS', 24),
    firstMin: Math.max(1, num('SOAK_HEAVY_FIRST_MIN', 20)),
    visitors: clamp(Math.trunc(num('SOAK_HEAVY_VISITORS', 40)), 4, 40),
    hold: Math.max(8, num('SOAK_HEAVY_HOLD', 20)),
    ramp: Math.max(0, num('SOAK_HEAVY_RAMP', 10)),
  },
  alertUrl: env.SOAK_ALERT_URL?.trim() || '',
  heartbeatUrl: env.SOAK_HEARTBEAT_URL?.trim() || '',
  alertCooldownSec: Math.max(30, num('SOAK_ALERT_COOLDOWN_SEC', 900)),
  heartbeatEverySec: Math.max(60, num('SOAK_HEARTBEAT_EVERY_SEC', 300)),
  deleteTargetRuns: bool('SOAK_DELETE_TARGET_RUNS', false),
  sessionThreshold: clamp(num('SOAK_MIN_SESSION_RATIO', 0.75), 0.1, 1),
};

if (cfg.mode === 'target' && !cfg.targetUrl) {
  console.error('[soak] SOAK_MODE=target requires SOAK_TARGET_URL');
  process.exit(2);
}
if (!cfg.apiKey && (!cfg.ownerEmail || !cfg.devAuthCode)) {
  console.error('[soak] Set SOAK_API_KEY, or OWNER_EMAIL + DEV_AUTH_CODE (default in private .env).');
  process.exit(2);
}

if(cfg.targetUrl && (/[?#]/.test(cfg.targetUrl) || new URL(cfg.targetUrl).username || new URL(cfg.targetUrl).password)) throw Error('Use a clean fixture URL');
const paths = {
  jsonl: join(cfg.stateDir, 'soak.jsonl'),
  summaryJson: join(cfg.stateDir, 'soak-summary.json'),
  summaryMd: join(cfg.stateDir, 'soak-summary.md'),
  start: join(cfg.stateDir, '.soak-start'),
  alerts: join(cfg.stateDir, 'soak-alerts.jsonl'),
};
mkdirSync(cfg.stateDir, { recursive: true });

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

// ---- persistence / state ----------------------------------------------------
const records = [];
const previousWindow=existsSync(paths.start) || existsSync(paths.jsonl) || existsSync(paths.summaryJson);
const alertsLog = [];
const startedAt = (() => {
  if (cfg.durationSeconds > 0) {
    const t = Date.now();
    try { writeFileSync(paths.start, String(t)); } catch { /* ignore */ }
    return t;
  }
  try {
    if (existsSync(paths.start)) {
      const t = Number(readFileSync(paths.start, 'utf8').trim());
      if (Number.isFinite(t) && t > 0) return t;
    }
  } catch { /* ignore */ }
  const t = Date.now();
  try { writeFileSync(paths.start, String(t)); } catch { /* ignore */ }
  return t;
})();
if (existsSync(paths.jsonl)) {
  for (const line of readFileSync(paths.jsonl, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
  }
}
const endAt = cfg.durationSeconds > 0
  ? startedAt + cfg.durationSeconds * 1000
  : cfg.days > 0
    ? startedAt + cfg.days * 86400 * 1000
    : Infinity;

let prior;
if(existsSync(paths.summaryJson)) prior=JSON.parse(readFileSync(paths.summaryJson,'utf8'));
if(prior?.startedAt!==iso(startedAt)) prior=null;
const restarts=previousWindow ? (prior?.restarts??0)+1 : 0;
let deliveryErrors=prior?.deliveryErrors??0;
let sent=prior?.alertsSent??0;
const health = prior?.health ?? { checks: 0, failures: 0, lastOkAt: null, lastFailAt: null, lastLatencyMs: null };

// ---- auth -------------------------------------------------------------------
let auth = null; // { authorization } | { cookie }
let authAttempts = 0;

async function login() {
  if (cfg.apiKey) return { authorization: `Bearer ${cfg.apiKey}` };
  const res = await fetch(`${cfg.apiUrl}/api/auth/dev`, {
    method: 'POST', redirect:'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: cfg.ownerEmail, name: 'Soak Harness', code: cfg.devAuthCode }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`login failed (${res.status}): ${text.slice(0, 200)}`);
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const cookie = raw.map((s) => String(s).split(';')[0].trim()).find((s) => s.startsWith('lp_session='));
  if (!cookie) throw new Error('login succeeded but no lp_session cookie was returned');
  return { cookie };
}

async function ensureAuth(force = false) {
  if (auth && !force) return auth;
  authAttempts++;
  auth = await login();
  return auth;
}

function authHeaders(extra = {}) {
  return { ...(auth?.authorization ? { authorization: auth.authorization } : {}), ...(auth?.cookie ? { cookie: auth.cookie } : {}), ...extra };
}

async function apiFetch(path, options = {}, { allowRelogin = true } = {}) {
  await ensureAuth();
  const headers = authHeaders({ ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) });
  let res = await fetch(`${cfg.apiUrl}${path}`, { ...options, redirect:'error', headers, signal: AbortSignal.timeout(options.timeoutMs || 30_000) });
  if (res.status === 401 && allowRelogin && !cfg.apiKey) {
    await ensureAuth(true);
    const retryHeaders = authHeaders({ ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) });
    res = await fetch(`${cfg.apiUrl}${path}`, { ...options, redirect:'error', headers: retryHeaders, signal: AbortSignal.timeout(options.timeoutMs || 30_000) });
  }
  return res;
}

// ---- alerts & heartbeat -----------------------------------------------------
const lastAlertAt = new Map();
async function notify(kind, message) {
  const now = Date.now();
  const last = lastAlertAt.get(kind) ?? 0;
  if (now - last < cfg.alertCooldownSec * 1000) return;
  lastAlertAt.set(kind, now);
  const row = { ts: iso(now), kind, message };
  alertsLog.push(row);
  try { appendFileSync(paths.alerts, JSON.stringify(row) + '\n'); } catch { /* ignore */ }
  console.error(`[soak][ALERT] ${kind}: ${message}`);
  if (!cfg.alertUrl) return;
  try {
    let u;
    try { u = new URL(cfg.alertUrl); } catch { u = null; }
    const isNtfy = !!u && /(^|\.)ntfy\.sh$/i.test(u.hostname);
    if (isNtfy) {
      const response=await fetch(cfg.alertUrl, { method: 'POST', redirect:'error', headers: { Title: 'LoadParty soak alert', Priority: 'high', Tags: 'warning' }, body: `${kind}: ${message}`.slice(0, 3900), signal: AbortSignal.timeout(10_000) });
      if(!response.ok) throw Error("Delivery failed");
    } else {
      const response=await fetch(cfg.alertUrl, { method: 'POST', redirect:'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `LoadParty soak alert — ${kind}: ${message}`.slice(0, 3900), kind, source: 'loadparty-soak' }), signal: AbortSignal.timeout(10_000) });
      if(!response.ok) throw Error("Delivery failed");
    }
    sent++;
  } catch (err) {
    deliveryErrors++;
    console.error(`[soak] alert webhook failed: ${err?.message || err}`);
  }
}

let lastHeartbeatAt = 0;
async function heartbeat() {
  if (!cfg.heartbeatUrl) return;
  const now = Date.now();
  if (now - lastHeartbeatAt < cfg.heartbeatEverySec * 1000) return;
  lastHeartbeatAt = now;
  try {
    const response=await fetch(cfg.heartbeatUrl, { method: 'POST', redirect:'error', body: 'ok', signal: AbortSignal.timeout(10_000) });
      if(!response.ok) throw Error("Delivery failed");
  } catch (err) {
    deliveryErrors++;
    console.error(`[soak] heartbeat ping failed: ${err?.message || err}`);
  }
}

// ---- host stats -------------------------------------------------------------
function hostStats() {
  const out = {};
  try {
    out.memTotalMB = Math.round(os.totalmem() / 1048576);
    out.memFreeMB = Math.round(os.freemem() / 1048576);
    // Linux containers see the host's /proc/meminfo; MemAvailable is the useful number.
    try {
      const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) out.memAvailableMB = Math.round(Number(m[1]) / 1024);
    } catch { /* non-Linux */ }
    out.load1 = Number(os.loadavg()[0]?.toFixed(2) ?? 0);
  } catch { /* ignore */ }
  try {
    const fs = statfsSync(cfg.dataDir);
    out.diskFreeGB = Number(((fs.bavail * fs.bsize) / 1e9).toFixed(2));
  } catch { /* ignore */ }
  try {
    const dbFile = join(cfg.dataDir, 'loadparty.db');
    let bytes = 0;
    try { bytes += statSync(dbFile).size; } catch { /* ignore */ }
    try { out.walMB = Number((statSync(dbFile + '-wal').size / 1048576).toFixed(2)); bytes += statSync(dbFile + '-wal').size; } catch { /* ignore */ }
    out.dbMB = Number((bytes / 1048576).toFixed(2));
  } catch { /* ignore */ }
  return out;
}

function readJsonSafe(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// ---- health & runs ----------------------------------------------------------
async function checkHealth() {
  const t = Date.now();
  health.checks++;
  try {
    await checkController(cfg.apiUrl);
    const ms = Date.now() - t;
    health.lastLatencyMs = ms;
    health.lastOkAt = iso();
    return { ok: true, ms };
  } catch (err) {
    health.failures++;
    health.lastFailAt = iso();
    return { ok: false, error: err?.message || String(err) };
  }
}

async function createRun(kind, spec) {
  const payload = cfg.mode === 'demo'
    ? { visitors: spec.visitors, holdSeconds: spec.hold, rampSeconds: spec.ramp }
    : { url: cfg.targetUrl, profile: 'launch', visitors: spec.visitors, holdSeconds: spec.hold, rampSeconds: spec.ramp, visibility: 'private', label: `soak-${kind}` };
  const path = cfg.mode === 'demo' ? '/api/demo' : '/api/tests';
  const maxRetries = Math.max(1, Math.trunc(num('SOAK_BUSY_RETRIES', 8)));
  const retryDelayMs = cfg.durationSeconds > 0
    ? Math.min(5_000, Math.max(1_000, num('SOAK_BUSY_RETRY_MS', 2_000)))
    : Math.max(5_000, num('SOAK_BUSY_RETRY_MS', 30_000));
  let lastError = '';
  const headers={'Idempotency-Key':randomUUID()};
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await checkController(cfg.apiUrl,true);
    const res = await apiFetch(path, { method: 'POST', headers, body: JSON.stringify(payload) });
    const text = await res.text();
    const body = readJsonSafe(text);
    if (res.ok && body?.run?.id) return body.run;
    lastError = `HTTP ${res.status}: ${body?.message || body?.error || text.slice(0, 180)}`;
    // Busy (manual test running) or rate limit → back off and retry rather than alerting.
    if ((res.status === 409 || res.status === 429) && attempt < maxRetries) {
      await sleep(retryDelayMs);
      continue;
    }
    throw new Error(lastError);
  }
  throw new Error(lastError);
}

async function runOne(kind, spec) {
  const t0 = Date.now();
  const run = await createRun(kind, spec);
  const timeoutMs = kind === 'heavy' ? 420_000 : kind === 'medium' ? 300_000 : 180_000;
  const deadline = Date.now() + timeoutMs;
  let detail = null;
  let finished = false;
  while (Date.now() < deadline) {
    const res = await apiFetch(`/api/runs/${run.id}`, { timeoutMs: 20_000 });
    if (res.ok) {
      detail = await res.json();
      const status = detail?.run?.status;
      if (['completed', 'failed', 'aborted', 'blocked'].includes(status)) {
        finished = true;
        break;
      }
    }
    await sleep(2_000);
  }
  const durationMs = Date.now() - t0;
  if (!finished || !detail?.run) {
    try { await apiFetch(`/api/runs/${run.id}/abort`, { method: 'POST', timeoutMs: 10_000 }); } catch { /* best-effort */ }
    throw new Error(`run ${run.id} timed out in status ${detail?.run?.status ?? 'unknown'} after ${Math.round(timeoutMs / 1000)}s`);
  }
  const r = detail.run;
  const report = detail.report;
  const s = report?.summary;
  const minSessions = minimumSessions(spec.visitors, cfg.sessionThreshold);
  const ok = r.status === 'completed' && r.id===run.id && report?.run?.id===run.id &&
    report.run.status==='completed' && !report.run.aborted && s?.coverage?.complete===true &&
    s.visitorsRequested===spec.visitors && s.coverage.browserCompleted>=minSessions &&
    (s.sessions ?? 0) >= minSessions && (s.requests ?? 0) > 0;
  const record = {
    ts: iso(),
    kind,
    mode: cfg.mode,
    ok,
    runId: run.id,
    slug: r.slug,
    status: r.status,
    verdict: r.verdict ?? null,
    aborted: r.status === 'aborted' || !!report?.run?.aborted,
    abortReason: r.abortReason ?? null,
    error: r.error ?? null,
    sessions: s?.sessions ?? null,
    requests: s?.requests ?? null,
    failedRequests: s?.failedRequests ?? null,
    pageSuccessRate: s?.pageSuccessRate ?? null,
    p95TtfbMs: s?.ttfb?.p95 ?? null,
    mobileLcpMs: s?.lcpMobile?.p75 ?? null,
    uniqueIps: s?.uniqueIps ?? null,
    findings: Array.isArray(report?.findings) ? report.findings.length : null,
    durationMs,
    ...hostStats(),
  };
  if (!ok && r.status === 'completed') {
    record.failureReason = `report mismatch: sessions ${record.sessions ?? 0} (need ${minSessions}), requests ${record.requests ?? 0}`;
  } else if (r.status === 'aborted') {
    record.failureReason = r.abortReason || 'aborted';
  } else if (r.status !== 'completed') {
    record.failureReason = r.error || `status ${r.status}`;
  }
  if (cfg.deleteTargetRuns && cfg.mode === 'target' && r.status === 'completed') {
    try { await apiFetch(`/api/runs/${run.id}`, { method: 'DELETE' }); } catch { /* keep run */ }
  }
  return record;
}

// ---- summary -----------------------------------------------------------------
function buildSummary(status = 'running') {
  const runs = records.filter((r) => r.kind !== 'health');
  const byKind = {};
  for (const r of runs) {
    const k = r.kind || 'unknown';
    byKind[k] ??= { count: 0, ok: 0, verdicts: {}, avgDurationMs: 0, totalDurationMs: 0, sessions: 0, failedRuns: 0 };
    const b = byKind[k];
    b.count++;
    if (r.ok) b.ok++;
    const v = r.verdict || 'none';
    b.verdicts[v] = (b.verdicts[v] || 0) + 1;
    b.totalDurationMs += r.durationMs || 0;
    b.avgDurationMs = Math.round(b.totalDurationMs / b.count);
    b.sessions += r.sessions || 0;
    if (!r.ok) b.failedRuns++;
  }
  const failures = runs.filter((r) => !r.ok).slice(-25).map((r) => ({
    ts: r.ts, kind: r.kind, runId: r.runId, status: r.status, verdict: r.verdict ?? null, reason: r.failureReason || r.error || null,
  }));
  const total = runs.length;
  const ok = runs.filter((r) => r.ok).length;
  return {
    harness: 'loadparty-soak',
    build: process.env.LOADPARTY_BUILD_SHA256 || null,
    version: 1,
    mode: cfg.mode,
    target: cfg.mode === 'target' ? cfg.targetUrl : 'built-in demo-site',
    status,
    startedAt: iso(startedAt),
    updatedAt: iso(),
    expectedEndAt: Number.isFinite(endAt) ? iso(endAt) : null,
    runDays: cfg.days,
    schedule: {
      healthEverySec: cfg.healthEverySec,
      small: { everyMin: cfg.small.everyMin, visitors: cfg.small.visitors, hold: cfg.small.hold, ramp: cfg.small.ramp },
      medium: cfg.medium.everyHours > 0 ? { everyHours: cfg.medium.everyHours, visitors: cfg.medium.visitors, hold: cfg.medium.hold, ramp: cfg.medium.ramp } : null,
      heavy: cfg.heavy.enabled && cfg.heavy.everyHours > 0 ? { everyHours: cfg.heavy.everyHours, visitors: cfg.heavy.visitors, hold: cfg.heavy.hold, ramp: cfg.heavy.ramp } : null,
    },
    totals: { runs: total, ok, failed: total - ok, passRate: total ? Number((ok / total).toFixed(4)) : null },
    byKind,
    health: { ...health },
    alertsSent: sent, restarts, deliveryErrors,
    expected: {
      health: Math.ceil((Math.min(endAt,Date.now())-startedAt)/(cfg.healthEverySec*1000)),
      small: Math.ceil((Math.min(endAt,Date.now())-startedAt)/(cfg.small.everyMin*60000)),
      medium: cfg.medium.everyHours>0 ? Math.max(0,Math.ceil((Math.min(endAt,Date.now())-startedAt-cfg.medium.everyMin*60000)/(cfg.medium.everyHours*3600000))) : 0,
      heavy: cfg.heavy.enabled && cfg.heavy.everyHours>0 ? Math.max(0,Math.ceil((Math.min(endAt,Date.now())-startedAt-cfg.heavy.firstMin*60000)/(cfg.heavy.everyHours*3600000))) : 0
    },
    failures,
    lastRun: runs[runs.length - 1] ?? null,
  };
}

function writeSummary(status = 'running') {
  const summary = buildSummary(status);
  const tmp = paths.summaryJson + '.tmp';
  writeFileSync(tmp, JSON.stringify(summary, null, 2));
  renameSync(tmp, paths.summaryJson);
  writeFileSync(paths.summaryMd, renderMarkdown(summary));
  return summary;
}

function renderMarkdown(s) {
  const lines = [];
  lines.push(`# LoadParty soak — ${s.mode === 'demo' ? 'built-in demo' : s.target}`);
  lines.push('');
  lines.push(`**Status:** ${s.status} · **Started:** ${s.startedAt} · **Updated:** ${s.updatedAt}${s.expectedEndAt ? ` · **Expected end:** ${s.expectedEndAt}` : ''}`);
  lines.push('');
  lines.push(`**Runs:** ${s.totals.runs} total · ${s.totals.ok} ok · ${s.totals.failed} failed${s.totals.passRate != null ? ` (${(s.totals.passRate * 100).toFixed(1)}% pass)` : ''} · **Health checks:** ${s.health.checks} (${s.health.failures} failed)`);
  lines.push('');
  lines.push('| Kind | Runs | OK | Avg duration | Sessions | Verdicts |');
  lines.push('|---|---:|---:|---:|---:|---|');
  for (const [k, b] of Object.entries(s.byKind)) {
    lines.push(`| ${k} | ${b.count} | ${b.ok} | ${(b.avgDurationMs / 1000).toFixed(1)}s | ${b.sessions} | ${Object.entries(b.verdicts).map(([v, n]) => `${v}:${n}`).join(', ') || '—'} |`);
  }
  if (s.lastRun) {
    const r = s.lastRun;
    lines.push('');
    lines.push(`**Last run:** ${r.ts} · ${r.kind} · ${r.status}${r.verdict ? ` / ${r.verdict}` : ''} · ${r.sessions ?? '?'} sessions · p95 TTFB ${r.p95TtfbMs ?? '—'}ms · mobile LCP ${r.mobileLcpMs ?? '—'}ms · ${r.durationMs}ms${r.failureReason ? ` · **${r.failureReason}**` : ''}`);
  }
  if (s.failures.length) {
    lines.push('');
    lines.push('## Recent failures');
    lines.push('');
    lines.push('| Time | Kind | Run | Status | Verdict | Reason |');
    lines.push('|---|---|---|---|---|---|');
    for (const f of s.failures.slice().reverse()) {
      lines.push(`| ${f.ts} | ${f.kind} | ${f.runId ?? '—'} | ${f.status ?? '—'} | ${f.verdict ?? '—'} | ${String(f.reason ?? '').replace(/\|/g, '/')} |`);
    }
  }
  if (s.alertsSent) lines.push('', `**Alerts sent:** ${s.alertsSent} (see soak-alerts.jsonl)`);
  lines.push('');
  return lines.join('\n');
}

// ---- main loop ---------------------------------------------------------------
async function main() {
  console.log(`[soak] LoadParty 24/7 soak starting — mode=${cfg.mode}${cfg.mode === 'target' ? ` target=${cfg.targetUrl}` : ''}`);
  console.log(`[soak] api=${cfg.apiUrl} auth=${cfg.apiKey ? 'api-key' : `owner:${cfg.ownerEmail}`} state=${cfg.stateDir}`);
  console.log(`[soak] schedule: health/${cfg.healthEverySec}s · small/${cfg.small.everyMin}min (${cfg.small.visitors} visitors) · medium/${cfg.medium.everyHours}h (${cfg.medium.visitors}) · heavy/${cfg.heavy.enabled ? `${cfg.heavy.everyHours}h (${cfg.heavy.visitors})` : 'off'}`);
  console.log(`[soak] window: ${new Date(startedAt).toISOString()} → ${Number.isFinite(endAt) ? new Date(endAt).toISOString() : 'forever'}${records.length ? ` (resuming with ${records.length} existing records)` : ''}`);

  try {
    await ensureAuth();
  } catch (err) {
    console.error(`[soak] cannot authenticate: ${err?.message || err}`);
    await notify('auth', `soak cannot log in: ${err?.message || err}`);
    writeSummary('failed');
    // Back off before exiting so `restart: on-failure` does not hammer the login endpoint.
    await sleep(30_000);
    process.exit(1);
  }
  console.log(`[soak] authenticated via ${cfg.apiKey ? 'API key' : 'owner login'}`);

  const t0 = Date.now();
  const lastTsOf = (k) => {
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i]?.kind === k && records[i]?.ts) {
        const parsed = Date.parse(records[i].ts);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return null;
  };
  const lastSmall = lastTsOf('small');
  const lastMedium = lastTsOf('medium');
  const lastHeavy = lastTsOf('heavy');

  let nextSmall = lastSmall != null ? Math.max(t0, lastSmall + cfg.small.everyMin * 60_000) : t0;
  let nextMedium = cfg.medium.everyHours > 0
    ? (lastMedium != null
        ? Math.max(t0, lastMedium + cfg.medium.everyHours * 3_600_000)
        : Math.max(t0, startedAt + cfg.medium.everyMin * 60_000))
    : Infinity;
  let nextHeavy = cfg.heavy.enabled && cfg.heavy.everyHours > 0
    ? (lastHeavy != null
        ? Math.max(t0, lastHeavy + cfg.heavy.everyHours * 3_600_000)
        : Math.max(t0, startedAt + cfg.heavy.firstMin * 60_000))
    : Infinity;
  let finalStatus = 'complete';

  let healthTask;
  const pulse=()=>{
    if(healthTask || stopping || Date.now()>=endAt) return;
    healthTask=(async()=>{
      const h=await checkHealth();
      if(!h.ok) await notify('health','Controller liveness failed');
      else await heartbeat();
      writeSummary('running');
    })().catch(()=>{deliveryErrors++;}).finally(()=>{healthTask=null;});
  };
  writeSummary('running');
  pulse();
  const monitor=setInterval(pulse,cfg.healthEverySec*1000);
  while (!stopping && Date.now() < endAt) {
    // Pick the highest-priority due run (heavy > medium > small), one at a time.
    const now = Date.now();
    let kind = null;
    if (now >= nextHeavy) kind = 'heavy';
    else if (now >= nextMedium) kind = 'medium';
    else if (now >= nextSmall) kind = 'small';

    if (kind) {
      const spec = cfg[kind];
      let record;
      try {
        record = await runOne(kind, spec);
      } catch (err) {
        record = { ts: iso(), kind, mode: cfg.mode, ok: false, runId: null, status: 'harness-error', error: err?.message || String(err), failureReason: err?.message || String(err), durationMs: 0, ...hostStats() };
      }
      records.push(record);
      try { appendFileSync(paths.jsonl, JSON.stringify(record) + '\n'); } catch (err) { console.error(`[soak] could not append jsonl: ${err?.message || err}`); }
      writeSummary('running');
      const summary = record.ok
        ? `ok verdict=${record.verdict ?? '—'} sessions=${record.sessions ?? '?'} req=${record.requests ?? '?'} p95=${record.p95TtfbMs ?? '—'}ms lcpM=${record.mobileLcpMs ?? '—'}ms dur=${(record.durationMs / 1000).toFixed(1)}s`
        : `FAILED status=${record.status} verdict=${record.verdict ?? '—'} reason=${record.failureReason || record.error || '?'}`;
      console.log(`[soak] ${iso()} ${kind.padEnd(6)} ${summary}`);
      if (record.ok) await heartbeat();
      else await notify(`run-${kind}`, `run ${record.runId ?? '(not created)'} failed: ${record.failureReason || record.error || record.status}`);

      // Skip missed slots instead of creating a catch-up burst. The gate rejects missing samples.
      const advance=(previous,interval)=>previous+(1+Math.floor((Date.now()-previous)/interval))*interval;
      if (kind === 'small') nextSmall = advance(nextSmall,cfg.small.everyMin * 60_000);
      else if (kind === 'medium') nextMedium = advance(nextMedium,cfg.medium.everyHours * 3_600_000);
      else nextHeavy = advance(nextHeavy,cfg.heavy.everyHours * 3_600_000);
      continue;
    }

    const next = Math.min(nextSmall, nextMedium, nextHeavy, endAt);
    const wait = Math.max(250, Math.min(5_000, next - Date.now()));
    await sleep(wait);
  }

  clearInterval(monitor);
  await healthTask;
  if (stopping && Date.now() < endAt) finalStatus = 'stopped';
  const summary = writeSummary(finalStatus);
  console.log(`[soak] done — status=${finalStatus} runs=${summary.totals.runs} ok=${summary.totals.ok} failed=${summary.totals.failed} healthFailures=${summary.health.failures}`);
  console.log(`[soak] summary: ${paths.summaryJson}`);
  console.log(`[soak] summary md: ${paths.summaryMd}`);
  process.exit(accept(summary).accepted ? 0 : 1);
}

process.on('unhandledRejection', (err) => {
  console.error('[soak] unhandled rejection:', err);
});
main().catch(async (err) => {
  console.error('[soak] fatal:', err);
  try { writeSummary('failed'); } catch { /* ignore */ }
  try { await notify('fatal', err?.message || String(err)); } catch { /* ignore */ }
  await sleep(15_000);
  process.exit(1);
});
