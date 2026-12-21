import { useMemo, useState, type FormEvent } from 'react';
import type { CreateTestInput, DomainPublic, MetaResponse, PlanLimits, ProfileName, Visibility } from '@core/types';
import { AlertTriangle, Check, ChevronDown, Globe, Lock, Shield, Users, Zap } from '../../components/Icons';
import { useToast } from '../../components/Toast';
import { Alert, Button, Card, Field, Pill, Select, TextInput } from '../../components/ui';
import VerifyInstructions from '../../components/VerifyInstructions';
import { ApiError, api } from '../../lib/api';
import { hostnameOf, isPreviewHost, normalizeUrl } from '../../lib/format';
import { Link, useRouter } from '../../lib/router';

const PROFILE_DEFAULTS: Record<
  ProfileName,
  { visitors: number; rampSeconds: number; holdSeconds: number; downSeconds: number }
> = {
  launch: { visitors: 40, rampSeconds: 30, holdSeconds: 120, downSeconds: 15 },
  crowd: { visitors: 40, rampSeconds: 30, holdSeconds: 60, downSeconds: 15 },
  scale: { visitors: 200, rampSeconds: 60, holdSeconds: 180, downSeconds: 30 },
};

const MOBILE_OPTIONS = [
  { label: '0%', value: 0 },
  { label: '20%', value: 0.2 },
  { label: '30%', value: 0.3 },
  { label: '50%', value: 0.5 },
];

function runtimeLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `~${s}s`;
  return `~${m}m${s ? ` ${s}s` : ''}`;
}

function parseOptionalInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

