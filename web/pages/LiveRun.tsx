import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RunDetailResponse, RunProgress, RunStatus } from '@core/types';
import { ArrowLeft, ArrowRight, Stop, Trend } from '../components/Icons';
import { useToast } from '../components/Toast';
import { Button, Card, Modal, Pill, Spinner, StatusPill } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatMs, formatNumber, formatPercent, formatSeconds, profileLabel } from '../lib/format';
import { Link } from '../lib/router';

const ACTIVE: RunStatus[] = ['queued', 'running', 'aggregating'];

function stepIndex(status: RunStatus): number {
  if (status === 'queued') return 0;
  if (status === 'running') return 1;
  if (status === 'aggregating') return 2;
  return 3;
}

const STEPS = ['Queued', 'Running', 'Aggregating', 'Complete'];

export default function LiveRun({ id }: { id: string }) {
  const { user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState<RunDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [abortOpen, setAbortOpen] = useState(false);
  const [aborting, setAborting] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await api.run(id, signal);
        setData(res);
        setError(null);
        setStatus(null);
        return res.run.status;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'aborted') return null;
        const e = err instanceof ApiError ? err : null;
        setStatus(e?.status ?? 0);
        setError(err instanceof Error ? err.message : 'Failed to load the run');
        return null;
      }
    },
    [id],
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;

    const loop = async () => {
      abortControllerRef.current?.abort();
      const ctrl = new AbortController();
      abortControllerRef.current = ctrl;
      const s = await load(ctrl.signal);
      if (cancelled) return;
      if (!s || ACTIVE.includes(s)) {
        timer = window.setTimeout(() => void loop(), 1200);
      }
    };

    void loop();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
      abortControllerRef.current?.abort();
    };
  }, [load]);

  const run = data?.run;
  const progress = run?.progress ?? null;
  const history = data?.progressHistory ?? [];
  const done = !!run && !ACTIVE.includes(run.status);
  const reportHref = run?.reportUrl ?? null;
  const liveShots = {
    desktop: progress?.screenshots?.desktop ?? data?.report?.screenshots?.desktop,
    mobile: progress?.screenshots?.mobile ?? data?.report?.screenshots?.mobile,
  };
  const hasLiveShots = !!(liveShots.desktop || liveShots.mobile);

  const peakActive = useMemo(() => {
    let peak = progress?.active ?? 0;
    for (const p of history) {
      if (p.active > peak) peak = p.active;
    }
    return peak;
  }, [history, progress]);

  async function doAbort() {
    setAborting(true);
    try {
      await api.abortRun(id);
      setAbortOpen(false);
      toast('Abort requested — finishing current sessions…', 'info');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to abort', 'error');
    } finally {
      setAborting(false);
    }
  }

  if (error && !run) {
    const needsSignIn = status === 401 || (!authLoading && !user && status === 404);
    const nextHref = `/login?next=${encodeURIComponent(`/app/runs/${id}`)}`;
    return (
      <div className="page page-app">
        <main className="app-main app-main-centered">
          <Card className="panel-card run-error-card">
            <h1 className="panel-title">{needsSignIn ? 'Sign in to view this run' : 'Run not available'}</h1>
            <p className="panel-sub">
              {needsSignIn
                ? 'Private runs are only visible to the account that started them. Sign in to view live progress or the report.'
                : error}
            </p>
            <div className="run-error-actions">
              {needsSignIn ? (
                <Button to={nextHref} variant="primary" size="md">
                  Sign in
                </Button>
              ) : null}
              <Button variant="secondary" size="md" onClick={() => void load()}>
                Retry
              </Button>
              <Button to={user ? '/app' : '/'} variant="ghost" size="md">
                {user ? 'Back to dashboard' : 'Back home'}
              </Button>
            </div>
          </Card>
        </main>
      </div>
    );
  }

  if (!run) {
    return (
      <div className="page page-app">
        <main className="app-main app-main-centered">
          <div className="loading-block">
            <Spinner label="Loading run…" size={22} /> Loading run…
          </div>
        </main>
      </div>
    );
  }

  const backHref = run.isDemo && !user ? '/' : '/app?tab=runs';
  const backLabel = run.isDemo && !user ? 'Home' : 'Runs';
  const runAnotherHref = run.isDemo && !user ? '/' : '/app?tab=new';

  return (
    <div className="page page-app">
      <main className="app-main">
        <div className="run-header">
          <Link to={backHref} className="run-back">
            <ArrowLeft size={15} /> {backLabel}
          </Link>
          <div className="run-header-main">
            <div className="run-header-title">
              <h1>{run.label || run.host}</h1>
              {run.label ? <span className="run-header-host">{run.host}</span> : null}
            </div>
            <div className="run-header-tags">
              <Pill tone="indigo">{profileLabel(run.profile)}</Pill>
              <StatusPill status={run.status} />
              {run.isDemo ? <Pill tone="amber">Demo</Pill> : null}
              {run.sandbox ? <Pill tone="neutral">Sandbox</Pill> : null}
            </div>
          </div>
          <div className="run-header-actions">
            {done && reportHref ? (
              <a href={reportHref} className="btn btn-primary btn-md">
                View full report <ArrowRight size={15} />
              </a>
            ) : null}
            {!done && !run.isDemo ? (
              <Button variant="danger" size="md" icon={<Stop size={15} />} onClick={() => setAbortOpen(true)}>
                Abort run
              </Button>
            ) : null}
          </div>
        </div>

        <div className="run-grid">
          <div className="run-metrics">
            <Metric
              label="Active visitors"
              value={formatNumber(progress?.active)}
              sub={progress ? `peak ${formatNumber(peakActive)} in this run` : 'waiting…'}
            />
            <Metric
              label="Requests"
              value={formatNumber(progress?.requests)}
              sub={`${formatNumber(progress?.sessions)} sessions`}
            />
            <Metric
              label="p95 TTFB"
              value={formatMs(progress?.p95TtfbMs)}
              sub="95th percentile latency"
              tone={progress?.p95TtfbMs != null && progress.p95TtfbMs > 1000 ? 'amber' : undefined}
            />
            <Metric
              label="Error rate"
              value={formatPercent(progress?.errorRate)}
              sub="failed requests"
              tone={progress?.errorRate != null && progress.errorRate > 0.02 ? 'red' : 'green'}
            />
          </div>

          <Card className="panel-card run-chart-card">
            <div className="card-head">
              <div className="card-head-copy">
                <p className="section-kicker">Load curve</p>
                <h2 className="card-title">Live</h2>
                <p className="card-sub">
                  {progress
                    ? `Elapsed ${formatSeconds(progress.t * 1000)} · active vs. p95 TTFB`
                    : 'Waiting for the first visitors…'}
                </p>
              </div>
            </div>
            <LiveChart history={history} progress={progress} />
          </Card>

          <Card className="panel-card run-steps-card">
            <div className="card-head">
              <div className="card-head-copy">
                <p className="section-kicker">Progress</p>
                <h2 className="card-title">Steps</h2>
              </div>
            </div>
            <ol className="steps-timeline">
              {STEPS.map((s, i) => {
                const current = stepIndex(run.status);
                const isLast = i === 3 && (run.status === 'failed' || run.status === 'aborted');
                const label = isLast ? (run.status === 'failed' ? 'Failed' : 'Aborted') : s;
                return (
                  <li key={s} className={`timeline-step ${i < current ? 'done' : ''} ${i === current ? 'current' : ''}`}>
                    <span className="timeline-dot" />
                    <span className="timeline-label">{label}</span>
                  </li>
                );
              })}
            </ol>

            {done ? (
              <div className={`run-banner run-banner-${run.status}`}>
                {run.status === 'completed' ? (
                  <>
                    <strong>Test complete.</strong> The full report is ready.
                  </>
                ) : run.status === 'failed' ? (
                  <>
                    <strong>The run failed.</strong> {run.error || 'No probe finished successfully.'}
                  </>
                ) : (
                  <>
                    <strong>Run aborted.</strong> {run.abortReason || 'Stopped at your request.'}
                  </>
                )}
                {reportHref ? (
                  <a href={reportHref} className="btn btn-primary btn-sm">
                    View full report <ArrowRight size={13} />
                  </a>
                ) : null}
                <Button to={runAnotherHref} variant="secondary" size="sm">
                  Run another
                </Button>
              </div>
            ) : null}
          </Card>

          <Card className="panel-card run-live-views-card">
            <div className="card-head">
              <div className="card-head-copy">
                <p className="section-kicker">What visitors see</p>
                <h2 className="card-title">Live visitor views</h2>
                <p className="card-sub">
                  {hasLiveShots
                    ? `Real Chromium captures from ${run.host} (${liveShots.desktop && liveShots.mobile ? 'desktop & mobile' : liveShots.desktop ? 'desktop' : 'mobile'}).`
                    : done
                      ? 'No viewport screenshots were captured for this run.'
                      : 'Capturing real desktop & mobile Chromium views as visitors load the page…'}
                </p>
              </div>
            </div>
            {hasLiveShots ? (
              <div className="run-live-shots">
                {liveShots.desktop ? (
                  <div className="run-live-shot">
                    <div className="run-live-shot-bar">
                      <span className="run-live-dot" />
                      <span className="run-live-dot" />
                      <span className="run-live-dot" />
                      <span className="run-live-shot-url">{run.host} · desktop (1366×768)</span>
                    </div>
                    <img src={liveShots.desktop} alt={`Live desktop view of ${run.host}`} className="run-live-shot-img" />
                  </div>
                ) : null}
                {liveShots.mobile ? (
                  <div className="run-live-shot run-live-shot-mobile">
                    <div className="run-live-shot-bar">
                      <span className="run-live-dot" />
                      <span className="run-live-dot" />
                      <span className="run-live-dot" />
                      <span className="run-live-shot-url">{run.host} · mobile (390×844)</span>
                    </div>
                    <img src={liveShots.mobile} alt={`Live mobile view of ${run.host}`} className="run-live-shot-img" />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="chart-empty">
                {done ? <Trend size={18} /> : <Spinner label="Capturing live visitor views" size={18} />}
                <span>{done ? 'No viewport screenshots available.' : 'Waiting for first visitor to render…'}</span>
              </div>
            )}
          </Card>
        </div>
      </main>

      <Modal
        open={abortOpen}
        title="Abort this run?"
        tone="danger"
        onClose={() => setAbortOpen(false)}
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setAbortOpen(false)}>
              Keep running
            </Button>
            <Button variant="danger" size="md" loading={aborting} onClick={() => void doAbort()}>
              Abort run
            </Button>
          </>
        }
      >
        <p>
          LoadParty will stop sending new visitors and finish the sessions already in flight, then
          mark the run aborted. You can still open the partial report.
        </p>
      </Modal>
    </div>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'green' | 'amber' | 'red';
}) {
  return (
    <div className={`metric ${tone ? `metric-${tone}` : ''}`}>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      {sub ? <div className="metric-sub">{sub}</div> : null}
    </div>
  );
}

