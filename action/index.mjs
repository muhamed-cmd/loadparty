#!/usr/bin/env node
/**
 * LoadParty GitHub Action.
 * Triggers a hosted (or self-hosted) LoadParty test, waits for the report,
 * writes a job summary, sets outputs and enforces budgets.
 *
 * It never generates load from GitHub-hosted runners. The probes do the work.
 */
import { appendFileSync } from 'node:fs';

const input = (name, fallback = '') => (process.env[`INPUT_${name.toUpperCase()}`] ?? fallback).trim();
const apiUrl = input('api_url', 'http://localhost:4310').replace(/\/$/, '');
const apiKey = input('api_key');
const url = input('url');
const profile = input('profile', 'launch') || 'launch';
const visitors = input('visitors');
const holdSeconds = input('hold_seconds');
const rampSeconds = input('ramp_seconds');
const regions = input('regions');
const visibility = input('visibility', 'private') || 'private';
const waitSeconds = Number(input('wait_seconds', '360')) || 360;
const budgetP95 = input('budget_p95_ttfb');
const budgetLcp = input('budget_lcp_mobile');
const budgetErr = input('budget_error_rate');
const failOnCaveats = /^(1|true|yes)$/i.test(input('fail_on_caveats', 'false'));

function setOutput(name, value) {
  const safe = String(value ?? '').replace(/[\r\n]+/g, ' ');
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    appendFileSync(file, `${name}=${safe}\n`);
  } else {
    process.stdout.write(`::set-output name=${name}::${safe}\n`);
  }
}

function summary(md) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, md);
  process.stdout.write(md);
}

function fail(message) {
  console.error(`::error::${String(message).replace(/[\r\n]+/g, ' ')}`);
  process.exitCode = 1;
}

function parsePositiveNumber(raw, label) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${label}: "${raw}" (expected a non-negative number)`);
  return n;
}

async function request(path, init = {}) {
  const res = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      authorization: `Bearer ${apiKey}`,
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const e = new Error(data?.message || `HTTP ${res.status}`);
    e.code = data?.error;
    e.status = res.status;
    throw e;
  }
  return data;
}

function ms(v) {
  return v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`;
}
function pct(v) {
  return v == null ? '—' : `${(v * 100).toFixed(1)}%`;
}

