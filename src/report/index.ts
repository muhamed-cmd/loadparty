import {grade,pageGrade,type Grade} from '../core/policy.js';
import { BRAND } from '../core/brand.js';
import { verdictLabel } from '../core/diagnoses.js';
import {
  escapeAttr,
  escapeHtml,
  formatBytes,
  formatMs,
  formatNumber,
  formatPercent,
} from '../core/format.js';
import type { CheckResult, Finding, IpModeUsed, RegionReport, RunReport, Verdict } from '../core/types.js';
import { renderChart } from './chart.js';

export interface RenderReportOptions {
  shareUrl?: string;
  siteUrl?: string;
  local?: boolean;
}

const esc = escapeHtml;
const attr = escapeAttr;
/** Escape text, then render `inline code` spans as <code>. */
const rich = (v: unknown): string => escapeHtml(v).replace(/`([^`]+)`/g, '<code>$1</code>');
const num = (v: number | null | undefined): string => formatNumber(v);
const ms = (v: number | null | undefined): string => formatMs(v);
const pct = (v: number | null | undefined, d = 1): string => formatPercent(v, d);
const byt = (v: number | null | undefined): string => formatBytes(v);

function plural(n: number, word: string, suffix = 's'): string {
  return `${n} ${word}${n === 1 ? '' : suffix}`;
}

function durationLabel(msValue: number | null | undefined): string {
  if (msValue == null || !Number.isFinite(msValue) || msValue <= 0) return '—';
  const s = Math.round(msValue / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m <= 0) return `${s}s`;
  return r ? `${m}m ${r}s` : `${m}m`;
}

/** Split a formatted millisecond string into a big number + unit for KPI display. */
function msValue(msValue: number | null | undefined): { n: string; u: string } {
  if (msValue == null || !Number.isFinite(msValue)) return { n: '—', u: '' };
  if (msValue >= 1000) {
    const secs = msValue / 1000;
    const n = secs < 10 ? secs.toFixed(2).replace(/0$/, '').replace(/\.$/, '') : secs.toFixed(1).replace(/\.0$/, '');
    return { n: n === '' ? '0' : n, u: 's' };
  }
  return { n: String(Math.round(msValue)), u: 'ms' };
}

const VERDICT_TONE: Record<Verdict, string> = { pass: 'g', caveats: 'a', fail: 'r', inconclusive: 'n' };
const SEV_LABEL: Record<Finding['severity'], string> = { high: 'High', medium: 'Medium', low: 'Low' };
const CAT_LABEL: Record<Finding['category'], string> = {
  availability: 'Availability',
  api: 'API',
  frontend: 'Frontend',
  caching: 'Caching',
  capacity: 'Capacity',
  region: 'Region',
  'third-party': 'Third-party',
  blocked: 'Blocked',
};
const IP_MODE_LABEL: Record<IpModeUsed, string> = { probe: 'Probe IPs', ipv6: 'IPv6', crowd: 'Crowd IPs', byop: 'Owned IPs' };

const MARK_SVG =
  `<svg class="mark-svg" viewBox="0 0 32 32" aria-hidden="true">` +
  `<rect width="32" height="32" rx="9" fill="url(#lpGrad)"/>` +
  `<path d="M6 22 H10 L13.2 12.5 L15.6 17.5 L18.6 7.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<circle cx="24" cy="6.5" r="2" fill="#fff"/><circle cx="21" cy="13" r="1.3" fill="#fff" opacity=".85"/>` +
  `</svg>`;

