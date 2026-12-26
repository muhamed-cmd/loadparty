import type { RunReport, ReportTimePoint } from '../core/types.js';
import { escapeHtml, formatMs, formatPercent } from '../core/format.js';
import { percentile } from '../core/stats.js';

const W = 880;
const H = 300;
const L = 46;
const R = 54;
const T = 20;
const B = 38;
const IW = W - L - R;
const IH = H - T - B;

function niceCeil(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  const nice =
    n <= 1 ? 1 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 3 ? 3 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 8 ? 8 : 10;
  return nice * pow;
}

function downsample(pts: ReportTimePoint[], limit = 180): ReportTimePoint[] {
  if (pts.length <= limit) return pts;
  const step = (pts.length - 1) / (limit - 1);
  const out: ReportTimePoint[] = [];
  for (let i = 0; i < limit; i++) out.push(pts[Math.round(i * step)]!);
  return out;
}

function sLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  return `${s.toFixed(s < 10 ? 1 : 0).replace(/\.0$/, '')}s`;
}

function tickLabel(v: number): string {
  if (Math.abs(v - Math.round(v)) < 0.05) return String(Math.round(v));
  return v.toFixed(1).replace(/\.0$/, '');
}

export function renderChart(report: RunReport): string {
  const raw = (report.timeSeries ?? []).filter((p) => p && Number.isFinite(p.t));
  const hasAny =
    raw.length >= 2 && raw.some((p) => (p.active ?? 0) > 0 || (p.p95TtfbMs != null && Number.isFinite(p.p95TtfbMs)));
  if (!hasAny) {
    return `<div class="empty"><span class="empty-mark">∅</span><p>Not enough data for a curve.</p><p class="small">The run ended before a usable load curve could be captured.</p></div>`;
  }

  const pts = downsample(raw);
  const maxActive = Math.max(0, ...raw.map((p) => p.active ?? 0));
  const p95Vals = raw.map((p) => p.p95TtfbMs).filter((v): v is number => v != null && Number.isFinite(v));
  const maxP95 = p95Vals.length ? Math.max(...p95Vals) : 0;

  const activeScale = Math.max(4, Math.ceil(maxActive / 4) * 4);
  const p95Scale = maxP95 > 0 ? Math.max(500, niceCeil(maxP95 / 1000) * 1000) : 1000;

  const minT = Math.min(...raw.map((p) => p.t));
  const maxT = Math.max(...raw.map((p) => p.t));
  const tSpan = Math.max(1, maxT - minT);

  // Error onset: first bucket with a non-zero error rate.
  let firstError: ReportTimePoint | null = null;
  for (const p of raw) {
    if ((p.errorRate ?? 0) > 0) {
      firstError = p;
      break;
    }
  }

  // Read pooled sample percentiles from the reducer. Never take a percentile of percentiles.
  const lowP95 = report.summary.lowP95;
  const peakP95 = report.summary.peakP95;

  const x = (t: number): number => L + ((t - minT) / tSpan) * IW;
  const yV = (v: number): number => T + IH - (Math.min(v, activeScale) / activeScale) * IH;
  const yT = (v: number): number => T + IH - (Math.min(v, p95Scale) / p95Scale) * IH;

  const parts: string[] = [];
  parts.push(
    `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(chartAria(report, maxActive, maxP95))}">`,
  );

  // defs
  parts.push(
    `<defs>
  <linearGradient id="lpArea" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#8f83ff" stop-opacity=".32"/>
    <stop offset="100%" stop-color="#8f83ff" stop-opacity=".04"/>
  </linearGradient>
  <filter id="lpSoft" x="-20%" y="-20%" width="140%" height="140%">
    <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#34426b" flood-opacity=".12"/>
  </filter>
</defs>`,
  );

  // horizontal grid + left axis labels
  const activeStep = activeScale / 4;
  for (let k = 0; k <= 4; k++) {
    const v = k * activeStep;
    const y = yV(v);
    parts.push(`<line x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#eef0f5" stroke-width="1"/>`);
    parts.push(
      `<text x="${L - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#8b95a6" font-family="ui-monospace,Menlo,monospace">${escapeHtml(tickLabel(v))}</text>`,
    );
  }
  parts.push(`<text x="${L - 8}" y="${T - 8}" text-anchor="end" font-size="10" fill="#8b95a6" font-weight="600">visitors</text>`);

  // right axis labels (p95 TTFB)
  const p95Step = p95Scale / 4;
  for (let k = 0; k <= 4; k++) {
    const v = k * p95Step;
    const y = yT(v);
    parts.push(
      `<text x="${W - R + 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" font-size="10.5" fill="#6254f5" font-family="ui-monospace,Menlo,monospace">${escapeHtml(sLabel(v))}</text>`,
    );
  }
  parts.push(`<text x="${W - R + 8}" y="${T - 8}" text-anchor="start" font-size="10" fill="#6254f5" font-weight="600">p95 TTFB</text>`);

  // x axis labels
  const xTicks = 6;
  for (let k = 0; k <= xTicks; k++) {
    const t = minT + (k / xTicks) * tSpan;
    parts.push(
      `<text x="${x(t).toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="10.5" fill="#8b95a6" font-family="ui-monospace,Menlo,monospace">${escapeHtml(tickLabel(t))}s</text>`,
    );
  }

  // error window shading
  if (firstError && firstError.t >= minT) {
    const x0 = x(firstError.t);
    parts.push(`<rect x="${x0.toFixed(1)}" y="${T}" width="${(W - R - x0).toFixed(1)}" height="${IH}" fill="#fff8e8" opacity=".7"/>`);
    parts.push(`<line x1="${x0.toFixed(1)}" y1="${T}" x2="${x0.toFixed(1)}" y2="${H - B}" stroke="#e5b04a" stroke-dasharray="4 4" stroke-width="1.2"/>`);
  }

  // active area + line
  const area = [`M ${x(pts[0]!.t).toFixed(1)} ${yV(0).toFixed(1)}`];
  const aLine = [`M ${x(pts[0]!.t).toFixed(1)} ${yV(pts[0]!.active ?? 0).toFixed(1)}`];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    const v = p.active ?? 0;
    area.push(`L ${x(p.t).toFixed(1)} ${yV(v).toFixed(1)}`);
    aLine.push(`L ${x(p.t).toFixed(1)} ${yV(v).toFixed(1)}`);
  }
  area.push(`L ${x(pts[pts.length - 1]!.t).toFixed(1)} ${yV(0).toFixed(1)} Z`);
  parts.push(`<path d="${area.join(' ')}" fill="url(#lpArea)"/>`);
  parts.push(`<path d="${aLine.join(' ')}" fill="none" stroke="#a79dff" stroke-width="2"/>`);

  if (report.summary.protocolVisitors > 0) {
    for (const [field,colour] of [['browserActive','#126b5c'],['replayActive','#b26c03']] as const) {
      const samples=pts.filter(p=>p[field]!=null);
      if (!samples.length) continue;
      const path=samples.map((p,i)=>(i?'L':'M')+x(p.t).toFixed(1)+' '+yV(p[field]!).toFixed(1)).join(' ');
      parts.push('<path d="'+path+'" stroke="'+colour+'" stroke-width="1.75" fill="none"/>');
    }
  }
  // p95 line + points
  const pPts: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (p.p95TtfbMs == null || !Number.isFinite(p.p95TtfbMs)) continue;
    const seg = `${pPts.length ? 'L' : 'M'} ${x(p.t).toFixed(1)} ${yT(p.p95TtfbMs).toFixed(1)}`;
    pPts.push(seg);
  }
  if (pPts.length) {
    parts.push(`<path d="${pPts.join(' ')}" fill="none" stroke="#6254f5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" filter="url(#lpSoft)"/>`);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      if (p.p95TtfbMs == null || !Number.isFinite(p.p95TtfbMs)) continue;
      parts.push(`<circle cx="${x(p.t).toFixed(1)}" cy="${yT(p.p95TtfbMs).toFixed(1)}" r="3" fill="#fff" stroke="#6254f5" stroke-width="2"/>`);
    }
  }

  // "errors begin" annotation
  if (firstError && firstError.t >= minT) {
    const ex = x(firstError.t);
    const ev = firstError.active ?? 0;
    const ey = yV(ev);
    const boxX = Math.min(W - 196, Math.max(L, ex + 10));
    parts.push(`<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="5" fill="#e5a01c" stroke="#fff" stroke-width="1.5"/>`);
    parts.push(
      `<g transform="translate(${boxX.toFixed(1)},${T + 6})"><rect x="0" y="0" width="186" height="40" rx="8" fill="#fff" stroke="#f0dcae"/><text x="10" y="16" font-size="10.5" font-weight="750" fill="#6b4900">Errors begin ≈ ${escapeHtml(tickLabel(ev))} visitors</text><text x="10" y="30" font-size="10" fill="#7c6a44">${firstError ? escapeHtml(`${Math.round(firstError.t)}s into the run`) : ''}</text></g>`,
    );
  }

  // abort annotation
  if (report.run?.aborted) {
    const at = maxT;
    const ax = x(at);
    const reason = report.run.abortReason ? escapeHtml(truncateStr(report.run.abortReason, 90)) : 'run aborted';
    parts.push(`<line x1="${ax.toFixed(1)}" y1="${T}" x2="${ax.toFixed(1)}" y2="${H - B}" stroke="#cf3d3d" stroke-width="1.4" stroke-dasharray="5 4"/>`);
    const bx = Math.max(L, ax - 90);
    parts.push(
      `<g transform="translate(${bx.toFixed(1)},${H - B + 8})"><text x="0" y="8" font-size="10" fill="#8f2323" font-weight="650">Aborted · ${reason}</text></g>`,
    );
  }

  parts.push('</svg>');

  // legend
  const legend =
    `<div class="chart-legend">` +
    `<span><i style="background:#d9d4ff"></i>Active visitors</span>` +
    (report.summary.protocolVisitors ? '<span><i style="background:#126b5c"></i>Browsers</span><span><i style="background:#b26c03"></i>Replay</span>' : '') +
    `<span><span class="ln" style="background:#6254f5"></span>p95 TTFB</span>` +
    (firstError ? `<span><i style="background:#e5a01c;border-radius:99px"></i>Errors begin</span>` : '') +
    `</div>`;

  // note pills
  const pills: string[] = [];
  if (report.summary.protocolVisitors) pills.push('<span class="note-pill">Separate peaks · browsers '+report.summary.browserPeak+' · replay '+report.summary.replayPeak+'</span>');
  if (lowP95 != null && peakP95 != null) {
    pills.push(`<span class="note-pill"><b>p95 TTFB</b> ${escapeHtml(formatMs(lowP95))} low load → ${escapeHtml(formatMs(peakP95))} peak</span>`);
  } else if (maxP95 > 0) {
    pills.push(`<span class="note-pill"><b>p95 TTFB</b> up to ${escapeHtml(formatMs(maxP95))}</span>`);
  }
  const cold = report.summary?.coldP95TtfbMs;
  const warm = report.summary?.warmP95TtfbMs;
  if (cold != null && warm != null) {
    pills.push(`<span class="note-pill"><b>Early attempts</b> p95 ${escapeHtml(formatMs(cold))} vs later ${escapeHtml(formatMs(warm))}</span>`);
  }
  const topEp = (report.errors?.endpoints ?? []).find((e) => e.failures > 0);
  if (topEp) {
    pills.push(`<span class="note-pill"><b>Top failure</b> ${escapeHtml(topEp.endpoint)} ${escapeHtml(formatPercent(topEp.failureRate))}</span>`);
  }
  if (report.run?.aborted && report.run.abortReason) {
    pills.push(`<span class="note-pill" style="background:#fdecec;border-color:#f3c6c6;color:#8f2323"><b>Aborted:</b> ${escapeHtml(report.run.abortReason)}</span>`);
  }
  if (pills.length) {
    return `<div class="chart-wrap">${parts.join('')}${legend}</div><div class="chart-note">${pills.join('')}</div>`;
  }
  return `<div class="chart-wrap">${parts.join('')}${legend}</div>`;
}

function truncateStr(v: string, max: number): string {
  return v.length <= max ? v : `${v.slice(0, max - 1)}…`;
}

function chartAria(report: RunReport, maxActive: number, maxP95: number): string {
  const bits: string[] = [];
  if (maxActive > 0) bits.push(`peak ${maxActive} concurrent visitors`);
  if (maxP95 > 0) bits.push(`p95 TTFB up to ${formatMs(maxP95)}`);
  const topEp = (report.errors?.endpoints ?? []).find((e) => e.failures > 0);
  if (topEp) bits.push(`most failures on ${topEp.endpoint}`);
  if (report.run?.aborted) bits.push('run aborted early');
  return `Load curve over time${bits.length ? `: ${bits.join('; ')}` : ''}`;
}
