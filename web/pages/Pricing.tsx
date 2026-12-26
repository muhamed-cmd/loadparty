import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { checkoutUrl } from '../lib/review';
import { MarketingHeader, SiteFooter } from '../components/MarketingHeader';
import { Alert, Button, Card } from '../components/ui';
import { useAuth } from '../lib/auth';
import { GITHUB_REPO } from '../lib/constants';
import { useMeta } from '../lib/useMeta';

export default function Pricing() {
  const { user, loading } = useAuth();
  const { meta, error, reload } = useMeta();
  const plan = meta?.plans.find(p => p.name === user?.plan);
  const quick = meta?.quickTest;
  const ready = quick?.enabled && quick.capacity && quick.region;
  return <div className="page page-landing">
    <MarketingHeader/>
    <main><section className="section pricing-hero">
      <div className="section-head">
        <p className="section-kicker">Access and limits</p>
        <h1 className="pricing-title">What you can run here</h1>
        <p className="section-sub">LoadParty is open source under Apache 2.0. There is no live checkout or subscription sale on this instance. Self-hosting can incur compute and network costs.</p>
      </div>
      {error ? <Alert tone="warn">{error} <Button size="sm" onClick={() => void reload()}>Retry</Button></Alert> :
        !meta || loading ? <p role="status">Loading capabilities…</p> :
        <>
        {user?.plan === 'free' && !loading && <SandboxPack key={user.id} />}
        <div className="steps">
          <Card><h2 className="card-title">Dashboard</h2>
            <p>{ready ? <>Quick tests request up to {Math.min(quick.visitors, quick.capacity!, plan?.maxVisitors ?? Infinity)} browser visitors in {quick.region!.toUpperCase()}. Capacity can change.</> : 'No quick-test capacity available.'}</p>
            <p>{quick?.requireDomainVerification && 'Origin verification required. '}{meta.demo.enabled ? 'Built-in demo enabled.' : 'Demo unavailable.'}</p>
            {(user || meta.auth.github || meta.auth.devAuth) && <Button variant="primary" to={user ? '/app' : '/login?next=/pricing'}>{user ? 'Open workspace' : 'Sign in for limits'}</Button>}
          </Card>
          <Card><h2 className="card-title">Hosted API</h2>
            {plan ? <><p>Current access · {plan.label}</p>
              <p>Account ceilings of {plan.maxVisitors} visitors and {plan.maxRegions} regions per test, subject to available probes.</p>
              <p>{plan.allowScale ? 'Hybrid mode available through the API.' : 'Browser mode only.'} {plan.allowCrowd && 'Crowd mode requires independently configured egress capacity.'}</p>
              <Button to="/app?tab=tokens">API tokens</Button></> :
              <p>Hosted API access requires a service account token. Your instance controls the available profiles, regions and limits.</p>}
          </Card>
          <Card><h2 className="card-title">Local CLI</h2>
            <p>Run locally on your own infrastructure. Bringing your own proxies is a local CLI option only.</p>
            <Button href={GITHUB_REPO + '#readme'}>View setup guide</Button>
          </Card>
        </div></>}
      </section></main>
    <SiteFooter/>
  </div>;
}

function SandboxPack() {
  const [balance, setBalance] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef('');
  useEffect(() => {
    let closed = false;
    api.billing().then(b => {
      if (!closed && b.sandbox === true && Number.isSafeInteger(b.credits) && b.credits >= 0) setBalance(b.credits);
    }).catch(() => { /* Disabled or unconfirmed sandbox stays hidden. */ });
    return () => { closed = true; };
  }, []);
  if (balance == null) return null;
  async function checkout() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      key.current ||= crypto.randomUUID();
      const session = await api.checkout(key.current);
      window.location.assign(checkoutUrl(session.url));
    } catch {
      setBusy(false);
      setError('Test checkout unavailable. Retry with the same request.');
    }
  }
  return <Card className="panel-card">
    <h2 className="card-title">Founder test pack · sandbox only</h2>
    <p>Retest credits available · <b>{balance}</b>. This simulation grants one extra free-tier run after your monthly allowance runs out. Use test payment details only. No live charge.</p>
    <Button loading={busy} onClick={() => void checkout()}>Open test checkout</Button>
    {error && <Alert tone="error">{error}</Alert>}
  </Card>;
}
