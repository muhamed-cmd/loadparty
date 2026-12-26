// One implementation for the standalone Action and bundled CLI.
export function parseBudgets(opts) {
  const values = {};
  for (const [k, label, maximum] of [
    ['budgetP95Ttfb', 'p95 TTFB', Infinity],
    ['budgetLcpMobile', 'mobile LCP', Infinity],
    ['budgetErrorRate', 'request failure rate', 100],
  ]) {
    if (opts[k] == null || opts[k] === '') continue;
    const value = Number(opts[k]);
    if (String(opts[k]).trim()==='' || !Number.isFinite(value) || value < 0 || value > maximum)
      throw Error('Invalid ' + label + ' budget');
    values[k] = value;
  }
  return values;
}
export function evaluateBudgets(report, opts = {}) {
  const failures = [];
  let limits;
  try { limits = parseBudgets(opts); }
  catch (error) { return {ok:false, failures:[error.message]}; }
  const s = report?.summary, run = report?.run;
  const mode = opts.mode ?? 'release';
  if (!['release','report-only'].includes(mode)) failures.push('Invalid gate mode');
  if (run?.status !== 'completed' || run?.aborted || !s) failures.push('Test did not complete');
  if (!['pass','fail','caveats','inconclusive'].includes(run?.verdict)) failures.push('Missing verdict');
  if ((mode === 'release' || opts.failOnCaveats) && run?.verdict !== 'pass')
    failures.push('Verdict is not PASS');
  if (mode === 'release' && (s?.coverage?.complete !== true || !(s?.requests > 0) || !(s?.sessions > 0) ||
      !Number.isFinite(s?.requestFailureRate) || s.requestFailureRate<0 || s.requestFailureRate>1 ||
      !(s?.ttfb?.count >= 1) || !Number.isFinite(s?.ttfb?.p95)))
    failures.push('Incomplete release evidence');
  for (const [k, name, measured, enough, unit] of [
    ['budgetP95Ttfb','p95 TTFB',s?.ttfb?.p95,s?.ttfb?.count >= 1,'ms'],
    ['budgetLcpMobile','mobile LCP p75',s?.lcpMobile?.p75,s?.lcpMobile?.count >= 2,'ms'],
    ['budgetErrorRate','request failure rate',Number.isFinite(s?.requestFailureRate) ? s.requestFailureRate * 100 : null,
      s?.requests > 0 && s?.requestFailureRate <= 1,'%'],
  ]) {
    if (limits[k] == null) continue;
    if (!enough || !Number.isFinite(measured) || measured < 0) failures.push(name + ' unavailable or insufficient samples');
    else if (measured > limits[k]) failures.push(name + ' exceeds budget ' + limits[k] + unit);
  }
  return {ok:failures.length===0,failures};
}
export function apiOrigin(raw) {
  const u = new URL(raw);
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
    !(u.protocol==='https:' || (u.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))))
    throw Error('Use an HTTPS API origin or loopback HTTP');
  return u.origin;
}
export function pollDeadline(deadlineAt, explicitSeconds, now = Date.now()) {
  if (explicitSeconds !== undefined && explicitSeconds !== '') {
    const n=Number(explicitSeconds);
    if(!Number.isInteger(n) || n<1 || n>7200) throw Error('Wait must be 1–7200 seconds');
    return now+n*1000;
  }
  const deadline = Date.parse(deadlineAt);
  return Number.isFinite(deadline)
    ? Math.min(now+7200000, Math.max(now+30000, deadline + 60000))
    : now+1800000;
}
