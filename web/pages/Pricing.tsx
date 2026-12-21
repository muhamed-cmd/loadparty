import { useState } from 'react';
import type { PlanLimits, PlanName } from '@core/types';
import { ArrowRight, Check, GitHub } from '../components/Icons';
import { MarketingHeader, SiteFooter } from '../components/MarketingHeader';
import { useToast } from '../components/Toast';
import { Button, Card, Pill } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { GITHUB_REPO, LAUNCH_PACK } from '../lib/constants';
import { planList } from '../lib/plans';
import { useMeta } from '../lib/useMeta';

export default function Pricing() {
  const { meta } = useMeta();
  const { user, refresh } = useAuth();
  const { toast } = useToast();
  const [switching, setSwitching] = useState<PlanName | null>(null);

  const plans = planList(meta);
  const canSwitchDevPlan = (meta?.auth.devAuth ?? false) && !(meta?.auth.privateMode ?? false);

  async function switchPlan(plan: PlanName) {
    setSwitching(plan);
    try {
      await api.patchPlan(plan);
      await refresh();
      toast(`Switched to the ${plans.find((p) => p.name === plan)?.label ?? plan} plan (dev mode).`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to switch plan', 'error');
    } finally {
      setSwitching(null);
    }
  }

  const ctaHref = user ? '/app' : '/login?next=/app';

  return (
    <div className="page page-landing">
      <MarketingHeader />
      <main>
        <section className="section pricing-hero">
          <div className="section-head">
            <p className="section-kicker">Pricing</p>
            <h1 className="pricing-title">Start free. Pay when you're about to launch.</h1>
            <p className="section-sub">
              The free tier is genuinely useful. Paid tiers add Crowd IPs, hybrid scale, history and
              the Launch Pack for a one-off hero run.
            </p>
          </div>
          <div className="pricing-cta-row">
            <Button to={ctaHref} variant="primary" size="lg" icon={<ArrowRight size={16} />}>
              {user ? 'Go to dashboard' : 'Sign in to start'}
            </Button>
            <Button
              href={GITHUB_REPO}
              target="_blank"
              rel="noopener noreferrer"
              variant="ghost"
              size="lg"
              icon={<GitHub size={16} />}
            >
              Self-host for free
            </Button>
          </div>
        </section>

        <section className="section">
          <div className="pricing-grid">
            {plans.map((p) => (
              <PlanCard
                key={p.name}
                plan={p}
                featured={p.name === 'pro'}
                user={user?.plan}
                devAuth={canSwitchDevPlan}
                switching={switching}
                onSwitch={switchPlan}
                ctaHref={ctaHref}
              />
            ))}
            <Card className="plan-card plan-launchpack">
              <Pill tone="amber" className="plan-pop">
                One-off
              </Pill>
              <h3>{LAUNCH_PACK.name}</h3>
              <div className="plan-price">{LAUNCH_PACK.priceLabel}</div>
              <p className="plan-blurb">{LAUNCH_PACK.blurb}</p>
              <ul className="plan-list">
                <li>
                  <Check size={14} /> One 40-IPv4 Crowd hero run
                </li>
                <li>
                  <Check size={14} /> Private report + AI fix prompts
                </li>
                <li>
                  <Check size={14} /> One re-test after you fix
                </li>
              </ul>
              <Button to={ctaHref} variant="secondary" size="md" block>
                Buy Launch Pack
              </Button>
            </Card>
          </div>
          <p className="pricing-honest-note">
            Hosted billing isn't wired up in this build — no card is charged.
            {canSwitchDevPlan ? ' When local dev auth is on, use the "Switch" buttons to try a plan.' : ''} The
            open-source path (Apache-2.0) is free forever.
          </p>
        </section>

        <section className="section section-alt">
          <div className="section-head">
            <p className="section-kicker">Compare</p>
            <h2>What each plan unlocks</h2>
          </div>
          <div className="table-wrap">
            <table className="compare-table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Free</th>
                  <th>Founder</th>
                  <th>Agency</th>
                  <th>Launch Pack</th>
                </tr>
              </thead>
              <tbody>
                <CompareRow label="Visitors per test" values={['40', '500', '1,000', '40 Crowd']} />
                <CompareRow label="Tests per month" values={['3', '50', '200', '1']} />
                <CompareRow label="Regions" values={['2', '4', '6', '—']} />
                <CompareRow label="Crowd IP mode" values={['—', '✓', '✓', '✓']} />
                <CompareRow label="Scale (hybrid) tests" values={['—', '✓', '✓', '✓']} />
                <CompareRow label="Report retention" values={['30d', '365d', '730d', '—']} />
                <CompareRow label="Price" values={['$0', '$19/mo', '$79/mo', '$19 once']} />
              </tbody>
            </table>
          </div>
        </section>

        <section className="section">
          <div className="section-head">
            <p className="section-kicker">FAQ</p>
            <h2>Pricing questions</h2>
          </div>
          <div className="faq">
            <details className="faq-item">
              <summary>
                <span>Is billing actually connected?</span>
                <span className="faq-chevron">+</span>
              </summary>
              <p>
                Not in this build. No card is charged and nothing is collected. If local dev auth is enabled, the
                "Switch to…" buttons change your plan locally so you can try the limits. Real billing is a later
                milestone.
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>What's in the free tier?</span>
                <span className="faq-chevron">+</span>
              </summary>
              <p>
                3 launch tests a month — 40 real visitors from probe IPs across up to 2 regions — plus the full report,
                verification and public share. It's enough to know if your site survives launch day.
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>Can I self-host instead of paying?</span>
                <span className="faq-chevron">+</span>
              </summary>
              <p>
                Yes. The CLI, probe agent, browser + HTTP engine, report engine and self-host orchestrator are
                Apache-2.0. You bring your own cloud and IPs. The hosted plans sell the managed fleet, Crowd IPs,
                scheduling, history and abuse controls.
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>What is the Launch Pack?</span>
                <span className="faq-chevron">+</span>
              </summary>
              <p>
                A one-off impulse buy before a Product Hunt or Hacker News launch: one 40-IPv4 Crowd run (or 100–200
                hybrid visitors), a private report with copy-paste AI fix prompts, and one re-test after you fix.
                Cheaper than a month of loader.io.
              </p>
            </details>
          </div>
        </section>

        <section className="section">
          <div className="cta-band">
            <div>
              <h2>Find your breaking point before launch day.</h2>
              <p>Open source and self-hostable — or a hosted launch test in about three minutes.</p>
            </div>
            <div className="cta-band-actions">
              <Button to={ctaHref} variant="light" size="lg" icon={<ArrowRight size={16} />}>
                {user ? 'Open dashboard' : 'Start free'}
              </Button>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

function PlanCard({
  plan,
  featured,
  user,
  devAuth,
  switching,
  onSwitch,
  ctaHref,
}: {
  plan: PlanLimits;
  featured: boolean;
  user?: string;
  devAuth: boolean;
  switching: PlanName | null;
  onSwitch: (p: PlanName) => void;
  ctaHref: string;
}) {
  const isCurrent = user === plan.name;
  const paid = plan.priceMonthly > 0;
  return (
    <Card className={`plan-card ${featured ? 'plan-featured' : ''}`}>
      {featured ? (
        <Pill tone="indigo" className="plan-pop">
          Most popular
        </Pill>
      ) : null}
      {isCurrent ? (
        <Pill tone="green" className="plan-pop">
          Current plan
        </Pill>
      ) : null}
      <h3>{plan.label}</h3>
      <div className="plan-price">{plan.priceLabel}</div>
      <p className="plan-blurb">{plan.blurb}</p>
      <ul className="plan-list">
        <li>
          <Check size={14} /> {plan.maxVisitors} visitors / test
        </li>
        <li>
          <Check size={14} /> {plan.maxTestsPerMonth} tests / month
        </li>
        <li>
          <Check size={14} /> {plan.maxRegions} regions
        </li>
        <li>
          {plan.allowCrowd ? <Check size={14} /> : <span className="plan-x">—</span>} Crowd IP mode
        </li>
        <li>
          {plan.allowScale ? <Check size={14} /> : <span className="plan-x">—</span>} Scale (hybrid) tests
        </li>
        <li>
          {plan.allowCustomIpMode ? <Check size={14} /> : <span className="plan-x">—</span>} Custom IP / BYOP
        </li>
      </ul>
      {devAuth && paid && !isCurrent ? (
        <Button
          variant={featured ? 'primary' : 'secondary'}
          size="md"
          block
          loading={switching === plan.name}
          onClick={() => onSwitch(plan.name)}
        >
          Switch to {plan.label} (dev)
        </Button>
      ) : devAuth && !paid && !isCurrent ? (
        <Button variant="secondary" size="md" block onClick={() => onSwitch(plan.name)} loading={switching === plan.name}>
          Switch to Free (dev)
        </Button>
      ) : isCurrent ? (
        <Button variant="secondary" size="md" block disabled>
          Your plan
        </Button>
      ) : (
        <Button to={ctaHref} variant={featured ? 'primary' : 'secondary'} size="md" block>
          {paid ? 'Choose ' + plan.label : 'Start free'}
        </Button>
      )}
    </Card>
  );
}

function CompareRow({ label, values }: { label: string; values: string[] }) {
  return (
    <tr>
      <td className="name">{label}</td>
      {values.map((v, i) => (
        <td key={i} className={v === '✓' ? 'ok' : v === '—' ? 'off' : ''}>
          {v}
        </td>
      ))}
    </tr>
  );
}
