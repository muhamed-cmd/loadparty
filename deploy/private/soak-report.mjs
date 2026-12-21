#!/usr/bin/env node
/**
 * Turn soak.jsonl (+ soak-summary.json if present) into a readable week report.
 *
 *   docker compose -f deploy/private/docker-compose.private.yml \
 *     run --rm --no-deps --entrypoint node soak \
 *     /opt/loadparty/private/soak-report.mjs /var/lib/loadparty-soak/soak.jsonl > soak-report.md
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const input = process.argv[2] || '/var/lib/loadparty-soak/soak.jsonl';
const outArg = process.argv[3];
if (!existsSync(input)) {
  console.error(`[soak-report] not found: ${input}`);
  process.exit(1);
}
const records = readFileSync(input, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const runs = records.filter((r) => r.kind !== 'health');
const summaryPath = join(dirname(input), 'soak-summary.json');
let summary = null;
try { if (existsSync(summaryPath)) summary = JSON.parse(readFileSync(summaryPath, 'utf8')); } catch { /* ignore */ }

const dayKey = (ts) => String(ts || '').slice(0, 10);
const byDay = new Map();
const byKind = new Map();
for (const r of runs) {
  const d = dayKey(r.ts);
  if (!byDay.has(d)) byDay.set(d, { runs: 0, ok: 0, verdicts: {}, sessions: 0, failures: 0 });
  const b = byDay.get(d);
  b.runs++; if (r.ok) b.ok++; else b.failures++;
  b.sessions += r.sessions || 0;
  const v = r.verdict || 'none'; b.verdicts[v] = (b.verdicts[v] || 0) + 1;
  if (!byKind.has(r.kind)) byKind.set(r.kind, { runs: 0, ok: 0, durations: [], verdicts: {} });
  const k = byKind.get(r.kind);
  k.runs++; if (r.ok) k.ok++; k.durations.push(r.durationMs || 0);
  const kv = r.verdict || 'none'; k.verdicts[kv] = (k.verdicts[kv] || 0) + 1;
}
const totalOk = runs.filter((r) => r.ok).length;
const failures = runs.filter((r) => !r.ok);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0);

const L = [];
L.push('# LoadParty — 7-day soak report');
L.push('');
const first = runs[0]?.ts;
const last = runs[runs.length - 1]?.ts;
L.push(`- Window: **${first ?? '—'} → ${last ?? '—'}** (${byDay.size} day(s))`);
L.push(`- Runs: **${runs.length}** · OK: **${totalOk}** · Failed: **${failures.length}** · Pass rate: **${pct(totalOk, runs.length)}**`);
if (summary?.health) L.push(`- Health checks: **${summary.health.checks}** (${summary.health.failures} failed); last latency ${summary.health.lastLatencyMs ?? '—'} ms`);
if (summary?.alertsSent) L.push(`- Alerts sent: **${summary.alertsSent}**`);
L.push('');
L.push('## Per day');
L.push('');
L.push('| Day (UTC) | Runs | OK | Failed | Sessions | Verdicts |');
L.push('|---|---:|---:|---:|---:|---|');
for (const [d, b] of [...byDay.entries()].sort()) {
  L.push(`| ${d} | ${b.runs} | ${b.ok} | ${b.failures} | ${b.sessions} | ${Object.entries(b.verdicts).map(([v, n]) => `${v}:${n}`).join(', ')} |`);
}
L.push('');
L.push('## Per kind');
L.push('');
L.push('| Kind | Runs | OK | Avg duration | Verdicts |');
L.push('|---|---:|---:|---:|---|');
for (const [k, b] of byKind.entries()) {
  L.push(`| ${k} | ${b.runs} | ${b.ok} | ${(avg(b.durations) / 1000).toFixed(1)}s | ${Object.entries(b.verdicts).map(([v, n]) => `${v}:${n}`).join(', ')} |`);
}
const minOf = (arr) => arr.reduce((a, b) => (b < a ? b : a), Infinity);
const maxOf = (arr) => arr.reduce((a, b) => (b > a ? b : a), -Infinity);
const mems = runs.map((r) => (typeof r.memAvailableMB === 'number' ? r.memAvailableMB : r.memFreeMB)).filter((n) => typeof n === 'number');
const dbs = runs.map((r) => r.dbMB).filter((n) => typeof n === 'number');
const disks = runs.map((r) => r.diskFreeGB).filter((n) => typeof n === 'number');
const loads = runs.map((r) => r.load1).filter((n) => typeof n === 'number');
if (mems.length || dbs.length) {
  L.push('');
  L.push('## Host trend (min/max across runs)');
  L.push('');
  if (mems.length) L.push(`- Available memory: **${minOf(mems)}–${maxOf(mems)} MB** (first ${mems[0]} → last ${mems[mems.length - 1]})`);
  if (loads.length) L.push(`- Load average (1m): ${minOf(loads).toFixed(2)}–${maxOf(loads).toFixed(2)}`);
  if (dbs.length) L.push(`- SQLite DB size: **${minOf(dbs)}–${maxOf(dbs)} MB** (first ${dbs[0]} → last ${dbs[dbs.length - 1]})`);
  if (disks.length) L.push(`- Free disk: ${minOf(disks).toFixed(1)}–${maxOf(disks).toFixed(1)} GB`);
}
L.push('');
L.push('## Verdict distribution');
L.push('');
const allVerdicts = {};
for (const r of runs) { const v = r.verdict || 'none'; allVerdicts[v] = (allVerdicts[v] || 0) + 1; }
for (const [v, n] of Object.entries(allVerdicts)) L.push(`- **${v}**: ${n}`);
if (failures.length) {
  L.push('');
  L.push('## Failures');
  L.push('');
  L.push('| Time | Kind | Run | Status | Verdict | Reason |');
  L.push('|---|---|---|---|---|---|');
  for (const r of failures) L.push(`| ${r.ts} | ${r.kind} | ${r.runId ?? '—'} | ${r.status ?? '—'} | ${r.verdict ?? '—'} | ${String(r.failureReason || r.error || '').replace(/\|/g, '/')} |`);
} else {
  L.push('');
  L.push('No harness failures recorded. Note: the built-in demo is designed to fail its verdict — "OK" here means the pipeline completed and produced a valid report.');
}
L.push('');
L.push('> Indicative synthetic test: read verdicts per run; one run is not statistical proof. See docs/METHODOLOGY.md.');
const out = L.join('\n');
if (outArg) { writeFileSync(outArg, out); console.error(`[soak-report] wrote ${outArg}`); } else process.stdout.write(out + '\n');