function LiveChart({ history, progress }: { history: RunProgress[]; progress: RunProgress | null }) {
  const areaGradId = useId();
  const rawPoints = useMemo(() => {
    if (history.length) return history;
    if (progress) return [progress];
    return [];
  }, [history, progress]);

  if (rawPoints.length === 0) {
    return (
      <div className="chart-empty">
        <Trend size={18} />
        <span>Waiting for the first visitors to arrive…</span>
      </div>
    );
  }

  const points =
    rawPoints.length === 1
      ? [{ ...rawPoints[0]!, t: Math.max(0, rawPoints[0]!.t - 1), active: 0 }, rawPoints[0]!]
      : rawPoints;

  const W = 600;
  const H = 200;
  const L = 40;
  const R = 44;
  const T = 16;
  const B = 26;
  const iw = W - L - R;
  const ih = H - T - B;

  const minT = points[0]!.t;
  const maxT = Math.max(minT + 1, points.reduce((m, p) => Math.max(m, p.t), 1));
  const maxActive = Math.max(1, points.reduce((m, p) => Math.max(m, p.active), 1));
  const p95s = points.map((p) => p.p95TtfbMs).filter((v): v is number => v != null && Number.isFinite(v));
  const maxP95 = Math.max(1, p95s.reduce((m, v) => Math.max(m, v), 1)) * 1.15;

  const x = (t: number) => L + ((t - minT) / Math.max(1, maxT - minT)) * iw;
  const yA = (v: number) => T + ih - (v / maxActive) * ih;
  const yP = (v: number) => T + ih - (v / maxP95) * ih;

  const firstX = x(points[0]!.t);
  const lastX = x(points[points.length - 1]!.t);
  const area =
    `M ${firstX} ${yA(0)} ` +
    points.map((p) => `L ${x(p.t)} ${yA(p.active)}`).join(' ') +
    ` L ${lastX} ${yA(0)} Z`;
  const activeLine = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t)} ${yA(p.active)}`).join(' ');
  const p95Line = points
    .filter((p) => p.p95TtfbMs != null)
    .map((p, i) => `${i ? 'L' : 'M'} ${x(p.t)} ${yP(p.p95TtfbMs!)}`)
    .join(' ');

  return (
    <div className="chart-wrap">
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Active visitors and p95 TTFB over time"
      >
        <defs>
          <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8f83ff" stopOpacity="0.35" />
            <stop offset="1" stopColor="#8f83ff" stopOpacity="0.03" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={L} x2={W - R} y1={T + ih * f} y2={T + ih * f} stroke="#eef0f5" strokeWidth="1" />
        ))}
        <path d={area} fill={`url(#${areaGradId})`} />
        <path d={activeLine} fill="none" stroke="#a79dff" strokeWidth="2" />
        {p95Line ? <path d={p95Line} fill="none" stroke="#6254f5" strokeWidth="2.5" strokeLinecap="round" /> : null}
      </svg>
      <div className="chart-legend">
        <span>
          <i style={{ background: '#a79dff' }} />
          Active visitors
        </span>
        <span>
          <i style={{ background: '#6254f5' }} />
          p95 TTFB
        </span>
      </div>
    </div>
  );
}
