import { useCallback, useEffect, useState } from 'react';
import type { TestRunPublic } from '@core/types';
import { ArrowRight, Eye, EyeOff, Trash, Users } from '../../components/Icons';
import { useToast } from '../../components/Toast';
import { Button, Card, EmptyState, Modal, Pill, StatusPill, VerdictPill } from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { formatDate, profileLabel, relativeTime, truncate } from '../../lib/format';

const ACTIVE: string[] = ['queued', 'running', 'aggregating'];

export default function Runs({ refreshAuth }: { refreshAuth?: () => Promise<void> } = {}) {
  const { toast } = useToast();
  const [runs, setRuns] = useState<TestRunPublic[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TestRunPublic | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await api.runs(50, signal);
      setRuns(res.runs);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'aborted') return;
      setError(err instanceof Error ? err.message : 'Failed to load runs');
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const hasActive = runs?.some((r) => ACTIVE.includes(r.status)) ?? false;

  useEffect(() => {
    if (!hasActive) return;
    let cancelled = false;
    let timer: number | null = null;
    const ctrl = new AbortController();

    const poll = async () => {
      await load(ctrl.signal);
      if (!cancelled) timer = window.setTimeout(() => void poll(), 2500);
    };
    timer = window.setTimeout(() => void poll(), 2500);

    return () => {
      cancelled = true;
      ctrl.abort();
      if (timer != null) window.clearTimeout(timer);
    };
  }, [hasActive, load]);

  async function toggleVisibility(run: TestRunPublic) {
    setToggling(run.id);
    try {
      const next = run.visibility === 'public' ? 'private' : 'public';
      await api.patchRun(run.id, next);
      await load();
      toast(next === 'public' ? 'Report is now public' : 'Report is now private', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update visibility', 'error');
    } finally {
      setToggling(null);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await api.deleteRun(deleting.id);
      setDeleting(null);
      await load();
      void refreshAuth?.();
      toast('Run deleted', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete run', 'error');
      setDeleting(null);
    }
  }

  return (
    <div className="panel-main panel-main-full">
      <Card className="panel-card">
        <div className="panel-head">
          <div>
            <h1 className="panel-title">Runs</h1>
            <p className="panel-sub">Your launch tests, newest first.</p>
          </div>
          <Button to="/app?tab=new" variant="primary" size="md" icon={<ArrowRight size={15} />}>
            New test
          </Button>
        </div>

        {error ? (
          <div className="panel-error">
            <span>{error}</span>{' '}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : runs === null ? (
          <div className="loading-block">Loading runs…</div>
        ) : runs.length === 0 ? (
          <EmptyState
            icon={<Users size={22} />}
            title="No runs yet"
            action={
              <Button to="/app?tab=new" variant="primary" size="md">
                Run your first launch test
              </Button>
            }
          >
            Paste your URL and 40 real visitors will tell you if it survives launch day.
          </EmptyState>
        ) : (
          <div className="run-list">
            {runs.map((run) => {
              const active = ACTIVE.includes(run.status);
              const canToggleVisibility = !run.sandbox && !run.isDemo;
              const statusReason = run.status === 'failed' ? run.error : run.status === 'aborted' ? run.abortReason : undefined;
              return (
                <article key={run.id} className="run-card">
                  <div className="run-card-main">
                    <div className="run-host-row">
                      <span className="run-host">{run.label || run.host}</span>
                      {run.label ? <span className="run-host-sub">{run.host}</span> : null}
                      {run.isDemo ? <Pill tone="amber">Demo</Pill> : null}
                      {run.sandbox ? <Pill tone="neutral">Sandbox</Pill> : null}
                    </div>
                    <div className="run-tags">
                      <Pill tone="indigo">{profileLabel(run.profile)}</Pill>
                      <StatusPill status={run.status} />
                      <VerdictPill verdict={run.verdict} />
                    </div>
                    {statusReason ? (
                      <p className="field-hint" style={{ marginTop: 4 }}>
                        {truncate(statusReason, 160)}
                      </p>
                    ) : null}
                  </div>
                  <div className="run-card-meta">
                    <span className="run-time" title={formatDate(run.createdAt)}>
                      {relativeTime(run.createdAt)}
                    </span>
                    <span className="run-visibility">
                      {run.visibility === 'public' ? <Eye size={13} /> : <EyeOff size={13} />}
                      {run.visibility}
                    </span>
                  </div>
                  <div className="run-card-actions">
                    {active ? (
                      <Button to={`/app/runs/${run.id}`} variant="primary" size="sm">
                        Live view
                      </Button>
                    ) : run.reportUrl ? (
                      <a href={run.reportUrl} className="btn btn-secondary btn-sm">
                        Report <ArrowRight size={13} />
                      </a>
                    ) : (
                      <Button to={`/app/runs/${run.id}`} variant="secondary" size="sm">
                        Details
                      </Button>
                    )}
                    {canToggleVisibility ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={toggling === run.id}
                        icon={run.visibility === 'public' ? <EyeOff size={14} /> : <Eye size={14} />}
                        onClick={() => void toggleVisibility(run)}
                        title={run.visibility === 'public' ? 'Make private' : 'Make public'}
                      >
                        {run.visibility === 'public' ? 'Private' : 'Public'}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="btn-danger-ghost"
                      icon={<Trash size={14} />}
                      onClick={() => setDeleting(run)}
                      aria-label={`Delete run ${run.label || run.host}`}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={!!deleting}
        title="Delete this run?"
        tone="danger"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="danger" size="md" onClick={() => void confirmDelete()}>
              Delete run
            </Button>
          </>
        }
      >
        <p>
          This permanently deletes the run{deleting ? ` for ${deleting.label || deleting.host}` : ''} and its report.
          This can't be undone.
        </p>
      </Modal>
    </div>
  );
}
