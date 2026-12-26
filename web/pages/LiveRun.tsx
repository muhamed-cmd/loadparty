import { nextPoll } from '../lib/review';
import { useEffect, useMemo, useState } from 'react';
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
  const [retry, setRetry] = useState(0);
  const [checked, setChecked] = useState('');
  const [stopRequested, setStopRequested] = useState(false);
  const reload = () => setRetry((n) => n + 1);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let ctrl: AbortController;
    async function loop() {
      ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await api.run(id, ctrl.signal);
        if (cancelled) return;
        if (res.run?.id !== id) throw new Error('Unexpected run identifier.');
        failures = 0;
        setData(res);
        setError(null);
        setStatus(null);
        setChecked(new Date().toLocaleTimeString());
        if (ACTIVE.includes(res.run.status)) timer = setTimeout(loop, 1500);
      } catch (e) {
        if (cancelled) return;
        const code = e instanceof ApiError ? e.status : 0;
        const delay = nextPoll(code, ++failures);
        setData(null);
        setAbortOpen(false);
        setStatus(code);
        setError(delay ? 'Connection interrupted. Checking again in ' + Math.ceil(delay/1000) + ' seconds.' :
          code === 404 || code === 403 ? 'This run is unavailable or your access has changed.' : 'Cannot confirm access. Please retry.');
        if (delay) timer = setTimeout(loop, delay);
      } finally { clearTimeout(timeout); }
    }
    void loop();
    const recheck = () => { setData(null); reload(); };
    window.addEventListener('focus', recheck);
    return () => {
      cancelled = true;
      ctrl?.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', recheck);
    };
  }, [id, retry]);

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
      toast('Stop requested. Waiting for confirmation.', 'info');
      setStopRequested(true);
      reload();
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
              <Button variant="secondary" size="md" onClick={reload}>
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
          <div role="status">{checked && <>Last checked {checked}</>} {stopRequested && !done && '· Stop pending'}</div>
          <div className="run-header-actions">
            {done && reportHref ? (
              <a href={reportHref} className="btn btn-primary btn-md">
                View full report <ArrowRight size={15} />
              </a>
            ) : null}
            {!done && !stopRequested && !run.isDemo ? (
              <Button variant="danger" size="md" icon={<Stop size={15} />} onClick={() => setAbortOpen(true)}>
                Abort run
              </Button>
            ) : null}
          </div>
        </div>

        <div className="run-grid">
          <div className="run-metrics">
            <Metric
              label={done ? "Last active count" : "Active visitors"}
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
                <h2 className="card-title">{done ? "Recorded observations" : "Live"}</h2>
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
              <div role="status" className={`run-banner run-banner-${run.status}`}>
                {run.status === 'completed' ? (
                  <>
                    <strong>Test complete.</strong> {reportHref ? 'The report is ready.' : 'No report is available.'}
                  </>
                ) : run.status === 'failed' ? (
                  <>
                    <strong>The run failed.</strong> {run.error || 'No probe finished successfully.'}
                  </>
                ) : (
                  <>
                    <strong>Run aborted.</strong> {run.abortReason || 'Stopped.'} {reportHref ? 'A partial report is available.' : 'No report was produced.'}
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
          Request a stop. A partial report is only available if the probe collected enough data. A queued test may stop before collecting any results.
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
  const points = history.length ? history : progress ? [progress] : [];
  if (!points.length) return <p className="chart-empty">No measurements yet.</p>;
  const start = points[0]!.t;
  const end = Math.max(start + 1, ...points.map(p => p.t));
  const graph = (label: string, value: (p: RunProgress) => number | null, colour: string) => {
    const ceiling = Math.max(1, Math.ceil(Math.max(...points.map(p => value(p) ?? 0))));
    const x = (p: RunProgress) => 12 + (p.t-start)/(end-start)*576;
    const y = (v: number) => 88 - v / ceiling * 80;
    return <div>
      <strong>{label} · 0 to {ceiling}</strong>
      <svg viewBox="0 0 600 96" width="100%" aria-hidden="true">
        {[8,48,88].map(v => <line key={v} x1={12} x2={588} y1={v} y2={v} stroke="#d0d5df"/>)}
        {points.map((point,i) => {
          const previous = points[i-1];
          const v = value(point);
          if (v == null) return null;
          const before = previous && value(previous);
          return <g key={i}>
            {before != null && previous && point.t-previous.t <= 2 && <line x1={x(previous)} x2={x(point)} y1={y(before)} y2={y(v)} stroke={colour} strokeWidth={2}/>}
            <circle cx={x(point)} cy={y(v)} r={2.25} fill={colour}/>
          </g>;
        })}
      </svg>
      <div style={{display:'flex', justifyContent:'space-between'}}><span>{start}s</span><span>{end}s</span></div>
    </div>;
  };
  return <div className="chart-wrap">
    {graph('Active visitors', p => p.active, '#5141c7')}
    {graph('p95 TTFB (ms)', p => p.p95TtfbMs, '#915300')}
    <details><summary>View recorded samples</summary>
      <div className="table-wrap"><table className="compare-table">
        <thead><tr><th>Elapsed (s)</th><th>Visitors</th><th>p95 TTFB (ms)</th></tr></thead>
        <tbody>{points.map((p,i) => <tr key={i}><td>{p.t}</td><td>{p.active}</td><td>{p.p95TtfbMs ?? 'Unavailable'}</td></tr>)}</tbody>
      </table></div>
    </details>
  </div>;
}