export default function NewTest({
  meta,
  domains,
  refreshDomains,
  refreshAuth,
  plan,
}: {
  meta: MetaResponse | null;
  domains: DomainPublic[];
  refreshDomains: () => Promise<void>;
  refreshAuth?: () => Promise<void>;
  plan: PlanLimits;
}) {
  const { navigate } = useRouter();
  const { toast } = useToast();

  const [url, setUrl] = useState('');
  const [profile, setProfile] = useState<ProfileName>('launch');
  const [visitors, setVisitors] = useState('40');
  const [holdSeconds, setHoldSeconds] = useState('120');
  const [rampSeconds, setRampSeconds] = useState('30');
  const [regions, setRegions] = useState<string[]>([]);
  const [mobileShare, setMobileShare] = useState(0.3);
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [label, setLabel] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<
    'unverified' | 'limits' | 'noprobes' | 'active' | 'rate' | 'generic' | null
  >(null);
  const [addedDomain, setAddedDomain] = useState<DomainPublic | null>(null);
  const [addingDomain, setAddingDomain] = useState(false);

  const hostname = useMemo(() => (url.trim() ? hostnameOf(url) : ''), [url]);
  const domain =
    domains.find((d) => d.hostname === hostname) ?? (addedDomain?.hostname === hostname ? addedDomain : null);
  const isSandbox = !!hostname && !domain?.verified && isPreviewHost(hostname);
  const isUnverified = !!hostname && !domain?.verified && !isSandbox;

  const regionsList = meta?.regions ?? [];
  const noProbes = regionsList.length === 0;

  const profileLocked = (p: ProfileName) =>
    p === 'crowd' ? !plan.allowCrowd : p === 'scale' ? !plan.allowScale : false;

  function selectProfile(p: ProfileName) {
    if (profileLocked(p)) return;
    const d = PROFILE_DEFAULTS[p];
    setProfile(p);
    setVisitors(String(d.visitors));
    setHoldSeconds(String(d.holdSeconds));
    setRampSeconds(String(d.rampSeconds));
    setError(null);
    setErrorKind(null);
  }

  function toggleRegion(r: string) {
    setRegions((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]));
  }

  const estSeconds =
    Math.max(0, parseOptionalInt(rampSeconds) ?? 0) +
    Math.max(0, parseOptionalInt(holdSeconds) ?? 0) +
    PROFILE_DEFAULTS[profile].downSeconds;

  async function addDomain() {
    setAddingDomain(true);
    try {
      let payload: { url?: string; hostname?: string };
      try {
        payload = { url: normalizeUrl(url) };
      } catch {
        payload = { hostname };
      }
      const res = await api.createDomain(payload);
      setAddedDomain(res.domain);
      await refreshDomains();
      toast('Domain added — now verify ownership.', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to add domain', 'error');
    } finally {
      setAddingDomain(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setErrorKind(null);

    let target: string;
    try {
      target = normalizeUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Enter a valid URL');
      setErrorKind('generic');
      return;
    }

    if (noProbes) {
      setError('No probes are online right now — try again in a minute.');
      setErrorKind('noprobes');
      return;
    }

    const effectiveRegions =
      regions.length > 0
        ? regions
        : regionsList.slice(0, Math.max(1, Math.min(1, plan.maxRegions))).map((r) => r.region);

    const body: CreateTestInput = {
      url: target,
      profile,
      visitors: parseOptionalInt(visitors),
      holdSeconds: parseOptionalInt(holdSeconds),
      rampSeconds: parseOptionalInt(rampSeconds),
      regions: effectiveRegions,
      mobileShare,
      visibility: isSandbox ? 'private' : visibility,
      label: label.trim() || undefined,
    };

    setSubmitting(true);
    try {
      const res = await api.createTest(body);
      void refreshAuth?.();
      navigate(`/app/runs/${res.run.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start the test';
      setError(msg);
      if (err instanceof ApiError) {
        if (err.isConflict) setErrorKind('active');
        else if (err.isRateLimited) setErrorKind('rate');
        else if (err.status === 503) setErrorKind('noprobes');
        else if (/verif|unverified/i.test(msg)) setErrorKind('unverified');
        else if (/limit|plan|upgrade|founder/i.test(msg)) setErrorKind('limits');
        else setErrorKind('generic');
      } else {
        setErrorKind('generic');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="panel-grid">
      <form className="panel-main" onSubmit={onSubmit} noValidate>
        <Card className="panel-card">
          <h1 className="panel-title">Run a launch test</h1>
          <p className="panel-sub">Point it at a site you own, pick a profile, hit go.</p>

          <Field label="Site URL" htmlFor="test-url" required>
            <TextInput
              id="test-url"
              type="text"
              inputMode="url"
              placeholder="https://yoursite.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
              autoFocus
            />
          </Field>

          {hostname ? (
            domain?.verified ? (
              <div className="domain-status domain-ok">
                <Check size={15} /> <b>{hostname}</b> is a verified domain.
              </div>
            ) : isSandbox ? (
              <div className="verify-inline">
                <Alert tone="info" title={`Sandbox run for ${hostname}`}>
                  This looks like a preview host (Vercel, Netlify, Cloud Run, Lovable…). Unverified previews
                  run a private sandbox test: <b>5 visitors, 1 region, 30 seconds</b>. Verify the domain to
                  unlock a normal test.
                </Alert>
                {domain ? (
                  <VerifyInstructions
                    domain={domain}
                    onVerified={(d) => {
                      setAddedDomain(d);
                      void refreshDomains();
                    }}
                  />
                ) : null}
              </div>
            ) : domain ? (
              <div className="verify-inline">
                <Alert tone="warn" title={`${hostname} isn't verified yet`}>
                  Add a record below, then check verification to unlock a full test.
                </Alert>
                <VerifyInstructions
                  domain={domain}
                  onVerified={(d) => {
                    setAddedDomain(d);
                    void refreshDomains();
                  }}
                />
              </div>
            ) : (
              <div className="verify-inline">
                <Alert tone="warn" title={`Verify ${hostname} to run a full test`}>
                  Unverified custom domains can't be load-tested (that's how we stay safe). Add it and verify
                  with one DNS record, meta tag or well-known file.
                </Alert>
                <Button variant="primary" size="md" loading={addingDomain} onClick={() => void addDomain()}>
                  Add & verify {hostname}
                </Button>
              </div>
            )
          ) : null}
        </Card>

        <Card className="panel-card">
          <h2 className="panel-section-title">Profile</h2>
          <div className="profile-cards">
            <button
              type="button"
              className={`profile-card${profile === 'launch' ? ' active' : ''}`}
              onClick={() => selectProfile('launch')}
            >
              <span className="profile-icon">
                <Users size={18} />
              </span>
              <span className="profile-name">Launch</span>
              <span className="profile-desc">40 real browsers · 2–3 min</span>
              <span className="profile-badge">Free</span>
            </button>
            <button
              type="button"
              className={`profile-card${profile === 'crowd' ? ' active' : ''}${profileLocked('crowd') ? ' locked' : ''}`}
              onClick={() => selectProfile('crowd')}
              disabled={profileLocked('crowd')}
            >
              <span className="profile-icon">
                <Zap size={18} />
              </span>
              <span className="profile-name">Crowd</span>
              <span className="profile-desc">40 unique IPv4s · Crowd pool</span>
              <span className="profile-badge">
                {plan.allowCrowd ? (
                  'Founder'
                ) : (
                  <>
                    <Lock size={12} /> Locked
                  </>
                )}
              </span>
            </button>
            <button
              type="button"
              className={`profile-card${profile === 'scale' ? ' active' : ''}${profileLocked('scale') ? ' locked' : ''}`}
              onClick={() => selectProfile('scale')}
              disabled={profileLocked('scale')}
            >
              <span className="profile-icon">
                <Globe size={18} />
              </span>
              <span className="profile-name">Scale</span>
              <span className="profile-desc">100–500 hybrid · browser + HTTP</span>
              <span className="profile-badge">
                {plan.allowScale ? (
                  'Founder'
                ) : (
                  <>
                    <Lock size={12} /> Locked
                  </>
                )}
              </span>
            </button>
          </div>
          {(profileLocked('crowd') || profileLocked('scale')) && plan.name === 'free' ? (
            <p className="upgrade-hint">
              <Lock size={13} /> Crowd and Scale need the Founder plan. <Link to="/pricing">See pricing →</Link>
            </p>
          ) : null}
        </Card>

        <Card className="panel-card">
          <h2 className="panel-section-title">Load settings</h2>
          <div className="field-grid">
            <Field label="Visitors" htmlFor="visitors" hint={`Up to ${plan.maxVisitors} on ${plan.label}`}>
              <TextInput
                id="visitors"
                type="number"
                min={1}
                max={plan.maxVisitors}
                value={visitors}
                onChange={(e) => setVisitors(e.target.value)}
              />
            </Field>
            <Field label="Hold (seconds)" htmlFor="hold" hint={`Up to ${plan.maxHoldSeconds}s on ${plan.label}`}>
              <TextInput
                id="hold"
                type="number"
                min={5}
                max={plan.maxHoldSeconds}
                value={holdSeconds}
                onChange={(e) => setHoldSeconds(e.target.value)}
              />
            </Field>
            <Field label="Mobile share" htmlFor="mobile">
              <Select id="mobile" value={mobileShare} onChange={(e) => setMobileShare(Number(e.target.value))}>
                {MOBILE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Visibility"
              htmlFor="visibility"
              hint={isSandbox ? 'Sandbox runs are always private.' : 'Public reports get a share link.'}
            >
              <Select
                id="visibility"
                value={isSandbox ? 'private' : visibility}
                onChange={(e) => setVisibility(e.target.value as Visibility)}
                disabled={isSandbox}
              >
                <option value="private">Private</option>
                <option value="public">Public</option>
              </Select>
            </Field>
          </div>

          <button
            type="button"
            className="advanced-toggle"
            onClick={() => setAdvanced((v) => !v)}
            aria-expanded={advanced}
          >
            <ChevronDown size={14} className={advanced ? 'rotate-180' : ''} /> Advanced
          </button>

          {advanced ? (
            <div className="field-grid advanced-fields">
              <Field label="Ramp (seconds)" htmlFor="ramp" hint={`Up to ${plan.maxRampSeconds}s on ${plan.label}`}>
                <TextInput
                  id="ramp"
                  type="number"
                  min={0}
                  max={plan.maxRampSeconds}
                  value={rampSeconds}
                  onChange={(e) => setRampSeconds(e.target.value)}
                />
              </Field>
              <Field label="Label" htmlFor="label" hint="Optional — helps you tell runs apart.">
                <TextInput
                  id="label"
                  type="text"
                  placeholder="Pre-launch check"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </Field>
            </div>
          ) : null}
        </Card>

        <Card className="panel-card">
          <h2 className="panel-section-title">
            Regions{' '}
            <span className="req-hint">
              {regions.length > 0 ? `(${regions.length} selected)` : regionsList[0] ? `(defaults to ${regionsList[0].region})` : ''}
            </span>
          </h2>
          {noProbes ? (
            <Alert tone="warn" title="No probes online">
              There are no probes connected right now, so tests can't start. Check back in a minute.
            </Alert>
          ) : (
            <div className="region-chips">
              {regionsList.map((r) => (
                <button
                  key={r.region}
                  type="button"
                  className={`region-chip${regions.includes(r.region) ? ' active' : ''}`}
                  onClick={() => toggleRegion(r.region)}
                  aria-pressed={regions.includes(r.region)}
                >
                  {regions.includes(r.region) ? <Check size={13} /> : null}
                  {r.region}
                  <span className="region-probes">
                    {r.probes} probe{r.probes === 1 ? '' : 's'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Card>

        {error ? (
          <div className="submit-errors">
            <Alert tone={errorKind === 'unverified' ? 'warn' : 'error'} title="Couldn't start the test">
              {error}
            </Alert>
            {errorKind === 'unverified' && isUnverified && !domain && hostname ? (
              <div className="verify-inline">
                <Button variant="primary" size="md" loading={addingDomain} onClick={() => void addDomain()}>
                  Add & verify {hostname}
                </Button>
              </div>
            ) : null}
            {errorKind === 'limits' ? (
              <p className="upgrade-hint">
                <Link to="/pricing">Upgrade your plan →</Link>
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="submit-row">
          <Button
            variant="primary"
            size="lg"
            type="submit"
            loading={submitting}
            icon={!submitting ? <Zap size={16} /> : undefined}
            disabled={noProbes}
          >
            Start launch test
          </Button>
          <span className="est-runtime">
            <span className="est-label">Estimated runtime</span> {runtimeLabel(estSeconds)}
          </span>
        </div>
        <p className="safety-line">
          <Shield size={13} /> Only test sites you own or are authorized to test. LoadParty verifies ownership and
          caps every run.
        </p>
      </form>

      <aside className="panel-aside">
        <Card className="aside-card">
          <h3 className="aside-title">What you'll get</h3>
          <ul className="aside-list">
            <li>
              <Check size={14} /> Verdict + concurrency curve
            </li>
            <li>
              <Check size={14} /> p50/p95/p99 latency
            </li>
            <li>
              <Check size={14} /> Error breakdown + sources
            </li>
            <li>
              <Check size={14} /> Core Web Vitals under load
            </li>
            <li>
              <Check size={14} /> Fixes + AI copy-paste prompts
            </li>
          </ul>
        </Card>
        <Card className="aside-card">
          <h3 className="aside-title">This run</h3>
          <div className="aside-meta">
            <div>
              <span>Profile</span>
              <Pill tone={profile === 'launch' ? 'green' : 'indigo'}>{profile}</Pill>
            </div>
            <div>
              <span>Visitors</span>
              <b>{parseOptionalInt(visitors) ?? 0}</b>
            </div>
            <div>
              <span>Regions</span>
              <b>{regions.length > 0 ? regions.join(', ') : regionsList[0]?.region ?? '—'}</b>
            </div>
            <div>
              <span>Mobile</span>
              <b>{Math.round(mobileShare * 100)}%</b>
            </div>
            <div>
              <span>Report</span>
              <b>{isSandbox ? 'Private (sandbox)' : visibility}</b>
            </div>
          </div>
          <p className="aside-note">
            <AlertTriangle size={13} /> Numbers are capped to your {plan.label} plan limits.
          </p>
        </Card>
      </aside>
    </div>
  );
}
