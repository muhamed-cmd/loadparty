import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DomainPublic, MetaResponse, PlanLimits } from '@core/types';
import { Check, Play, Shield, Sparkle, Zap } from '../../components/Icons';
import { useToast } from '../../components/Toast';
import { Alert, Button, Card, TextInput } from '../../components/ui';
import { PresetButton, PresetProgress, findPreset, presetHint } from '../../components/PresetLaunch';
import { api, isWarming } from '../../lib/api';
import { usePresetLaunch } from '../../lib/usePresetLaunch';
import { normalizeUrl } from '../../lib/format';
import { useRouter } from '../../lib/router';

export default function NewTest({
  meta,
  refreshAuth,
}: {
  meta: MetaResponse | null;
  domains?: DomainPublic[];
  refreshDomains?: () => Promise<void>;
  refreshAuth?: () => Promise<void>;
  plan?: PlanLimits;
}) {
  const { navigate, path } = useRouter();
  const { toast } = useToast();

  const [url, setUrl] = useState<string>(() => {
    const qs = path.split('?')[1] ?? '';
    return new URLSearchParams(qs).get('url') ?? '';
  });
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const qs = path.split('?')[1] ?? '';
    const prefill = new URLSearchParams(qs).get('url');
    if (prefill) setUrl(prefill);
  }, [path]);

  const regionsList = meta?.regions ?? [];
  const noProbes = meta !== null && regionsList.length === 0;
  const quickVisitors = meta?.quickTest?.visitors ?? 20;
  const quickSeconds = (meta?.quickTest?.rampSeconds ?? 4) + (meta?.quickTest?.holdSeconds ?? 15) + 6;
  const eu50 = findPreset(meta?.quickTest?.presets);
  const presetRun = usePresetLaunch();
  const autoLaunched = useRef(false);

  function validTarget(): string | null {
    try {
      return normalizeUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Enter a valid URL like https://yoursite.com');
      return null;
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const target = validTarget();
    if (!target) return;

    if (noProbes) {
      setError('No probes are online right now — try again in a moment.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.quickTest(target);
      if (isWarming(res)) throw new Error(res.message);
      void refreshAuth?.();
      navigate(`/app/runs/${res.run.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start the test';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function runPreset(targetOverride?: string) {
    setError(null);
    const target = targetOverride ?? validTarget();
    if (!target) return;
    const runId = await presetRun.launch(target, 'eu50');
    if (runId) {
      void refreshAuth?.();
      navigate(`/app/runs/${runId}`);
    }
  }

  // Landing page "50 EU visitors" click → sign-in → back here with ?preset=eu50: continue automatically.
  useEffect(() => {
    if (autoLaunched.current || !eu50?.available) return;
    const qs = new URLSearchParams(path.split('?')[1] ?? '');
    const prefill = qs.get('url');
    if (qs.get('preset') !== 'eu50' || !prefill) return;
    autoLaunched.current = true;
    try {
      void runPreset(normalizeUrl(prefill));
    } catch {
      /* invalid prefill: user fixes the field and clicks */
    }
  }, [eu50?.available, path]);

  const shownError = error ?? presetRun.error;

  async function runDemo() {
    setError(null);
    setDemoLoading(true);
    try {
      const res = await api.createDemo();
      navigate(`/app/runs/${res.run.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start the demo';
      setError(msg);
      toast(msg, 'error');
    } finally {
      setDemoLoading(false);
    }
  }

  return (
    <div className="panel-grid">
      <form className="panel-main" onSubmit={onSubmit} noValidate>
        <Card className="panel-card">
          <h1 className="panel-title">Run a launch test</h1>
          <p className="panel-sub">
            Drop any URL and hit test. Real desktop &amp; mobile Chromium browsers visit at once and build your
            plain-English report in ~{quickSeconds} seconds — no parameters or technical setup needed.
          </p>

          <div className="url-drop-row">
            <TextInput
              id="test-url"
              type="text"
              inputMode="url"
              aria-label="Website URL to test"
              placeholder="https://yoursite.com"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError(null);
                if (presetRun.error) presetRun.clearError();
              }}
              required
              autoFocus
            />
            <Button
              variant="primary"
              size="lg"
              type="submit"
              loading={submitting}
              icon={!submitting ? <Zap size={16} /> : undefined}
              disabled={noProbes || demoLoading || presetRun.busy}
            >
              Test site
            </Button>
          </div>

          {eu50 ? (
            <div className="preset-row">
              <PresetButton
                preset={eu50}
                busy={presetRun.busy}
                disabled={submitting || demoLoading}
                onClick={() => void runPreset()}
              />
              <span className="preset-hint">
                {eu50.visitors} real Chrome sessions from the {eu50.region.toUpperCase()} probe · {presetHint(eu50)}
              </span>
            </div>
          ) : null}

          {presetRun.busy ? (
            <PresetProgress
              message={presetRun.message}
              elapsedSeconds={presetRun.elapsedSeconds}
              warmupSeconds={eu50?.warmupSeconds ?? 75}
              onCancel={presetRun.cancel}
            />
          ) : null}

          <div className="quick-pills" aria-label="Automatic test configuration">
            <span className="quick-pill">
              <Sparkle size={13} /> {quickVisitors} real Chromium browsers (desktop + Slow-4G mobile)
            </span>
            <span className="quick-pill">
              <Check size={13} /> ~{quickSeconds}s instant run
            </span>
            <span className="quick-pill">
              <Check size={13} /> Zero DNS or config setup
            </span>
          </div>

          {noProbes ? (
            <div className="submit-errors">
              <Alert tone="warn" title="No probes online">
                There are no browser probes connected right now. Try again in a minute.
              </Alert>
            </div>
          ) : null}

          {shownError ? (
            <div className="submit-errors">
              <Alert tone="error" title="Couldn't start the test">
                {shownError}
              </Alert>
            </div>
          ) : null}

          <div className="quick-demo-bar">
            <span>No URL handy right now?</span>
            <Button
              variant="secondary"
              size="sm"
              loading={demoLoading}
              disabled={submitting || noProbes || presetRun.busy}
              icon={!demoLoading ? <Play size={14} /> : undefined}
              onClick={() => void runDemo()}
            >
              Test the built-in demo site
            </Button>
          </div>
        </Card>

        <p className="safety-line">
          <Shield size={13} /> Only test sites you own or are authorized to test. LoadParty automatically caps every
          run and aborts immediately if a target starts returning errors.
        </p>
      </form>

      <aside className="panel-aside">
        <Card className="aside-card">
          <h3 className="aside-title">What you&apos;ll get automatically</h3>
          <ul className="aside-list">
            <li>
              <Check size={14} /> Launch verdict + concurrency curve
            </li>
            <li>
              <Check size={14} /> p50 / p95 / p99 response latency
            </li>
            <li>
              <Check size={14} /> Core Web Vitals under load (LCP, CLS, TBT)
            </li>
            <li>
              <Check size={14} /> Broken API endpoints &amp; JS errors
            </li>
            <li>
              <Check size={14} /> Prioritized fixes + copy-paste AI prompts
            </li>
          </ul>
        </Card>
      </aside>
    </div>
  );
}
