import { useState, type FormEvent } from 'react';
import type { DomainPublic, MetaResponse, PlanLimits } from '@core/types';
import { Play, Shield, Zap } from '../../components/Icons';
import { Alert, Button, Card, Modal, TextInput } from '../../components/ui';
import { api } from '../../lib/api';
import { usePresetLaunch } from '../../lib/usePresetLaunch';
import { cleanTarget, needsVerification, reviewTarget, type Mode } from '../../lib/review';
import { useRouter } from '../../lib/router';

type Review = ReturnType<typeof reviewTarget>;

export default function NewTest({ meta, domains, plan, reload, refreshAuth, userId, onVerify }: {
  meta: MetaResponse;
  domains: DomainPublic[];
  plan: PlanLimits;
  reload: () => Promise<MetaResponse | null>;
  refreshAuth: () => Promise<void>;
  userId: string;
  onVerify: (origin: string) => void;
}) {
  const { navigate } = useRouter();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [origin, setOrigin] = useState('');
  const { pending, launch, cancel, check, error: intentError } = usePresetLaunch(userId, (id) => {
    void refreshAuth();
    navigate('/app/runs/' + encodeURIComponent(id));
  });
  const quick = meta.quickTest;
  const preset = quick?.presets?.find((p) => p.name === 'eu50');
  const ready = !!quick?.enabled && !!quick.region && (quick.capacity ?? 0) >= quick.visitors && quick.visitors <= plan.maxVisitors;
  const count = ready ? Math.min(quick!.visitors, plan.maxVisitors, quick!.capacity!) : 0;
  const verified = domains.filter((d) => d.verified);

  async function prepare(mode: Mode) {
    if (busy || pending) return;
    setError(null);
    setOrigin('');
    setBusy(true);
    try {
      const target = cleanTarget(url);
      if (needsVerification(target, meta) && !verified.some((d) => d.origin === target.origin)) {
        setOrigin(target.origin);
        return;
      }
      const fresh = await reload();
      if (fresh) setReview(reviewTarget(url, mode, fresh, plan, domains));
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to review this test.'); }
    finally { setBusy(false); }
  }

  function submit(e: FormEvent) { e.preventDefault(); void prepare('quick'); }
  async function runDemo() {
    setBusy(true);
    setError(null);
    try { const res = await api.createDemo(); navigate('/app/runs/' + encodeURIComponent(res.run.id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Demo unavailable.'); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel-grid">
      <div className="panel-main">
        <Card className="panel-card">
          <h1 className="panel-title">Run a launch test</h1>
          <p className="panel-sub">Review the load before sending synthetic Chromium sessions to a site you control.</p>
          {pending ? <Alert tone="info" title={pending.cancelling ? 'Waiting for stop confirmation' : 'Checking your test request'}>
            <div className="hero-ctas">
              <Button onClick={check}>Check status</Button>
              {!pending.cancelling && <Button variant="danger" onClick={cancel}>Cancel request</Button>}
              <Button to="/app?tab=runs">View runs</Button>
            </div>
          </Alert> : <>
            {quick?.requireDomainVerification && <div className="hero-ctas">
              {verified.map((d) => <Button key={d.id} size="sm" onClick={() => { setUrl(d.origin); setOrigin(''); setError(null); }}>{d.origin}</Button>)}
              <Button variant="ghost" size="sm" icon={<Shield size={15}/>} onClick={() => onVerify('')}>Verify an origin</Button>
            </div>}
            {ready ? <form onSubmit={submit} noValidate>
              <label htmlFor="test-url" className="field-label">Public page address</label>
              <div className="url-drop-row">
                <TextInput id="test-url" inputMode="url" autoComplete="off" placeholder="https://example.com/" value={url}
                  required disabled={busy} onChange={(e) => { setUrl(e.target.value); setOrigin(''); setError(null); }} />
                <Button type="submit" variant="primary" loading={busy} icon={<Zap size={16}/>}>Review test</Button>
              </div>
              <p className="field-hint">Up to {count} browser visitors · {quick!.region!.toUpperCase()} · private report</p>
              {preset?.available && preset.ready && preset.visitors <= plan.maxVisitors &&
                <Button data-testid="preset-eu50" disabled={busy} onClick={() => void prepare('eu50')}>Review {preset.visitors} visitors in {preset.region.toUpperCase()}</Button>}
            </form> : <Alert tone="warn" title="No test capacity available">
              <Button size="sm" onClick={() => void reload()}>Refresh capacity</Button>
            </Alert>}
            {origin && <Alert tone="info" title="Verify ownership first">
              <Button size="sm" onClick={() => onVerify(origin)}>Verify {origin}</Button>
            </Alert>}
            {meta.demo.enabled && <div className="quick-demo-bar">
              <span>Built-in demo · {meta.demo.visitors} synthetic visitors</span>
              <Button disabled={busy} icon={<Play size={14}/>} onClick={() => void runDemo()}>Start demo</Button>
            </div>}
          </>}
          {(error || intentError) && <Alert tone="warn">{error || intentError}</Alert>}
        </Card>
        <p className="safety-line"><Shield size={13}/> Use a public test page with no sensitive information. Browser captures, addresses and errors may appear in reports.</p>
      </div>
      <aside className="panel-aside">
        <Card className="aside-card">
          <h2 className="aside-title">What this test measures</h2>
          <p>Page loads, response times and errors from one region. Mobile devices are emulated. A browser session can share a source IP with other sessions.</p>
          <a className="text-link" href="/sample">View an illustrative report</a>
        </Card>
      </aside>
      <Modal open={!!review} title="Confirm this load test" onClose={() => setReview(null)} footer={<>
        <Button onClick={() => setReview(null)}>Go back</Button>
        <Button variant="primary" disabled={!review || !!pending} onClick={() => {
          if (!review) return;
          setReview(null);
          void launch(review.url, review.mode);
        }}>Start test</Button>
      </>}>
        {review && <div className="review-summary">
          <strong>{review.url}</strong>
          <p>{review.verified ? 'Verified origin' : 'Local development mode'} · {review.region.toUpperCase()} · {review.visitors} synthetic visitors</p>
          <p>Target mix of {review.mobile}% emulated mobile sessions. Source IPs may be shared. {review.seconds !== undefined && <>Ramp and hold take {review.seconds}s before final sessions finish.</>}</p>
          <p>{review.budget}. You can request a stop from the live view.</p>
          <p>One test against your allowance. Your provider may charge for infrastructure. Only proceed if you have permission to test this page.</p>
        </div>}
      </Modal>
    </div>
  );
}
