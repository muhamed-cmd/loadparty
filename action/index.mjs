#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { apiOrigin, evaluateBudgets, parseBudgets, pollDeadline } from './gate.mjs';

const input = (k,fallback='') => process.env['INPUT_'+k.toUpperCase()]?.trim() || fallback;
const sleep = n => new Promise(resolve => setTimeout(resolve, n));
function output(k,v) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,k+'='+String(v ?? '').replace(/[\r\n]/g,' ')+'\n');
}
function fail(message) { console.error('::error::'+message); process.exitCode = 1; }
const code = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(v);
const metric = n => Number.isFinite(n) ? n : '';
const apiKey = input('api_key');
const wait = input('wait_seconds');
async function main() {
  const api = apiOrigin(input('api_url'));
  const opts = {
    mode: input('mode','release'),
    budgetP95Ttfb: input('budget_p95_ttfb'),
    budgetLcpMobile: input('budget_lcp_mobile'),
    budgetErrorRate: input('budget_error_rate'),
    failOnCaveats: /^(1|true|yes)$/i.test(input('fail_on_caveats','false')),
  };
  if (!apiKey || !['release','report-only'].includes(opts.mode)) return fail('Set api_key and select a valid gate mode.');
  parseBudgets(opts);
  pollDeadline(undefined,wait);
  const target = new URL(input('url'));
  if (!['http:','https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash)
    return fail('Use a clean authorised URL without parameters or credentials.');
  const body = {url:target.href,profile:input('profile','launch'),visibility:input('visibility','private')};
  if(body.visibility !== 'private') return fail('Action runs are private. Publication requires independent review.');
  for(const [name,field,min] of [['visitors','visitors',1],['hold_seconds','holdSeconds',5],['ramp_seconds','rampSeconds',0]]) {
    if (!input(name)) continue;
    const n = Number(input(name));
    if(!Number.isSafeInteger(n) || n<min) return fail('Invalid '+name);
    body[field]=n;
  }
  if(input('regions')) body.regions=input('regions').split(',').map(r=>r.trim()).filter(Boolean);
  async function request(path,data,timeout=30000) {
    const res=await fetch(api+path,{
      method:data?'POST':'GET',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json',...(data?{'Idempotency-Key':crypto.randomUUID()}:{})},
      redirect:'error', body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(timeout),
    });
    if(!res.ok) throw Error('Request failed');
    return res.json();
  }
  const {run:queued}=await request('/api/tests',body);
  if(!code(queued?.id)) return fail('No valid run ID. Check the dashboard before retrying.');
  output('run_id',queued.id);
  console.log('LoadParty run '+queued.id+' queued. If detached, fetch with loadparty report '+queued.id+'.');
  const deadline=pollDeadline(queued.deadlineAt,wait);
  let attempts=0, detail;
  while(Date.now()<deadline) {
    await sleep(Math.min(1500,Math.max(1,deadline-Date.now())));
    if(Date.now()>=deadline) break;
    try {
      detail=await request('/api/runs/'+queued.id,undefined,Math.max(1,Math.min(30000,deadline-Date.now())));
      if(detail?.run?.id!==queued.id) throw Error('Inconsistent identity');
      attempts=0;
      if(['completed','failed','aborted'].includes(detail.run.status)) break;
    } catch { detail=undefined; if (++attempts>=5) break; }
  }
  if(!detail || !['completed','failed','aborted'].includes(detail.run.status))
    return fail('Detached from '+queued.id+'. The run may continue. Resume from its run ID.');
  const {run,report}=detail;
  if(!report?.summary || report.run?.id!==queued.id || !code(run.slug)) return fail('Run did not produce a matching report.');
  const verdict = run.verdict ?? report.run.verdict;
  if (!['pass','caveats','fail','inconclusive'].includes(verdict) ||
      verdict!==report.run.verdict || run.status!==report.run.status)
    return fail('Inconsistent report status or verdict.');
  const result=evaluateBudgets(report,opts);
  const s=report.summary;
  const link=api+'/r/'+run.slug;
  output('report_url',link);
  output('verdict',verdict);
  output('p95_ttfb_ms',metric(s.ttfb?.p95));
  output('mobile_lcp_ms',s.lcpMobile?.count>=2?metric(s.lcpMobile.p75):'');
  output('error_rate',metric(s.requestFailureRate));
  output('gate_passed',result.ok);
  const lines=[
    '## '+verdict.toUpperCase()+' — LoadParty launch test','',
    'Mode **'+opts.mode+'** · Gate **'+(result.ok?'passed':'failed')+'** · [Private report]('+link+')','',
    '| Metric | Result |','|---|---:|',
    '| Browser sessions | '+metric(s.sessions)+' |',
    '| Requests | '+metric(s.requests)+' |',
    '| p95 TTFB (ms) | '+metric(s.ttfb?.p95)+' |',
    '| Mobile LCP p75 (ms) | '+(s.lcpMobile?.count>=2?metric(s.lcpMobile.p75):'unavailable')+' |',
  ];
  if(!result.ok) lines.push('','### Budget failures','',...result.failures.map(f=>'- '+f));
  const summary=lines.join('\n')+'\n';
  if(process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
  process.stdout.write(summary);
  if(!result.ok) fail('LoadParty acceptance failed.');
}
main().catch(()=>fail('Request or configuration error. Check the dashboard before retrying.'));
