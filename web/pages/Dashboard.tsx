import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { DomainPublic } from '@core/types';
import { Globe, Key, LogOut, Shield, Zap } from '../components/Icons';
import { Wordmark } from '../components/Logo';
import { useToast } from '../components/Toast';
import { Button, LoadingBlock } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { safeDestination, takeReturn } from '../lib/review';
import { Link, useRouter } from '../lib/router';
import { useMeta } from '../lib/useMeta';
import Domains from './dashboard/Domains';
import NewTest from './dashboard/NewTest';
import Runs from './dashboard/Runs';
import Tokens from './dashboard/Tokens';

export type Tab = 'new' | 'runs' | 'domains' | 'tokens';

function parseTab(path: string): Tab {
  const params = new URLSearchParams(path.split('?')[1] ?? '');
  const t = params.get('tab');
  if (t === 'runs' || t === 'domains' || t === 'tokens') return t;
  return 'new';
}

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'new', label: 'New test', icon: <Zap size={15} /> },
  { id: 'runs', label: 'Runs', icon: <Globe size={15} /> },
  { id: 'domains', label: 'Domains', icon: <Shield size={15} /> },
  { id: 'tokens', label: 'API tokens', icon: <Key size={15} /> },
];

export default function Dashboard() {
  const { user, usage, loading: authLoading, logout, refresh: refreshAuth } = useAuth();
  const { navigate, replace, path } = useRouter();
  const { meta, error: settingsError, reload } = useMeta();
  const { toast } = useToast();
  const [domainPrefill, setDomainPrefill] = useState('');
  const [domains, setDomains] = useState<DomainPublic[]>([]);
  const [domainsLoading, setDomainsLoading] = useState(true);

  const tab = parseTab(path);
  const selectTab = (t: Tab) => navigate(`/app?tab=${t}`);

  const refreshDomains = useCallback(async () => {
    setDomainsLoading(true);
    try {
      const res = await api.domains();
      setDomains(res.domains);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load domains', 'error');
    } finally {
      setDomainsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (user) void refreshDomains();
  }, [user, refreshDomains]);

  // Auth gate: redirect logged-out visitors using replace so Back does not loop.
  useEffect(() => {
    if (authLoading) return;
    if (!user) { replace('/login?next=' + encodeURIComponent(safeDestination(path))); return; }
    const resume = takeReturn();
    if (resume && resume !== path) replace(resume);
    else if (safeDestination(path) !== path) replace(safeDestination(path));
  }, [authLoading, user, replace, path]);

  if (authLoading || !user) {
    return (
      <div className="page page-app">
        <div className="app-loading">
          <LoadingBlock label="Loading your workspace…" />
        </div>
      </div>
    );
  }

  const plan = meta?.plans.find(p => p.name === user.plan);
  if (!meta || !plan) return <main className="app-main">
    {settingsError || (meta ? 'Unknown account limits.' : 'Checking service settings…')}
    <Button onClick={() => void reload()}>Retry</Button>
    <Button to="/">Home</Button>
    <Button onClick={() => void logout()}>Sign out</Button>
  </main>;
  const visibleTabs = TABS;

  return (
    <div className="page page-app">
      <header className="app-header">
        <div className="app-header-in">
          <Link to="/" className="brand" aria-label="LoadParty home">
            <Wordmark compact />
          </Link>
          <nav className="app-nav" aria-label="Dashboard">
            {visibleTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`app-nav-item${tab === t.id ? ' active' : ''}`}
                aria-current={tab === t.id ? 'page' : undefined}
                onClick={() => selectTab(t.id)}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
            <Link to="/pricing" className="app-nav-item app-nav-link">
              Capabilities
            </Link>
          </nav>
          <div className="app-user">
            <span className="app-user-name">{user.name || user.email}</span>
            <Button variant="ghost" size="sm" icon={<LogOut size={15} />} onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
        <div className="usage-strip">
          <div className="usage-strip-in">
            <span className="usage-plan">
              <span className={`plan-dot plan-dot-${plan.name}`} />
              {plan.label} plan
            </span>
            <span className="usage-meta">
              {usage ? (
                <>
                  <b>{usage.testsThisMonth}</b> / {usage.testsLimit} tests this month
                </>
              ) : (
                'Loading usage…'
              )}
            </span>
            <span className="usage-safety">
              <Shield size={13} /> Only test sites you own or are authorized to test
            </span>
          </div>
        </div>
      </header>

      <main className="app-main">
        {tab === 'new' ? (
          <NewTest
            meta={meta}
            domains={domains}
            key={user.id}
            userId={user.id}
            onVerify={(origin) => { setDomainPrefill(origin); selectTab('domains'); }}
            reload={reload}
            refreshAuth={async () => { await refreshAuth(); }}
            plan={plan}
          />
        ) : null}
        {tab === 'runs' ? <Runs key={path} canPublish={!meta.auth.privateMode} refreshAuth={async () => { await refreshAuth(); }} /> : null}
        {tab === 'domains' ? (
          <Domains
            domains={domains}
            loading={domainsLoading}
            refreshDomains={refreshDomains}
            prefill={domainPrefill}
            onPrefillConsumed={() => setDomainPrefill('')}
          />
        ) : null}
        {tab === 'tokens' ? <Tokens /> : null}
      </main>
    </div>
  );
}