const HIDDEN_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="lpGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6254f5"/><stop offset="100%" stop-color="#9b90ff"/></linearGradient></defs></svg>`;

const CSS = `
:root{
  --ink:#0d1526;--ink-2:#263248;--muted:#5d6879;--faint:#8b95a6;
  --line:#e5e8ef;--line-2:#eef0f5;--bg:#f4f5f9;--card:#ffffff;
  --brand:#6254f5;--brand-2:#8f83ff;--brand-soft:#efedff;
  --green:#0e9a63;--green-soft:#e6f7ef;--green-line:#bfead5;
  --amber:#b87500;--amber-soft:#fff4dc;--amber-line:#f3ddae;
  --red:#cf3d3d;--red-soft:#fdecec;--red-line:#f3c6c6;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--brand);text-decoration:none}
a:hover{text-decoration:underline}
img{max-width:100%}
code{font-family:var(--mono);font-size:.92em;overflow-wrap:anywhere}
.wrap{max-width:1060px;margin:0 auto;padding:0 20px 64px}
main{min-width:0}
.topbar{position:sticky;top:0;z-index:20;background:rgba(244,245,249,.9);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--line);margin:0 0 22px;padding:11px 20px;width:100%}
.topbar-in{max-width:1020px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:9px;font-weight:750;font-size:16px;letter-spacing:-.01em;min-width:0}
.mark-svg{width:26px;height:26px;flex-shrink:0}
.brand-name{white-space:nowrap}
.top-right{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sample-chip{font-size:11.5px;font-weight:700;letter-spacing:.02em;color:#6b5200;background:var(--amber-soft);border:1px solid var(--amber-line);padding:3px 8px;border-radius:99px;white-space:nowrap}
.btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:#fff;border-radius:9px;padding:7px 11px;font-size:12.5px;font-weight:650;color:var(--ink);cursor:pointer;font-family:inherit;line-height:1.2}
.btn:hover{border-color:#c9c3ff}
.btn svg{width:14px;height:14px;flex-shrink:0}
.btn.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.btn.copied{background:var(--green-soft);color:#0a5f3d;border-color:var(--green-line)}
.hero{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:24px 26px 22px;box-shadow:0 1px 2px rgba(13,21,38,.04);position:relative;overflow:hidden;margin-bottom:16px;min-width:0}
.hero:before{content:"";position:absolute;left:0;top:0;bottom:0;width:5px;background:linear-gradient(180deg,var(--brand),var(--brand-2))}
.hero.t-g:before{background:linear-gradient(180deg,var(--green),#57d2a0)}
.hero.t-a:before{background:linear-gradient(180deg,var(--amber),#f0b23a)}
.hero.t-r:before{background:linear-gradient(180deg,var(--red),#ef8080)}
.hero.t-n:before{background:linear-gradient(180deg,#8b95a6,#b9c0cd)}
.hero-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.verdict{display:inline-flex;align-items:center;gap:7px;background:var(--amber-soft);color:#744d00;border:1px solid var(--amber-line);padding:5px 10px;border-radius:99px;font-size:12px;font-weight:750;letter-spacing:.02em}
.verdict .d{width:7px;height:7px;border-radius:99px;background:#d9930a;flex-shrink:0}
.verdict.g{background:var(--green-soft);color:#0a5f3d;border-color:var(--green-line)}.verdict.g .d{background:#0e9a63}
.verdict.a{background:var(--amber-soft);color:#744d00;border-color:var(--amber-line)}.verdict.a .d{background:#d9930a}
.verdict.r{background:var(--red-soft);color:#8f2323;border-color:var(--red-line)}.verdict.r .d{background:#cf3d3d}
.verdict.n{background:#f1f3f7;color:#4d5a6e;border-color:var(--line)}.verdict.n .d{background:#8b95a6}
.meta{font-size:12px;color:var(--muted);display:flex;gap:6px;flex-wrap:wrap;align-items:center;min-width:0}
.meta .sep{color:#c3c9d4}
h1{font-size:clamp(24px,3.2vw,34px);line-height:1.13;letter-spacing:-.028em;margin:0 0 10px;font-weight:760;max-width:880px}
h1 em{font-style:normal;color:#9a6a00;background:linear-gradient(180deg,transparent 62%,#ffecb8 62%)}
.lede{color:var(--ink-2);max-width:840px;margin:0 0 16px;font-size:14.5px}
.lede b{font-weight:700}
.chips{display:flex;gap:7px;flex-wrap:wrap}
.chip{font-size:11.5px;color:#3d485b;background:#f5f6fa;border:1px solid var(--line);border-radius:99px;padding:4px 9px;font-weight:600;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.chip b{font-weight:750;color:var(--ink)}
.chip.g{background:var(--green-soft);border-color:var(--green-line);color:#0a5f3d}
.chip.a{background:var(--amber-soft);border-color:var(--amber-line);color:#6b4900}
.chip.r{background:var(--red-soft);border-color:var(--red-line);color:#8f2323}
.kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:10px;margin-bottom:16px}
@media(max-width:900px){.kpis{grid-template-columns:repeat(3,1fr)}}
@media(max-width:560px){.kpis{grid-template-columns:repeat(2,1fr)}}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 13px 11px;min-width:0;border-top:3px solid #b9c0cd}
.kpi .k{font-size:10.5px;text-transform:uppercase;letter-spacing:.065em;color:var(--muted);font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kpi .v{font-size:23px;font-weight:770;letter-spacing:-.02em;margin-top:3px;font-variant-numeric:tabular-nums;line-height:1.1;overflow-wrap:anywhere}
.kpi .v small{font-size:12.5px;font-weight:650;color:var(--muted);letter-spacing:0}
.kpi .s{font-size:11px;color:var(--muted);margin-top:3px;line-height:1.3;overflow-wrap:anywhere}
.kpi .s b{font-weight:700;color:var(--ink-2)}
.kpi.ok{border-top:3px solid #34b37f}
.kpi.warn{border-top:3px solid #e3a122}
.kpi.bad{border-top:3px solid #cf3d3d}
.kpi.neutral{border-top:3px solid #b9c0cd}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:20px 22px;margin-bottom:16px;box-shadow:0 1px 2px rgba(13,21,38,.035);min-width:0}
.card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
h2{font-size:17px;letter-spacing:-.015em;margin:0 0 2px;font-weight:740}
.card-sub{font-size:12.5px;color:var(--muted);margin:0}
.section-kicker{font-size:10.5px;text-transform:uppercase;letter-spacing:.08em;font-weight:750;color:var(--brand);margin:0 0 4px}
.grid-2{display:grid;grid-template-columns:1.1fr .9fr;gap:16px;align-items:start}
@media(max-width:820px){.grid-2{grid-template-columns:1fr}}
.chart-wrap{position:relative;margin:2px 0 4px}
.chart-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--muted);margin-top:8px;align-items:center}
.chart-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px}
.chart-legend .ln{display:inline-block;width:14px;height:2.5px;border-radius:2px;margin-right:5px;vertical-align:middle}
svg.chart{width:100%;height:auto;display:block;overflow:visible}
.chart-note{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.note-pill{font-size:11.5px;border-radius:8px;padding:4px 8px;background:#f7f8fb;border:1px solid var(--line-2);color:#3f4a5d}
.note-pill b{font-weight:750;color:var(--ink)}
.empty{border:1px dashed var(--line);border-radius:12px;padding:26px 18px;text-align:center;color:var(--muted);background:#fbfbfd}
.empty-mark{display:block;font-size:22px;color:#c3c9d4;margin-bottom:4px}
.empty p{margin:0;font-size:13.5px}
.finding{border:1px solid var(--line);border-radius:13px;padding:14px 15px;margin-top:10px;background:#fff;min-width:0}
.finding:first-of-type{margin-top:0}
.finding.high{border-left:4px solid #e0a01d}
.finding.medium{border-left:4px solid #8d9ab0}
.finding.low{border-left:4px solid #c9d0db}
.f-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}
.f-title{font-weight:730;font-size:14.5px;letter-spacing:-.01em;overflow-wrap:anywhere}
.finding code, .lede code, .hero code{font-family:var(--mono);font-size:.9em;background:#f1f3f8;border:1px solid #e5e8ef;border-radius:4px;padding:1px 4px;color:#263248}
.sev{font-size:10px;text-transform:uppercase;letter-spacing:.07em;font-weight:800;padding:2px 7px;border-radius:99px;flex-shrink:0}
.sev.high{background:#fff0cf;color:#775000}
.sev.medium{background:#edf0f5;color:#4d5a6e}
.sev.low{background:#f2f4f7;color:#647085}
.cat{font-size:10px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;padding:2px 7px;border-radius:99px;background:var(--brand-soft);color:#4b3bd4;flex-shrink:0}
.f-body{font-size:13.2px;color:var(--ink-2);line-height:1.5}
.f-body p{margin:0 0 7px}
.f-evidence{font-family:var(--mono);font-size:11.5px;color:#4a5568;background:#f7f8fb;border:1px solid var(--line-2);border-radius:7px;padding:6px 8px;margin:7px 0;overflow-wrap:anywhere}
.f-fix{display:block;font-size:12.8px;color:#243047;background:#f6fbf8;border:1px solid #d9f0e5;border-radius:8px;padding:7px 9px;margin-top:7px;line-height:1.5;overflow-wrap:anywhere}
.f-fix b{color:#0b6a45;font-weight:750;margin-right:3px}
.f-meta{font-size:11.5px;color:var(--muted);margin-top:7px;display:flex;gap:12px;flex-wrap:wrap}
.f-prompt{margin-top:8px;background:#101827;color:#e7ebf3;border-radius:9px;padding:8px 10px;font-family:var(--mono);font-size:11px;line-height:1.45}
.f-prompt-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.f-prompt-head b{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#9eabc2;font-size:9px;text-transform:uppercase;letter-spacing:.07em;font-weight:750}
.copy{background:rgba(255,255,255,.08);color:#dfe5f0;border:1px solid rgba(255,255,255,.16);border-radius:6px;font-size:10px;font-weight:700;padding:3px 8px;cursor:pointer;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
.copy:hover{background:rgba(255,255,255,.16)}
.copy.copied{background:var(--green);color:#fff;border-color:var(--green)}
.f-prompt-body{white-space:pre-wrap;overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:700;padding:7px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:8px 8px;border-bottom:1px solid var(--line-2);vertical-align:middle;overflow-wrap:anywhere}
tr:last-child td{border-bottom:0}
td.r,th.r{text-align:right;font-variant-numeric:tabular-nums;font-family:var(--mono);font-size:12px;white-space:nowrap}
td.name{font-weight:650}
.pill{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:750;border-radius:99px;padding:2px 7px;white-space:nowrap}
.pill.g{background:var(--green-soft);color:#0a5f3d}
.pill.a{background:var(--amber-soft);color:#6b4900}
.pill.r{background:var(--red-soft);color:#8f2323}
.pill.n{background:#f1f3f7;color:#4d5a6e}
.bar-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px dashed var(--line-2)}
.bar-row:last-child{border-bottom:0}
.bar-label{width:112px;font-size:12.5px;color:var(--ink-2);font-weight:600;flex-shrink:0;overflow-wrap:anywhere}
.bar-track{flex:1;height:9px;background:#eef0f5;border-radius:99px;overflow:hidden;display:flex;min-width:0}
.bar-fill{height:100%;display:block}
.bar-val{width:76px;text-align:right;font-family:var(--mono);font-size:11.5px;color:var(--muted);flex-shrink:0}
.legend{display:flex;gap:12px;font-size:11px;color:var(--muted);margin-top:6px;flex-wrap:wrap}
.legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px}
.preview{border:1px solid var(--line);border-radius:12px;overflow:hidden;background:#fff;min-width:0}
.preview-bar{display:flex;align-items:center;gap:6px;padding:7px 9px;background:#f7f8fb;border-bottom:1px solid var(--line-2)}
.dot{width:8px;height:8px;border-radius:99px;background:#d5dae3;flex-shrink:0}
.url{flex:1;font-family:var(--mono);font-size:10.5px;color:#5d6879;background:#fff;border:1px solid var(--line-2);border-radius:6px;padding:3px 7px;margin-left:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.shot{display:block;width:100%;height:auto;background:#eef0f5}
.prov{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:680px){.prov{grid-template-columns:1fr}}
.prov-box{border:1px solid var(--line);border-radius:12px;padding:12px 13px;background:#fbfbfd;min-width:0}
.prov-box h3{font-size:12.5px;margin:0 0 6px;font-weight:740}
.prov-box ul{margin:0;padding-left:16px;font-size:12.4px;color:var(--ink-2);line-height:1.55}
.prov-box li{margin-bottom:3px;overflow-wrap:anywhere}
.prov-box.bad{background:#fffaf0;border-color:var(--amber-line)}
.prov-box.good{background:#f7fbf9;border-color:var(--green-line)}
.cta{background:linear-gradient(135deg,#0e1726,#1b2440);color:#fff;border-radius:18px;padding:22px 24px;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;margin-bottom:16px}
.cta h2{color:#fff;margin-bottom:3px}
.cta p{color:#b9c2d6;font-size:12.5px;margin:0;max-width:560px}
.cta .btn{background:#fff;color:#0e1726;border-color:#fff}
.cta .btn.ghost{background:transparent;color:#fff;border-color:rgba(255,255,255,.28)}
.foot{font-size:11.5px;color:var(--muted);line-height:1.55;padding:0 20px 40px;max-width:1020px;margin:0 auto}
.foot a{color:#4b5b76}
.small{font-size:11.5px;color:var(--muted)}
.mt{margin-top:12px}
.ev-marker{font-family:var(--mono);font-size:10.5px;color:#8f2323;background:var(--red-soft);border-radius:4px;padding:1px 4px}
.table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;min-width:0}
.warn-list{margin:0;padding-left:16px;font-size:12.4px;color:var(--ink-2);line-height:1.55}
.warn-list li{margin-bottom:3px;overflow-wrap:anywhere}
ul.clean{margin:0;padding-left:16px;font-size:12.6px;color:var(--ink-2);line-height:1.55}
ul.clean li{margin-bottom:4px;overflow-wrap:anywhere}
@media(max-width:560px){
  .wrap{padding:0 12px 48px}
  .topbar{margin:0 0 18px;width:100%;padding:10px 12px}
  .brand{font-size:14px}
  .mark-svg{width:22px;height:22px}
  .sample-chip{font-size:10px}
  .btn{padding:6px 8px;font-size:11.5px}
  .hero{padding:18px 16px 16px}
  h1{font-size:25px}
  .lede{font-size:13.5px}
  .card{padding:16px 14px}
  .kpis{gap:8px}
  .kpi{padding:10px}
  .kpi .v{font-size:20px}
  .chart-legend{gap:8px;font-size:10.5px}
  table{font-size:11px}
  th{font-size:9px;letter-spacing:.03em}
  td,th{padding:6px 4px}
  td.r,th.r{font-size:10.5px}
  .bar-label{width:88px;font-size:11.5px}
  .bar-val{width:64px;font-size:10.5px}
  .f-evidence{overflow-wrap:anywhere}
  .cta{padding:18px 16px}
}
@media print{
  body{background:#fff}
  .topbar{position:static;background:#fff}
  .btn,.copy{display:none}
  .card,.hero,.kpi{box-shadow:none;break-inside:avoid}
  .cta{background:#fff;color:#0e1726;border:1px solid var(--line)}
  .cta h2,.cta p{color:#0e1726}
  .wrap{padding:0}
}
`;

const PRINT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z"/></svg>`;
const SHARE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>`;

interface Ctx {
  report: RunReport;
  opts: Required<RenderReportOptions>;
  s: RunReport['summary'];
  r: RunReport['run'];
  prov: RunReport['provenance'];
  method: RunReport['method'];
  verdict: Verdict;
  held: number;
  peak: number;
  isSample: boolean;
  isDemo: boolean;
  sandbox: boolean;
}

function buildCtx(report: RunReport, options: RenderReportOptions): Ctx {
  const s = report.summary;
  const r = report.run;
  const prov = report.provenance;
  const method = report.method;
  const verdict: Verdict = r.verdict ?? 'inconclusive';
  const peak = s.peakActive || 0;
  return {
    report,
    opts: { shareUrl: r.visibility === 'public' ? (options.shareUrl ?? '') : '', siteUrl: options.siteUrl ?? '', local: !!options.local },
    s,
    r,
    prov,
    method,
    verdict,
    held: peak,
    peak,
    isSample: r.id === 'sample' || r.label === 'Sample report',
    isDemo: !!r.isDemo,
    sandbox: !!r.sandbox,
  };
}

function topBarChip(c: Ctx): string {
  if (c.isSample) return `<span class="sample-chip">Sample report · illustrative data</span>`;
  const chips: string[] = [];
  if (c.isDemo) chips.push(`<span class="sample-chip">Demo run · our demo site</span>`);
  if (c.sandbox) chips.push(`<span class="sample-chip">Sandbox run</span>`);
  return chips.join('');
}

function renderTopbar(c: Ctx): string {
  const shareBtn =
    !c.opts.local && c.opts.shareUrl
      ? `<button class="btn primary" type="button" data-copy="${attr(c.opts.shareUrl)}" title="Copy share link">${SHARE_SVG} Share</button>`
      : '';
  return (
    `<header class="topbar"><div class="topbar-in">` +
    `<div class="brand">${MARK_SVG}<span class="brand-name">LoadParty</span>${topBarChip(c)}</div>` +
    `<div class="top-right">` +
    `<button class="btn" type="button" onclick="window.print()">${PRINT_SVG} Print / PDF</button>` +
    shareBtn +
    `</div></div></header>`
  );
}

function headline(c: Ctx): string {
  const n = num(c.held);
  switch (c.verdict) {
    case 'pass':
      return `Your site held at ${n} visitors.`;
    case 'caveats':
      return `Your site held at ${n} visitors — <em>a few things need attention.</em>`;
    case 'fail':
      return `Your site wobbled at ${n} visitors — <em>fix this before launch.</em>`;
    default:
      return `We couldn't get a clean reading.`;
  }
}

function lede(c: Ctx): string {
  const { s } = c;
  if (c.verdict === 'inconclusive') {
    const why: string[] = [];
    if (c.r.aborted) why.push(`The run ended early${c.r.abortReason ? ` (${esc(c.r.abortReason)})` : ''}.`);
    if (s.sessions === 0 && s.protocolIterations === 0) why.push('No usable sessions completed.');
    if (s.requests === 0) why.push('No requests were recorded.');
    const base = why.length ? why.join(' ') : 'The data is not clean enough to call.';
    return `<p class="lede">${base} Re-run the test once the target is reachable and the traffic is allowed through.</p>`;
  }
  const parts: string[] = [];
  if (s.sessions > 0) {
    const ok = Math.round(s.pageSuccessRate * s.sessions);
    parts.push(`<b>${num(ok)} of ${num(s.sessions)}</b> page loads succeeded across <b>${num(s.uniqueIps)}</b> unique IPs and <b>${num(c.prov.regions.length)}</b> region${c.prov.regions.length === 1 ? '' : 's'}.`);
  }
  const top = c.report.findings[0];
  if (top) {
    parts.push(`The top issue: <b>${rich(top.title)}</b>.`);
  } else if (c.verdict === 'pass') {
    parts.push('Every measured signal stayed inside its target.');
  } else {
    parts.push('A few signals drifted outside their targets — see “What to fix first” below.');
  }
  parts.push(
    `p95 TTFB <b>${ms(s.ttfb?.p95)}</b>, mobile LCP <b>${mobileLcp(c) ? ms(mobileLcp(c)?.p75) : 'unavailable'}</b>, <b>${pct(s.requestFailureRate)}</b> of ${num(s.requests)} requests failed.`,
  );
  return `<p class="lede">${parts.join(' ')}</p>`;
}

function mobileLcp(c: Ctx): RunReport['summary']['lcpMobile'] {
  const m = c.s.lcpMobile;
  if (m && m.count >= 2) return m;
  return null;
}

function renderHero(c: Ctx): string {
  const { s, r, prov } = c;
  const host = r.host || r.url || '';
  const profileLabel = `${profileName(r.profile)} · ${modeLabel(r.mode)}`;
  const chips: string[] = [];
  chips.push(`<span class="chip"><b>${num(c.held)}</b> concurrent visitors</span>`);
  chips.push(`<span class="chip"><b>${num(s.sessions)}</b> sessions</span>`);
  const fam = prov.ipFamilies;
  const famLabel = fam.v4 > 0 && fam.v6 > 0 ? 'IPs' : fam.v6 > 0 && fam.v4 === 0 ? 'IPv6s' : 'IPv4s';
  chips.push(`<span class="chip g"><b>${num(s.verifiedIps)}/${num(s.uniqueIps)}</b> unique ${famLabel}</span>`);
  chips.push(`<span class="chip"><b>${num(prov.regions.length)}</b> region${prov.regions.length === 1 ? '' : 's'}</span>`);
  const mob = Math.round((prov.mobileShare ?? 0) * 100);
  const desk = 100 - mob;
  chips.push(`<span class="chip"><b>${desk}/${mob}</b> desktop / mobile attempts</span>`);
  chips.push(`<span class="chip a">Indicative · 1 run</span>`);
  if (prov.ipModeUsed) chips.push(`<span class="chip">IP mode · <b>${esc(IP_MODE_LABEL[prov.ipModeUsed] ?? prov.ipModeUsed)}</b></span>`);
  if (r.aborted) chips.push(`<span class="chip r">Aborted early</span>`);
  if (c.isDemo) chips.push(`<span class="chip a">Demo run</span>`);
  if (c.sandbox) chips.push(`<span class="chip a">Sandbox run</span>`);

  const tone = VERDICT_TONE[c.verdict];
  return (
    `<section class="hero t-${tone}">` +
    `<div class="hero-top">` +
    `<span class="verdict ${tone}"><span class="d"></span>${esc(verdictLabel(c.verdict))}</span>` +
    `<span class="meta"><span>${esc(host)}</span><span class="sep">·</span><span>${esc(formatWhen(r.startedAt))}</span><span class="sep">·</span><span>${esc(profileLabel)}</span></span>` +
    `</div>` +
    `<h1>${headline(c)}</h1>` +
    `${lede(c)}` +
    `<div class="chips">${chips.join('')}</div>` +
    `</section>`
  );
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(d) + ' UTC';
}

function profileName(p: string): string {
  return p.charAt(0).toUpperCase() + p.slice(1);
}

function modeLabel(m: string): string {
  switch (m) {
    case 'browser':
      return 'Browser mode';
    case 'hybrid':
      return 'Hybrid mode';
    case 'http':
      return 'HTTP mode';
    case 'crowd':
      return 'Crowd mode';
    default:
      return m ? `${m} mode` : 'Test';
  }
}

function kpiCls(level: 'ok' | 'warn' | 'bad' | 'neutral'): string {
  return level;
}

function kpiGrade(status: Grade): 'ok'|'warn'|'bad'|'neutral' {
  return status==='pass'?'ok':status==='fail'?'bad':status==='warn'?'warn':'neutral';
}

function renderKpis(c: Ctx): string {
  const { s } = c;
  const items: string[] = [];

  // 1. Page availability
  const okSessions = Math.round(s.pageSuccessRate * s.sessions);
  const pageLevel = kpiGrade(pageGrade(s.pageSuccessRate));
  items.push(
    `<div class="kpi ${kpiCls(pageLevel)}"><div class="k">Page availability</div><div class="v">${num(okSessions)}<small>/${num(s.sessions)}</small></div><div class="s">HTML loaded · <b>${num(Math.max(0, s.sessions - okSessions))}</b> failed</div></div>`,
  );

  // 2. p95 TTFB
  const ttfb = msValue(s.ttfb?.p95);
  const ttfbLevel = kpiGrade(grade('ttfb',s.ttfb?.p95));
  items.push(
    `<div class="kpi ${kpiCls(ttfbLevel)}"><div class="k">p95 TTFB</div><div class="v">${ttfb.n}<small>${ttfb.u}</small></div><div class="s">p50 ${ms(s.ttfb?.p50)} · p99 ${ms(s.ttfb?.p99)}</div></div>`,
  );

  // 3. Mobile LCP p75 (fallback desktop)
  const useMobile = !!mobileLcp(c);
  const lcp = useMobile ? c.s.lcpMobile : c.s.lcpDesktop;
  const lcpV = msValue(lcp?.p75);
  const lcpTarget = useMobile ? 2500 : 2000;
  const lcpLevel = kpiGrade(grade(useMobile?'mobile':'desktop',lcp?.p75,lcp?.count));
  const lcpOther = useMobile ? ms(c.s.lcpDesktop?.p75) : null;
  items.push(
    `<div class="kpi ${kpiCls(lcpLevel)}"><div class="k">${useMobile ? 'Mobile' : 'Desktop'} LCP <small>p75</small></div><div class="v">${lcpV.n}<small>${lcpV.u}</small></div><div class="s">${lcpOther ? `desktop ${lcpOther} · ` : ''}limit ≤${lcpTarget >= 1000 ? `${(lcpTarget / 1000).toFixed(1).replace(/\.0$/, '')}s` : `${lcpTarget}ms`}</div></div>`,
  );

  // 4. CLS p75
  const cls = c.s.clsAll?.p75;
  const clsLevel = kpiGrade(grade('cls',cls));
  items.push(
    `<div class="kpi ${kpiCls(clsLevel)}"><div class="k">CLS <small>p75</small></div><div class="v">${cls == null ? '—' : cls.toFixed(2)}</div><div class="s">${cls == null ? 'no data' : cls <= 0.1 ? 'good' : 'review'} · limit ≤0.10</div></div>`,
  );

  // 5. Failed requests
  const failLevel = kpiGrade(grade('error',s.requestFailureRate));
  const topEp = c.report.errors?.endpoints?.find((e) => e.failures > 0);
  items.push(
    `<div class="kpi ${kpiCls(failLevel)}"><div class="k">Failed requests</div><div class="v">${pct(s.requestFailureRate)}</div><div class="s">${num(s.failedRequests)} of ${num(s.requests)}${topEp ? ` · <b>${num(topEp.failures)}</b> on one endpoint` : ''}</div></div>`,
  );

  // 6. Unique source IPs
  const shared = s.uniqueIps < s.browserVisitors && s.browserVisitors > 0;
  const fam2 = c.prov.ipFamilies;
  const famLabel2 = fam2.v4 > 0 && fam2.v6 > 0 ? 'IPv4 + IPv6' : fam2.v6 > 0 && fam2.v4 === 0 ? 'IPv6' : 'IPv4';
  items.push(
    `<div class="kpi neutral"><div class="k">Unique source IPs</div><div class="v">${num(s.verifiedIps)}<small>/${num(s.uniqueIps)}</small></div><div class="s">${famLabel2} · ${num(c.prov.regions.length)} region${c.prov.regions.length === 1 ? '' : 's'}${shared ? ` · <b>shared across ${num(s.browserVisitors)} visitors</b>` : ''}</div></div>`,
  );

  return `<section class="kpis" aria-label="Headline metrics">${items.join('')}</section>`;
}

function renderChartSection(c: Ctx): string {
  return (
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">Load curve</p><h2>Where it bent</h2>` +
    `<p class="card-sub">Active visitors over time with p95 TTFB on the right axis; errors are shaded from first onset.</p>` +
    `</div></div>` +
    renderChart(c.report) +
    `</section>`
  );
}

function renderBroke(c: Ctx): string {
  const errs = c.report.errors;
  const breakdown = errs?.breakdown ?? [];
  const endpoints = errs?.endpoints ?? [];
  const jsSamples = errs?.jsSamples ?? [];
  const jsErrors = errs?.jsErrors ?? 0;
  const any = breakdown.length || endpoints.length || jsErrors > 0;

  if (!any) {
    return (
      `<section class="card"><div class="card-head"><div>` +
      `<p class="section-kicker">What broke</p><h2>Failed requests</h2><p class="card-sub">Nothing failed.</p></div></div>` +
      `<div class="empty"><span class="empty-mark">✓</span><p>No failed requests, no JS errors, no failing endpoints.</p><p class="small">Every recorded request succeeded under load.</p></div>` +
      `</section>`
    );
  }

  let html =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">What broke</p><h2>Failed requests</h2>` +
    `<p class="card-sub">${num(errs?.failedRequests ?? 0)} failures out of ${num(c.s.requests)} requests across ${num(c.s.sessions)} sessions.</p></div></div>`;

  if (breakdown.length) {
    html += `<div class="table-wrap"><table aria-label="Failed request breakdown"><thead><tr><th>Failure</th><th class="r">Count</th></tr></thead><tbody>`;
    for (const b of breakdown) {
      html += `<tr><td>${breakdownPill(b)} ${esc(b.label)}${b.detail ? ` <span class="small">${esc(b.detail)}</span>` : ''}</td><td class="r">${num(b.count)}</td></tr>`;
    }
    html += `</tbody></table></div>`;
  }

  if (endpoints.length) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">Endpoints with failures</h3>`;
    html += `<div class="table-wrap"><table aria-label="Endpoint failures"><thead><tr><th>Endpoint</th><th class="r">Requests</th><th class="r">Failed</th><th class="r">Rate</th></tr></thead><tbody>`;
    for (const ep of endpoints) {
      if (ep.failures <= 0) continue;
      html += `<tr><td><code>${esc(ep.endpoint)}</code></td><td class="r">${num(ep.requests)}</td><td class="r">${num(ep.failures)}</td><td class="r">${pct(ep.failureRate)}</td></tr>`;
    }
    html += `</tbody></table></div>`;
  }

  if (jsErrors > 0) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">JavaScript errors (${num(jsErrors)})</h3><ul class="clean">`;
    for (const j of jsSamples) {
      html += `<li><code>${esc(j.message)}</code>${j.url ? ` <span class="small">· ${esc(j.url)}</span>` : ''}${j.count > 1 ? ` <span class="small">×${num(j.count)}</span>` : ''}</li>`;
    }
    html += `</ul>`;
  }

  html += `</section>`;
  return html;
}

function breakdownPill(b: { label: string; status?: number; count: number }): string {
  if (b.status != null) {
    const cls = b.status >= 500 ? 'r' : b.status >= 400 ? 'a' : 'n';
    return `<span class="pill ${cls}">${b.status}</span>`;
  }
  if (/timeout|network/i.test(b.label)) return `<span class="pill n">net</span>`;
  if (/other/i.test(b.label)) return `<span class="pill n">other</span>`;
  return `<span class="pill n">err</span>`;
}

function barRow(label: string, valueMs: number | null | undefined, refMs: number, goodMs: number, suffix = 's'): string {
  if (valueMs == null || !Number.isFinite(valueMs)) {
    return `<div class="bar-row"><span class="bar-label">${esc(label)}</span><span class="bar-track"></span><span class="bar-val">—</span></div>`;
  }
  const width = Math.min(100, (valueMs / refMs) * 100);
  const good = valueMs <= goodMs;
  const color = good ? '#34b37f' : '#e3a122';
  const val = valueMs >= 1000 ? `${(valueMs / 1000).toFixed(1).replace(/\.0$/, '')}s` : `${Math.round(valueMs)}ms`;
  return `<div class="bar-row"><span class="bar-label">${esc(label)}</span><span class="bar-track"><span class="bar-fill" style="width:${width.toFixed(1)}%;background:${color}"></span></span><span class="bar-val">${val}</span></div>`;
}

function renderRegion(c: Ctx): string {
  const regions: RegionReport[] = c.report.regions ?? [];
  if (!regions.length) {
    return (
      `<section class="card"><div class="card-head"><div>` +
      `<p class="section-kicker">By region</p><h2>Latency &amp; experience</h2><p class="card-sub">No regional breakdown available.</p></div></div>` +
      `<div class="empty"><p>No region data was recorded for this run.</p></div></section>`
    );
  }

  const hasMobile = !!mobileLcp(c) && regions.some((r) => r.p75LcpMobileMs != null);
  const lcpHeader = hasMobile ? 'Mobile LCP' : 'LCP p75';

  let html =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">By region</p><h2>Latency &amp; experience</h2>` +
    `<p class="card-sub">${regions.map((r) => `${num(r.visitors)} ${esc(r.region)}`).join(' / ')} assigned visitors.</p></div></div>`;

  html += `<div class="table-wrap"><table aria-label="Regional results"><thead><tr><th>Region</th><th class="r">Visitors</th><th class="r">p95 TTFB</th><th class="r">${esc(lcpHeader)}</th><th class="r">Failed</th></tr></thead><tbody>`;
  for (const r of regions) {
    const lcp = hasMobile ? r.p75LcpMobileMs : r.p75LcpDesktopMs;
    html += `<tr><td class="name">${esc(r.region)}</td><td class="r">${num(r.visitors)}</td><td class="r">${ms(r.p95TtfbMs)}</td><td class="r">${ms(lcp)}</td><td class="r">${pct(r.requestFailureRate)}</td></tr>`;
  }
  if (regions.length > 1) {
    const allLcp = hasMobile ? c.s.lcpMobile?.p75 : c.s.lcpDesktop?.p75;
    html += `<tr><td class="name"><b>All</b></td><td class="r"><b>${num(c.s.browserVisitors + c.s.protocolVisitors)}</b></td><td class="r"><b>${ms(c.s.ttfb?.p95)}</b></td><td class="r"><b>${ms(allLcp)}</b></td><td class="r"><b>${pct(c.s.requestFailureRate)}</b></td></tr>`;
  }
  html += `</tbody></table></div>`;

  // Device bars
  html += `<div style="margin-top:12px">`;
  html += barRow('Desktop LCP p75', c.s.lcpDesktop?.p75, 5000, 2000);
  html += barRow('Mobile LCP p75', mobileLcp(c)?.p75, 5000, 2500);
  html += barRow('Desktop TBT', c.s.tbtDesktop?.p75, 700, 200);
  html += barRow('Mobile TBT', c.s.tbtMobile?.p75, 700, 200);
  html += `</div>`;
  html += `<div class="legend"><span><i style="background:#34b37f"></i>Good</span><span><i style="background:#e3a122"></i>Needs work</span><span class="small">Bars show % of 5s (LCP) / 700ms (TBT) reference.</span></div>`;

  html += `</section>`;
  return html;
}

function renderFindings(c: Ctx): string {
  const findings: Finding[] = c.report.findings ?? [];
  const header =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">What to fix first</p>` +
    `<h2>${findings.length ? `${plural(findings.length, 'fix', 'es')}, in order` : c.verdict === 'pass' && !c.r.aborted ? 'Nothing blocking' : 'Check the evidence'}</h2>` +
    `<p class="card-sub">Ordered by severity. Confirm proposed causes against your own logs.</p></div></div>`;

  if (!findings.length && (c.verdict !== 'pass' || c.r.aborted || c.s.coverage?.complete === false)) {
    return header + '<p>Review the checks and workload coverage before making a launch decision.</p></section>';
  }
  if (!findings.length) {
    const passed = (c.report.checks ?? []).filter((ch) => ch.status === 'pass');
    let body = `<div class="empty"><span class="empty-mark">✓</span><p><b>No launch-blocking issues found.</b></p><p class="small">Every measured signal stayed inside its target for this run.</p></div>`;
    if (passed.length) {
      body += `<ul class="clean mt" style="list-style:none;padding-left:0">`;
      for (const ch of passed) body += `<li><span class="pill g">pass</span> <b>${esc(ch.name)}</b> — ${esc(ch.value)}</li>`;
      body += `</ul>`;
    }
    if (c.r.aborted) body += `<p class="small mt">Note: this run was aborted early, so treat any green signals as preliminary.</p>`;
    return header + body + `</section>`;
  }

  let html = header;
  for (const f of findings) html += renderFinding(f);
  if (c.r.aborted) html += `<p class="small mt">This run was aborted early${c.r.abortReason ? ` (${esc(c.r.abortReason)})` : ''}; findings reflect only what happened before the stop.</p>`;
  html += `</section>`;
  return html;
}

function renderFinding(f: Finding): string {
  const sev: Finding['severity'] = f.severity === 'high' || f.severity === 'medium' || f.severity === 'low' ? f.severity : 'medium';
  let html =
    `<div class="finding ${sev}">` +
    `<div class="f-top"><span class="sev ${sev}">${esc(SEV_LABEL[sev] ?? sev)}</span>` +
    (f.category ? `<span class="cat">${esc(CAT_LABEL[f.category] ?? f.category)}</span>` : '') +
    `<span class="f-title">${rich(f.title)}</span></div>` +
    `<div class="f-body"><p>${rich(f.body)}</p>`;

  if (f.evidence?.length) {
    html += `<div class="f-evidence">${f.evidence.map((e) => rich(e)).join('<br>')}</div>`;
  }
  if (f.fix) {
    html += `<div class="f-fix"><b>Fix:</b> ${rich(f.fix)}</div>`;
  }
  if (f.prompt) {
    html +=
      `<div class="f-prompt"><div class="f-prompt-head"><b>Paste into Cursor / Claude Code</b><button class="copy" type="button" data-copy-src title="Copy prompt">Copy</button></div>` +
      `<div class="f-prompt-body">${esc(f.prompt)}</div></div>`;
  }
  const meta: string[] = [];
  if (f.expected) meta.push(`<span>Expected: ${esc(f.expected)}</span>`);
  if (f.effort) meta.push(`<span>Effort: ${esc(f.effort)}</span>`);
  if (f.owner) meta.push(`<span>Owner: ${esc(f.owner)}</span>`);
  if (meta.length) html += `<div class="f-meta">${meta.join('')}</div>`;

  html += `</div></div>`;
  return html;
}

function renderScreenshots(c: Ctx): string {
  const shots = c.report.screenshots ?? {};
  const desktop = shots.desktop;
  const mobile = shots.mobile;
  const host = c.r.host || c.r.url || '';
  if (!desktop && !mobile) {
    return (
      `<section class="card"><div class="card-head"><div>` +
      `<p class="section-kicker">What visitors saw</p><h2>Screenshots</h2><p class="card-sub">No screenshots captured.</p></div></div>` +
      `<div class="empty"><p>This run did not capture viewport screenshots.</p></div></section>`
    );
  }

  let html =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">What visitors saw</p><h2>Viewport screenshots</h2>` +
    `<p class="card-sub">Real captures from a ${mobile ? 'mobile and a desktop' : 'desktop'} session.</p></div></div>`;

  html += `<div class="grid-2">`;
  if (desktop) {
    html += `<div class="preview"><div class="preview-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="url">${esc(host)} · desktop</span></div><img class="shot" src="${attr(desktop)}" alt="Desktop screenshot of ${attr(host)}" loading="lazy"></div>`;
  }
  if (mobile) {
    html += `<div class="preview"><div class="preview-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="url">${esc(host)} · mobile</span></div><img class="shot" src="${attr(mobile)}" alt="Mobile screenshot of ${attr(host)}" loading="lazy"></div>`;
  }
  html += `</div></section>`;
  return html;
}

function renderBytes(c: Ctx): string {
  const res = c.report.resources ?? { byType: [], thirdParties: [], slowest: [], lcpElements: [], cacheStatuses: [], pageWeightLabel: '—' };
  const byType = res.byType ?? [];
  const third = res.thirdParties ?? [];
  const slowest = res.slowest ?? [];
  const lcpEls = res.lcpElements ?? [];
  const cache = res.cacheStatuses ?? [];

  let html =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">Where the bytes went</p><h2>Page weight &amp; LCP</h2>` +
    `<p class="card-sub">Median desktop weight with known sizes: ${esc(res.pageWeightLabel || '—')}${c.s.requestsPerSession ? ` · ${num(c.s.requestsPerSession)} requests/attempt across devices` : ''}.</p></div></div>`;

  if (res.unknownSizes) html += '<p class="small">'+num(res.unknownSizes)+' sizes unavailable. Totals are lower bounds.</p>';
  if (byType.length) {
    html += '<h3>Recorded bytes across all attempts</h3>';
    const maxBytes = Math.max(...byType.map((b) => b.bytes ?? 0), 1);
    for (const b of byType) {
      const width = Math.max(2, ((b.bytes ?? 0) / maxBytes) * 100);
      html += `<div class="bar-row"><span class="bar-label">${esc(typeLabel(b.type))}</span><span class="bar-track"><span class="bar-fill" style="width:${width.toFixed(1)}%;background:#6254f5"></span></span><span class="bar-val">${byt(b.bytes)}</span></div>`;
    }
  } else {
    html += `<p class="small">No resource byte data recorded.</p>`;
  }

  if (lcpEls.length) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">LCP elements</h3><ul class="clean">`;
    for (const e of lcpEls) {
      html += `<li><code>${esc(e.label)}</code>${e.count ? ` <span class="small">×${num(e.count)}</span>` : ''}${e.bytes != null ? ` · ${byt(e.bytes)}` : ''}</li>`;
    }
    html += `</ul>`;
  }

  if (third.length) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">Third parties</h3>`;
    html += `<div class="table-wrap"><table aria-label="Third parties"><thead><tr><th>Domain</th><th class="r">Requests</th><th class="r">Bytes</th><th class="r">Time</th></tr></thead><tbody>`;
    for (const t of third) {
      html += `<tr><td>${esc(t.domain)}</td><td class="r">${num(t.count)}</td><td class="r">${byt(t.bytes)}</td><td class="r">${ms(t.timeMs)}</td></tr>`;
    }
    html += `</tbody></table></div>`;
  }

  if (slowest.length) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">Slowest resources</h3>`;
    html += `<div class="table-wrap"><table aria-label="Slowest resources"><thead><tr><th>Resource</th><th class="r">Time</th><th class="r">Size</th></tr></thead><tbody>`;
    for (const r of slowest) {
      html += `<tr><td><code>${esc(shortUrl(r.url))}</code> <span class="small">${esc(r.type ?? '')}</span></td><td class="r">${ms(r.ms)}</td><td class="r">${byt(r.bytes)}</td></tr>`;
    }
    html += `</tbody></table></div>`;
  }

  if (cache.length) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;font-weight:740">HTML cache status</h3><div class="chips">`;
    for (const cch of cache) html += `<span class="chip">${esc(cch.label)} <b>×${num(cch.count)}</b></span>`;
    html += `</div>`;
  }

  html += `</section>`;
  return html;
}

function typeLabel(t: string): string {
  if (!t) return 'Other';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function shortUrl(u: string): string {
  try {
    const url = new URL(u);
    return `${url.pathname || '/'}${url.pathname ? '' : ''}`;
  } catch {
    return u.length > 90 ? `${u.slice(0, 89)}…` : u;
  }
}

function renderChecks(c: Ctx): string {
  const checks: CheckResult[] = c.report.checks ?? [];
  if (!checks.length) {
    return `<section class="card"><div class="card-head"><div><p class="section-kicker">Checks</p><h2>Signal checks</h2><p class="card-sub">No checks were recorded.</p></div></div><div class="empty"><p>No checks recorded for this run.</p></div></section>`;
  }
  let html =
    `<section class="card"><div class="card-head"><div><p class="section-kicker">Checks</p><h2>Signal checks</h2><p class="card-sub">Threshold checks computed from the run's measurements.</p></div></div>`;
  html += `<div class="table-wrap"><table aria-label="Checks"><thead><tr><th>Check</th><th>Status</th><th>Value</th><th>Detail</th></tr></thead><tbody>`;
  for (const ch of checks) {
    const cls = ch.status === 'pass' ? 'g' : ch.status === 'warn' ? 'a' : ch.status === 'fail' ? 'r' : 'n';
    html += `<tr><td class="name">${esc(ch.name)}</td><td><span class="pill ${cls}">${esc(ch.status)}</span></td><td>${esc(ch.value)}</td><td class="small">${ch.detail ? esc(ch.detail) : ''}</td></tr>`;
  }
  html += `</tbody></table></div></section>`;
  return html;
}

function renderMethod(c: Ctx): string {
  const { s, prov, method } = c;
  const tested: string[] = [];
  const browserCount = s.browserVisitors ?? prov.browserVisitors ?? 0;
  const protocolCount = s.protocolVisitors ?? prov.protocolVisitors ?? 0;

  if (browserCount > 0 || protocolCount > 0) {
    const bits: string[] = [];
    if (browserCount > 0) bits.push(`<b>${num(browserCount)} assigned Chromium visitors</b>`);
    if (protocolCount > 0) bits.push(`<b>${num(protocolCount)} assigned replay visitors</b> (${num(s.protocolIterations ?? 0)} iterations)`);
    tested.push(`${bits.join(' + ')} from <b>${num(s.verifiedIps)}/${num(s.uniqueIps)} unique ${prov.ipFamilies?.v6 && !prov.ipFamilies?.v4 ? 'IPv6' : prov.ipFamilies?.v4 && prov.ipFamilies?.v6 ? 'IP' : 'IPv4'} addresses</b> across ${num(prov.regions.length)} region${prov.regions.length === 1 ? '' : 's'}: ${prov.regions.map((r) => esc(r)).join(', ')}.`);
  }
  if (s.sessions > 0) {
    const ramp = method.rampSeconds ?? 0;
    const hold = method.holdSeconds ?? 0;
    const ledger = s.coverage;
    tested.push(`<b>${num(s.sessions)} browser attempts</b> over ${esc(durationLabel(method.totalDurationMs))}. Planned ramp ${ramp}s and hold ${hold}s. In-flight work drains without a scheduled ramp-down.`);
    if (ledger) tested.push(ledger.firstTrySuccesses+' first-try and '+ledger.eventualSuccesses+' eventual successes across '+ledger.logicalSessions+' logical sessions. Browser visitors completed '+ledger.browserCompleted+'/'+ledger.browserAssigned+', replay '+ledger.replayCompleted+'/'+ledger.replayAssigned+'.');
    if (s.protocolTtfb) tested.push('Replay HTML p95 '+ms(s.protocolTtfb.p95)+' for '+num(s.protocolTtfb.count)+' samples, reported separately.');
  }
  if (prov.throttling) tested.push(`<b>Throttling:</b> ${esc(prov.throttling)}`);
  if (prov.cacheNote) tested.push(`<b>Cache:</b> ${esc(prov.cacheNote)}`);
  if (method.targetUrl) tested.push(`<b>Target:</b> <code>${esc(method.targetUrl)}</code>${method.targetAddresses?.length ? ` (${method.targetAddresses.map((a) => esc(a)).join(', ')})` : ''}${method.hasIpv6 ? ' · IPv6 present' : ''}.`);
  if (c.sandbox) tested.push(`<b>Sandbox run:</b> unverified preview host, limited scope.`);
  if (c.isDemo) tested.push(`<b>Demo run:</b> target is LoadParty's own demo site.`);
  if (c.r.aborted) tested.push(`<b>Aborted early:</b> ${esc(c.r.abortReason || 'run stopped before completion')}.`);

  const notProven: string[] = [];
  for (const n of method.notes ?? []) notProven.push(n);
  for (const n of prov.notes ?? []) if (n && !notProven.includes(n)) notProven.push(n);
  notProven.push(
    'Version 2 workers identify approved requests with LoadPartyBot and X-LoadParty-Run. Check receiver logs to confirm delivery.',
  );

  let html =
    `<section class="card"><div class="card-head"><div>` +
    `<p class="section-kicker">Method &amp; honesty</p><h2>What this test did — and didn't — prove</h2>` +
    `<p class="card-sub">Read this before quoting the numbers in public.</p></div></div>`;

  html += `<div class="prov">`;
  html += `<div class="prov-box good"><h3>What we tested</h3><ul>`;
  for (const t of tested) html += `<li>${t}</li>`;
  html += `</ul></div>`;
  html += `<div class="prov-box bad"><h3>What this does not prove</h3><ul>`;
  for (const n of notProven) html += `<li>${esc(n)}</li>`;
  html += `</ul></div>`;
  html += `</div>`;

  const ips = prov.ips ?? [];
  if (ips.length) {
    html += `<h3 style="font-size:13px;margin:16px 0 6px;font-weight:740">IP provenance (${num(ips.length)})</h3>`;
    html += `<div class="table-wrap"><table aria-label="IP provenance"><thead><tr><th>IP</th><th>Family</th><th>Verified</th><th>Regions</th><th>Role</th></tr></thead><tbody>`;
    for (const ip of ips.slice(0, 40)) {
      html += `<tr><td><code>${esc(ip.ip)}</code></td><td class="r">${esc(ip.family)}</td><td>${ip.verified ? `<span class="pill g">verified</span>` : `<span class="pill n">unverified</span>`}</td><td>${ip.regions?.map((r) => esc(r)).join(', ') || '—'}</td><td>${esc(ip.role ?? '—')}</td></tr>`;
    }
    if (ips.length > 40) html += `<tr><td colspan="5" class="small">…and ${num(ips.length - 40)} more.</td></tr>`;
    html += `</tbody></table></div>`;
  }

  const warnings = c.report.warnings ?? [];
  if (warnings.length) {
    html += `<h3 style="font-size:13px;margin:16px 0 6px;font-weight:740">Warnings</h3><ul class="warn-list">`;
    for (const w of warnings) html += `<li>${esc(w)}</li>`;
    html += `</ul>`;
  }

  html += `</section>`;
  return html;
}

function renderCta(c: Ctx): string {
  if (c.opts.local) {
    return `<section class="card"><div class="card-head"><div><p class="section-kicker">Offline copy</p><h2>Saved locally</h2><p class="card-sub">This report was rendered to a local file, so share and GitHub links were omitted to avoid dead links.</p></div></div></section>`;
  }
  const siteBase = c.opts.siteUrl || '';
  return (
    `<section class="cta">` +
    `<div><h2>Find your own breaking point before launch day.</h2>` +
    `<p>${esc(BRAND.tagline)} Free CLI and self-host; a hosted Launch test takes ~3 minutes.</p></div>` +
    `<div style="display:flex;gap:8px;flex-wrap:wrap">` +
    `<a class="btn primary" href="${attr(siteBase + '/')}">Run this on my site →</a>` +
    `<a class="btn ghost" href="${attr(BRAND.repo)}" rel="noopener">View on GitHub</a>` +
    `</div></section>`
  );
}

function renderFooter(c: Ctx): string {
  const toolVersion = c.method?.toolVersion || BRAND.version;
  const reportVersion = c.report.version || BRAND.reportVersion;
  const notes: string[] = [];
  if (c.isSample) notes.push('Sample report with illustrative data — no real site was load-tested.');
  if (c.isDemo) notes.push('Demo run against LoadParty\u2019s own demo site.');
  if (c.opts.local) notes.push('Rendered locally; links are relative and may not resolve outside this file.');
  return (
    `<footer class="foot">` +
    `Generated by <b>LoadParty</b> · report v${esc(String(reportVersion))} · tool ${esc(String(toolVersion))}.` +
    (notes.length ? ` ${notes.map((n) => esc(n)).join(' ')}` : '') +
    ` <a href="${attr(BRAND.repo)}">GitHub</a> · <a href="${attr(BRAND.domain)}">${esc(BRAND.domain.replace(/^https?:\/\//, ''))}</a>` +
    `</footer>`
  );
}

function renderMeta(c: Ctx): string {
  const host = c.r.host || c.r.url || '';
  const title = `Launch Report — ${host} · LoadParty${c.isSample ? ' (sample)' : ''}`;
  const desc = `${esc(verdictLabel(c.verdict))} · ${host} was load-tested with ${num(c.held)} concurrent visitors.`;
  const lines: string[] = [];
  lines.push(`<title>${esc(title)}</title>`);
  lines.push(`<meta name="description" content="${attr(desc)}">`);
  lines.push(`<meta property="og:title" content="${attr(title)}">`);
  lines.push(`<meta property="og:description" content="${attr(desc)}">`);
  lines.push(`<meta property="og:type" content="website">`);
  if (!c.opts.local && c.opts.shareUrl) lines.push(`<meta property="og:url" content="${attr(c.opts.shareUrl)}">`);
  lines.push(`<meta name="twitter:card" content="summary_large_image">`);
  lines.push(`<meta name="twitter:title" content="${attr(title)}">`);
  lines.push(`<meta name="twitter:description" content="${attr(desc)}">`);
  lines.push(`<meta name="color-scheme" content="light">`);
  lines.push(
    `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%236254f5'/%3E%3Cpath d='M6 22H10L13.2 12.5L15.6 17.5L18.6 7.5' fill='none' stroke='%23fff' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3Ccircle cx='24' cy='6.5' r='2' fill='%23fff'/%3E%3Ccircle cx='21' cy='13' r='1.3' fill='%23fff' opacity='.85'/%3E%3C/svg%3E">`,
  );
  return lines.join('\n');
}

const JS = `
(function () {
  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        ok ? resolve() : reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(function () {
        return fallbackCopy(text);
      });
    }
    return fallbackCopy(text);
  }
  function flash(btn, ok) {
    if (btn.dataset.busy) return;
    btn.dataset.busy = '1';
    var old = btn.getAttribute('data-label') || btn.textContent;
    btn.textContent = ok ? 'Copied ✓' : 'Copy failed';
    if (ok) btn.classList.add('copied');
    setTimeout(function () {
      btn.textContent = old;
      btn.classList.remove('copied');
      delete btn.dataset.busy;
    }, 1400);
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    var el = t && t.closest ? t.closest('[data-copy],[data-copy-src]') : null;
    if (!el) return;
    e.preventDefault();
    var text;
    if (el.hasAttribute('data-copy-src')) {
      var host = el.closest('.f-prompt');
      var body = host ? host.querySelector('.f-prompt-body') : null;
      text = body ? body.textContent : '';
    } else {
      text = el.getAttribute('data-copy') || '';
    }
    copyText(text).then(function () { flash(el, true); }, function () { flash(el, false); });
  });
})();
`;

export function renderReportHTML(report: RunReport, options: RenderReportOptions = {}): string {
  const c = buildCtx(report, options);
  const body =
    renderTopbar(c) +
    `<main class="wrap">` +
    renderHero(c) +
    renderKpis(c) +
    renderChartSection(c) +
    `<div class="grid-2">${renderBroke(c)}${renderRegion(c)}</div>` +
    renderFindings(c) +
    `<div class="grid-2">${renderScreenshots(c)}${renderBytes(c)}</div>` +
    renderChecks(c) +
    renderMethod(c) +
    renderCta(c) +
    `</main>` +
    renderFooter(c);

  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    renderMeta(c) +
    `\n<style>${CSS}</style>\n</head>\n<body>\n${HIDDEN_DEFS}\n${body}\n<script>${JS}</script>\n</body>\n</html>\n`
  );
}