async function main() {
  if (!apiKey) {
    return fail('Missing api_key. Create an API token in the LoadParty dashboard and store it as a repository secret.');
  }
  if (!url) return fail('Missing url input.');

  let parsedBudgetP95 = null;
  let parsedBudgetLcp = null;
  let parsedBudgetErr = null;
  try {
    if (budgetP95) parsedBudgetP95 = parsePositiveNumber(budgetP95, 'budget_p95_ttfb');
    if (budgetLcp) parsedBudgetLcp = parsePositiveNumber(budgetLcp, 'budget_lcp_mobile');
    if (budgetErr) parsedBudgetErr = parsePositiveNumber(budgetErr, 'budget_error_rate');
  } catch (err) {
    return fail(err.message);
  }

  let run;
  try {
    const body = { url, profile, visibility };
    if (visitors) body.visitors = parsePositiveNumber(visitors, 'visitors');
    if (holdSeconds) body.holdSeconds = parsePositiveNumber(holdSeconds, 'hold_seconds');
    if (rampSeconds) body.rampSeconds = parsePositiveNumber(rampSeconds, 'ramp_seconds');
    if (regions) body.regions = regions.split(',').map((r) => r.trim()).filter(Boolean);
    const created = await request('/api/tests', { method: 'POST', body: JSON.stringify(body) });
    run = created.run;
  } catch (err) {
    if (err.code === 'DOMAIN_UNVERIFIED') {
      return fail(`Domain is not verified: ${err.message} Add and verify it in LoadParty (${apiUrl}/app), then re-run.`);
    }
    if (err.code === 'QUOTA' || err.code === 'PLAN_REQUIRED') {
      return fail(`${err.message} (${apiUrl}/pricing)`);
    }
    return fail(`Could not start test: ${err.message}`);
  }
  console.log(`LoadParty run ${run.id} queued for ${run.url} (${profile}). Live: ${apiUrl}/app/runs/${run.id}`);
  const deadline = Date.now() + waitSeconds * 1000;
  let detail;
  let consecutivePollErrors = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      detail = await request(`/api/runs/${run.id}`);
      consecutivePollErrors = 0;
      if (['completed', 'aborted', 'failed'].includes(detail.run.status)) break;
    } catch (err) {
      consecutivePollErrors++;
      if (consecutivePollErrors >= 5) {
        return fail(`Polling failed repeatedly for run ${run.id}: ${err.message}`);
      }
    }
  }
  if (!detail || !['completed', 'aborted', 'failed'].includes(detail.run.status)) {
    return fail(`Timed out waiting for run ${run.id} after ${waitSeconds}s.`);
  }
  const report = detail.report;
  if (detail.run.status === 'failed' || !report) {
    return fail(`Test failed: ${detail.run.error || 'no report produced'}`);
  }
  const s = report.summary;
  const reportUrl = `${apiUrl}/r/${detail.run.slug}`;
  const verdict = detail.run.verdict || report.run.verdict;
  setOutput('run_id', detail.run.id);
  setOutput('report_url', reportUrl);
  setOutput('verdict', verdict);
  setOutput('p95_ttfb_ms', s.ttfb?.p95 ?? '');
  setOutput('mobile_lcp_ms', s.lcpMobile?.p75 ?? '');
  setOutput('error_rate', s.requestFailureRate ?? '');

  const failures = [];
  if (parsedBudgetP95 != null) {
    if (s.ttfb?.p95 == null) failures.push(`p95 TTFB unavailable (budget ${ms(parsedBudgetP95)})`);
    else if (s.ttfb.p95 > parsedBudgetP95) failures.push(`p95 TTFB ${ms(s.ttfb.p95)} > budget ${ms(parsedBudgetP95)}`);
  }
  if (parsedBudgetLcp != null) {
    const measuredLcp = s.lcpMobile?.p75 ?? s.lcpDesktop?.p75;
    if (measuredLcp == null) failures.push(`mobile LCP p75 unavailable (budget ${ms(parsedBudgetLcp)})`);
    else if (measuredLcp > parsedBudgetLcp) failures.push(`mobile LCP p75 ${ms(measuredLcp)} > budget ${ms(parsedBudgetLcp)}`);
  }
  if (parsedBudgetErr != null) {
    if (s.requestFailureRate == null) failures.push(`failure rate unavailable (budget ${parsedBudgetErr}%)`);
    else if (s.requestFailureRate > parsedBudgetErr / 100) {
      failures.push(`failure rate ${pct(s.requestFailureRate)} > budget ${parsedBudgetErr}%`);
    }
  }
  if (failOnCaveats && verdict !== 'pass') failures.push(`verdict is ${verdict}`);

  const badge =
    verdict === 'pass'
      ? '✅ PASS'
      : verdict === 'caveats'
        ? '⚠️ PASS WITH CAVEATS'
        : verdict === 'fail'
          ? '❌ FAIL'
          : '❔ INCONCLUSIVE';
  let md = `\n## ${badge} — LoadParty launch test\n\n`;
  md += `**Target:** ${detail.run.url} · **Profile:** ${profile} · **Report:** ${reportUrl}\n\n`;
  md += `| Metric | Result |\n|---|---|\n`;
  md += `| Sessions | ${s.sessions} browser${s.protocolVisitors ? ` + ${s.protocolVisitors} protocol` : ''} |\n`;
  md += `| Requests | ${s.requests} · ${pct(s.requestFailureRate)} failed |\n`;
  md += `| p95 TTFB | ${ms(s.ttfb?.p95)} (p50 ${ms(s.ttfb?.p50)}) |\n`;
  md += `| Mobile LCP p75 | ${ms(s.lcpMobile?.p75)}${s.lcpDesktop ? ` (desktop ${ms(s.lcpDesktop.p75)})` : ''} |\n`;
  md += `| CLS p75 | ${s.clsAll ? s.clsAll.p75.toFixed(2) : '—'} |\n`;
  md += `| Unique source IPs | ${s.uniqueIps} (${s.verifiedIps} verified) |\n`;
  if (detail.run.abortReason) md += `| Aborted | ${detail.run.abortReason} |\n`;
  if (report.findings?.length) {
    md += `\n### What to fix first\n\n`;
    for (const f of report.findings.slice(0, 4)) md += `- **${f.severity.toUpperCase()}** — ${f.title}\n`;
  }
  if (failures.length) {
    md += `\n### Budget failures\n\n${failures.map((f) => `- ❌ ${f}`).join('\n')}\n`;
  }
  md += `\n[Open the full report](${reportUrl})\n`;
  summary(md);

  if (failures.length) {
    for (const f of failures) console.error(`::error::${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => fail(err?.message || String(err)));
