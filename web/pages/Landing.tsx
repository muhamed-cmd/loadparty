import { useState } from 'react';
import { ArrowRight, Check, Globe, Play, Shield, Trend } from '../components/Icons';
import { MarketingHeader, SiteFooter } from '../components/MarketingHeader';
import { Alert, Button, Card } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMeta } from '../lib/useMeta';
import { useRouter } from '../lib/router';

export default function Landing() {
  const { meta, error, reload } = useMeta();
  const { user, loading } = useAuth();
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function demo() {
    setBusy(true);
    setFailure('');
    try {
      const res = await api.createDemo();
      navigate('/app/runs/' + encodeURIComponent(res.run.id));
    } catch (e) { setFailure(e instanceof Error ? e.message : 'Demo unavailable.'); }
    finally { setBusy(false); }
  }
  const quick = meta?.quickTest;
  const count = Math.min(quick?.visitors ?? 0, quick?.capacity ?? 0);
  const login = !!(meta?.auth.devAuth || meta?.auth.github);
  const active = !!quick?.enabled && !!count && !!quick?.region;
  return <div className="page page-landing">
    <MarketingHeader/>
    <main>
      <section className="hero"><div className="hero-in">
        <div className="hero-copy">
          <p className="eyebrow"><Globe size={14}/> Open-source browser load testing</p>
          <h1 className="hero-title">Find out where your site slows down.</h1>
          <p className="hero-sub">See how your page handles a burst of synthetic visitors. Check slow responses, mobile rendering and failed requests in one report.</p>
          {error ? <Alert tone="warn">{error} <Button size="sm" onClick={() => void reload()}>Retry</Button></Alert> :
            !meta || loading ? <p role="status">Checking capacity…</p> : <>
              <div className="hero-ctas">
                {(user || login) && <Button variant="primary" size="lg" to={user ? '/app' : '/login?next=/app'} icon={<ArrowRight size={16}/>}>
                  {user ? 'Open workspace' : 'Sign in to review a test'}</Button>}
                {meta.demo.enabled && (!meta.auth.privateMode || user) &&
                  <Button size="lg" icon={<Play size={15}/>} loading={busy} onClick={() => void demo()}>Start demo · {meta.demo.visitors} visitors</Button>}
              </div>
              {failure && <Alert tone="error">{failure}</Alert>}
              <p className="trust-row">{active ? <span><Check size={14}/> Quick tests request up to {count} visitors in {quick!.region!.toUpperCase()}, subject to your account limit.</span> : <span>No quick-test capacity right now.</span>}</p>
              <p className="field-hint">{quick?.requireDomainVerification ? 'Verify your origin before testing.' : 'Only test pages you control.'} The demo uses a built-in site.</p>
            </>}
        </div>
        <div className="hero-visual">
          <a className="preview-frame" href="/sample" aria-label="View a sample report">
            <div className="chrome-bar"><span className="chrome-dots"><i/><i/><i/></span><span className="chrome-url">Illustrative load test</span></div>
            <div className="preview-stage">
              <div className="report-fallback">
                <div className="rf-top"><span className="rf-verdict">EXAMPLE</span><span className="rf-meta">Synthetic trace</span></div>
                <h2 className="rf-h">When do requests start to slow down?</h2>
                <svg className="rf-chart" viewBox="0 0 300 90" aria-hidden="true">
                  {[10,30,50,70].map(y => <line key={y} x1={0} x2={300} y1={y} y2={y} stroke="#e5e8ef"/>)}
                  <path d="M0 78 L30 73 L60 65 L90 45 L120 20 L150 20 L180 20 L210 20 L240 30 L270 60 L300 78" stroke="#5141c7" strokeWidth="3" fill="none"/>
                  <path d="M0 75 L30 72 L60 73 L90 68 L120 63 L150 55 L180 34 L210 25 L240 39 L270 57 L300 62" stroke="#9e5700" strokeDasharray="5 3" strokeWidth="2" fill="none"/>
                </svg>
                <p className="field-hint">Illustration · load in purple, response time dashed</p>
                <span className="text-link">View the sample report <ArrowRight size={14}/></span>
              </div>
            </div>
          </a>
        </div>
      </div></section>
      <section className="section" id="how-it-works">
        <div className="section-head"><p className="section-kicker">How it works</p><h2>Review the conditions behind every result</h2></div>
        <div className="steps">
          <Card className="step"><Shield size={22}/><h3>Confirm the target</h3><p>Sign in, verify control where required and review the address before sending traffic.</p></Card>
          <Card className="step" ><Globe size={22}/><h3 id="ip-modes">Check the load</h3><p>Quick tests use one region. Chromium sessions may share IPs. The report shows the source evidence available for that run.</p></Card>
          <Card className="step"><Trend size={22}/><h3>Read the evidence</h3><p>Check delivered traffic, errors and latency. Repeat under the same conditions before drawing conclusions.</p></Card>
        </div>
      </section>
      <section className="section" id="safety">
        <div className="cta-band"><div><h2>Keep sensitive pages out of tests</h2>
          <p>Only test pages you have permission to load. Use public pages without private information, secrets or signed links. Reports can include screenshots and request details.</p>
        </div><div className="cta-band-actions"><Button variant="light" to="/pricing">View capabilities</Button></div></div>
      </section>
    </main>
    <SiteFooter/>
  </div>;
}
