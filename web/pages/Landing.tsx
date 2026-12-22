import { useState, type FormEvent } from 'react';
import type { MetaResponse } from '@core/types';
import { api, isWarming } from '../lib/api';
import { usePresetLaunch } from '../lib/usePresetLaunch';
import { PresetButton, PresetProgress, findPreset } from '../components/PresetLaunch';
import { GITHUB_REPO, LAUNCH_PACK } from '../lib/constants';
import { normalizeUrl } from '../lib/format';
import { planList } from '../lib/plans';
import { useAuth } from '../lib/auth';
import { useRouter } from '../lib/router';
import { useMeta } from '../lib/useMeta';
import { MarketingHeader, SiteFooter } from '../components/MarketingHeader';
import { Button, Card, Pill, TextInput } from '../components/ui';
import { useToast } from '../components/Toast';
import {
  ArrowRight,
  Check,
  Cpu,
  Eye,
  GitHub,
  Globe,
  Key,
  Lock,
  Play,
  Server,
  Shield,
  Sparkle,
  Trend,
  Users,
  Zap,
} from '../components/Icons';

export default function Landing() {
  const { meta } = useMeta();
  const plans = planList(meta);
  const launchPack = LAUNCH_PACK;

  return (
    <div className="page page-landing">
      <MarketingHeader />
      <main>
        <Hero meta={meta} />
        <WhySection />
        <HowItWorks />
        <IpModes />
        <SampleShowcase />
        <PricingSection plans={plans} launchPack={launchPack} />
        <FaqSection />
        <FinalCta />
      </main>
      <SiteFooter />
    </div>
  );
}

/* ------------------------------------ Hero ---------------------------------- */

function Hero({ meta }: { meta: MetaResponse | null }) {
  const { user } = useAuth();
  const { navigate } = useRouter();
  const { toast } = useToast();
  const [heroUrl, setHeroUrl] = useState('');
  const [urlLoading, setUrlLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const privateMode = meta?.auth.privateMode ?? false;
  const demoNeedsSignIn = privateMode && !user;
  const eu50 = findPreset(meta?.quickTest?.presets);
  const presetRun = usePresetLaunch();

  async function onPresetClick() {
    setDemoError(null);
    let target: string;
    try {
      target = normalizeUrl(heroUrl);
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Enter a valid URL like https://yoursite.com');
      return;
    }
    if (privateMode && !user) {
      const next = `/app?url=${encodeURIComponent(target)}&preset=eu50`;
      navigate(`/login?next=${encodeURIComponent(next)}`);
      return;
    }
    const runId = await presetRun.launch(target, 'eu50');
    if (runId) navigate(`/app/runs/${runId}`);
  }

  async function onQuickSubmit(e: FormEvent) {
    e.preventDefault();
    setDemoError(null);
    let target: string;
    try {
      target = normalizeUrl(heroUrl);
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Enter a valid URL like https://yoursite.com');
      return;
    }

    if (privateMode && !user) {
      navigate(`/login?next=${encodeURIComponent(`/app?url=${encodeURIComponent(target)}`)}`);
      return;
    }

    setUrlLoading(true);
    try {
      const res = await api.quickTest(target);
      if (isWarming(res)) throw new Error(res.message);
      navigate(`/app/runs/${res.run.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not start test. Please try again.';
      setDemoError(msg);
      toast(msg, 'error');
    } finally {
      setUrlLoading(false);
    }
  }

  async function runDemo() {
    setDemoLoading(true);
    setDemoError(null);
    try {
      const res = await api.createDemo();
      navigate(`/app/runs/${res.run.id}`);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'The demo failed to start. Please try again.';
      setDemoError(msg);
      toast(msg, 'error');
    } finally {
      setDemoLoading(false);
    }
  }

  return (
    <section className="hero">
      <div className="hero-in">
        <div className="hero-copy">
          <p className="eyebrow">
            <Sparkle size={14} /> Instant crowd load test · Zero setup
          </p>
          <h1 className="hero-title">
            Meet your first 40 visitors before launch day does.
          </h1>
          <p className="hero-sub">
            Just drop your URL. Real desktop &amp; mobile Chromium browsers hit your site at once
            and deliver a plain-English launch report in ~25 seconds — no parameters, no DNS setup,
            no scripts required.
          </p>

          <form className="hero-url-form" onSubmit={onQuickSubmit} noValidate>
            <div className="url-drop-row">
              <TextInput
                id="hero-url"
                type="text"
                inputMode="url"
                aria-label="Paste your website URL to test"
                placeholder="https://yoursite.com"
                value={heroUrl}
                onChange={(e) => {
                  setHeroUrl(e.target.value);
                  if (demoError) setDemoError(null);
                  if (presetRun.error) presetRun.clearError();
                }}
              />
              <Button
                type="submit"
                variant="primary"
                size="lg"
                loading={urlLoading}
                disabled={demoLoading || presetRun.busy}
                icon={!urlLoading ? <Zap size={17} /> : undefined}
              >
                Test site
              </Button>
            </div>
            {eu50 ? (
              <div className="preset-row">
                <PresetButton
                  preset={eu50}
                  size="md"
                  busy={presetRun.busy}
                  disabled={urlLoading || demoLoading}
                  onClick={() => void onPresetClick()}
                />
                <span className="preset-hint">One click · {eu50.visitors} real Chrome sessions from the EU</span>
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
          </form>

          <div className="hero-ctas">
            {demoNeedsSignIn ? (
              <Button to="/login?next=/" variant="secondary" size="md" icon={<Play size={15} />}>
                Sign in for the live demo
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="md"
                loading={demoLoading}
                disabled={urlLoading}
                onClick={() => void runDemo()}
                icon={!demoLoading ? <Play size={15} /> : undefined}
              >
                Try the live demo
              </Button>
            )}
            <a href="/sample" className="text-link">
              See a sample report <ArrowRight size={14} />
            </a>
          </div>
          {demoError || presetRun.error ? (
            <p className="hero-error" role="alert">
              {demoError ?? presetRun.error}
            </p>
          ) : null}
          <p className="trust-row" aria-label="Trust signals">
            <span><Check size={13} /> Drop URL &amp; go</span>
            <span><Check size={13} /> ~25s real browser check</span>
            <span><Check size={13} /> Zero technical setup</span>
            <span><Check size={13} /> {privateMode ? 'Private instance' : 'Open source · Apache-2.0'}</span>
          </p>
        </div>

        <div className="hero-visual">
          <div className="preview-frame" role="img" aria-label="Preview of a LoadParty launch report">
            <div className="chrome-bar">
              <span className="chrome-dots"><i /><i /><i /></span>
              <span className="chrome-url">loadparty.dev/sample</span>
            </div>
            <div className="preview-stage">
              {imgFailed ? (
                <ReportFallback />
              ) : (
                <img
                  src="/preview-report.png"
                  alt="Sample LoadParty launch report"
                  className="preview-img"
                  onError={() => setImgFailed(true)}
                  loading="eager"
                  decoding="async"
                />
              )}
              <div className="float-chip float-chip-1">
                <b>40/40</b> unique IPs
              </div>
              <div className="float-chip float-chip-2">
                <b>p95 TTFB</b> 1.28s
              </div>
              <div className="float-chip float-chip-3">
                Held at 40 — but <b>2 fixes first</b>
              </div>
            </div>
          </div>
          <p className="preview-caption">
            Illustrative sample report — real runs capture your site's own numbers.
          </p>
        </div>
      </div>
    </section>
  );
}

function ReportFallback() {
  return (
    <div className="report-fallback" aria-hidden>
      <div className="rf-top">
        <span className="rf-verdict"><i /> PASS WITH CAVEATS</span>
        <span className="rf-meta">northstar.studio · sample</span>
      </div>
      <div className="rf-h">
        Your site held at 40 visitors. <em>The availability widget and mobile hero are launch risks.</em>
      </div>
      <div className="rf-kpis">
        <div className="rf-kpi"><span>p95 TTFB</span><b>1.28s</b></div>
        <div className="rf-kpi"><span>Mobile LCP</span><b>3.9s</b></div>
        <div className="rf-kpi"><span>Failed req</span><b>1.8%</b></div>
        <div className="rf-kpi"><span>Unique IPs</span><b>40/40</b></div>
      </div>
      <svg className="rf-chart" viewBox="0 0 260 70" preserveAspectRatio="none" role="presentation">
        <path d="M0 60 C30 58 40 40 70 38 S120 30 140 28 S190 22 210 18 S240 10 260 8" fill="none" stroke="#6254f5" strokeWidth="2.5" />
        <path d="M0 60 C30 58 40 40 70 38 S120 30 140 28 S190 22 210 18 S240 10 260 8 L260 70 L0 70 Z" fill="url(#rf-grad)" />
        <defs>
          <linearGradient id="rf-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8f83ff" stopOpacity=".35" />
            <stop offset="1" stopColor="#8f83ff" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}

/* ---------------------------------- Why ------------------------------------- */

function WhySection() {
  const items = [
    {
      icon: <Trend size={20} />,
      title: 'Lighthouse lied to you',
      body: 'A site can score 95 on Lighthouse and break at 40 visitors. Lighthouse is one visitor, one moment, in a lab. LoadParty runs the whole crowd at once.',
    },
    {
      icon: <Cpu size={20} />,
      title: 'Real browsers under load',
      body: 'Not just HTTP requests. Real Chromium sessions execute your JavaScript, call your APIs and pull third-party scripts — the parts that actually fall over.',
    },
    {
      icon: <Globe size={20} />,
      title: 'Different IPs, different regions',
      body: '40 concurrent visitors from 40 IPs across regions. That catches per-IP rate limits, region latency and "works in California, dies in Europe".',
    },
    {
      icon: <Sparkle size={20} />,
      title: 'Plain-English fixes',
      body: 'Every finding is translated — "429 = rate-limited", "500 + DB pool = connections exhausted" — with a fix and a copy-paste prompt for your AI editor.',
    },
  ];
  return (
    <section className="section" id="why">
      <div className="section-head">
        <p className="section-kicker">Why LoadParty</p>
        <h2>The first load test of an AI-built site is launch day — by strangers.</h2>
        <p className="section-sub">
          AI lets anyone ship a production site in a weekend. Nobody load-tests them. So the first
          real test is launch day, in public. Change that.
        </p>
      </div>
      <div className="feature-grid">
        {items.map((it) => (
          <Card key={it.title} className="feature-card">
            <div className="feature-icon">{it.icon}</div>
            <h3>{it.title}</h3>
            <p>{it.body}</p>
          </Card>
        ))}
      </div>
    </section>
  );
}

/* -------------------------------- How it works ------------------------------- */

function HowItWorks() {
  const steps = [
    {
      icon: <Globe size={18} />,
      title: 'Drop your URL',
      body: 'Paste the link you are about to launch. No parameters, no scripts, no DNS records.',
    },
    {
      icon: <Users size={18} />,
      title: 'Real browsers arrive at once',
      body: 'Desktop and Slow-4G mobile Chromium sessions hit your site together to expose real concurrency bottlenecks.',
    },
    {
      icon: <Eye size={18} />,
      title: 'Read & fix in ~25 seconds',
      body: 'Plain-English verdict, latency curve, Core Web Vitals under load, and copy-paste AI fix prompts.',
    },
  ];
  return (
    <section className="section section-alt" id="how-it-works">
      <div className="section-head">
        <p className="section-kicker">How it works</p>
        <h2>Drop a URL. Get answers in ~25 seconds.</h2>
        <p className="section-sub">
          From &ldquo;paste URL&rdquo; to a shareable launch report — zero configuration or technical setup.
        </p>
      </div>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={s.title} className="step">
            <div className="step-num">{i + 1}</div>
            <div className="step-icon">{s.icon}</div>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* --------------------------------- IP modes ---------------------------------- */

function IpModes() {
  const modes = [
    {
      icon: <Server size={18} />,
      name: 'Probe IPs',
      tag: 'Free',
      tone: 'free',
      body: 'Datacenter IPv4/IPv6 from our own probe fleet. Every free Launch test uses these.',
    },
    {
      icon: <Zap size={18} />,
      name: 'Crowd IP pool',
      tag: 'Founder',
      tone: 'paid',
      body: '40 unique IPv4s from our own ephemeral fleet — one visitor per IP, ToS-safe, not bundled proxies.',
    },
    {
      icon: <Key size={18} />,
      name: 'IPv6 /64',
      tag: 'Where supported',
      tone: 'mid',
      body: 'Free IPv6 /64 diversity where the host supports it. Not Vercel — and edge limiters treat a /64 as one client.',
    },
    {
      icon: <Lock size={18} />,
      name: 'BYOP / community',
      tag: 'Later',
      tone: 'mid',
      body: 'Bring your own proxies or join a community pool. Planned; not in this build.',
    },
  ];
  return (
    <section className="section" id="ip-modes">
      <div className="section-head">
        <p className="section-kicker">IP modes</p>
        <h2>Honest about where the traffic comes from</h2>
        <p className="section-sub">
          "Unique IP" doesn't mean residential. We say exactly what each mode does and doesn't prove.
        </p>
      </div>
      <div className="ip-grid">
        {modes.map((m) => (
          <Card key={m.name} className={`ip-card ip-card-${m.tone}`}>
            <div className="ip-card-top">
              <span className="ip-icon">{m.icon}</span>
              <Pill tone={m.tone === 'free' ? 'green' : m.tone === 'paid' ? 'indigo' : 'neutral'}>
                {m.tag}
              </Pill>
            </div>
            <h3>{m.name}</h3>
            <p>{m.body}</p>
          </Card>
        ))}
      </div>
      <p className="honest-note">
        <Shield size={14} /> Unique IP ≠ residential. Datacenter IPs are honest for performance and
        per-IP logic; some analytics and WAFs may filter or challenge them. We show the IP type in
        every report's "what this did and didn't prove" section.
      </p>
    </section>
  );
}

/* ------------------------------ Sample showcase ------------------------------ */

function SampleShowcase() {
  return (
    <section className="section section-alt">
      <div className="showcase">
        <div className="showcase-copy">
          <p className="section-kicker">The report is the product</p>
          <h2>Verdict up top, fixes ranked, honesty at the bottom.</h2>
          <p>
            Every report opens with a one-line verdict, a concurrency curve showing where it bent,
            and a "what to fix first" list with copy-paste prompts for Cursor or Claude Code — then
            a "what this didn't prove" section that keeps you honest.
          </p>
          <ul className="check-list">
            <li><Check size={15} /> p50/p95/p99 latency and error rates</li>
            <li><Check size={15} /> Core Web Vitals under load vs. single-visitor baseline</li>
            <li><Check size={15} /> Plain-English error translation</li>
            <li><Check size={15} /> Prioritized fixes + AI copy-paste prompts</li>
            <li><Check size={15} /> Public share permalink</li>
          </ul>
          <a href="/sample" className="btn btn-secondary btn-md">
            See the full sample report <ArrowRight size={15} />
          </a>
        </div>
        <div className="showcase-visual" aria-hidden>
          <div className="showcase-card">
            <div className="sc-verdict"><i /> PASS WITH CAVEATS</div>
            <div className="sc-h">Your site held at 40 visitors. <em>Two fixes before launch.</em></div>
            <div className="sc-bars">
              <div className="sc-bar"><span>Availability</span><div className="sc-track"><i style={{ width: '94%', background: '#34b37f' }} /></div></div>
              <div className="sc-bar"><span>p95 TTFB</span><div className="sc-track"><i style={{ width: '51%', background: '#e3a122' }} /></div></div>
              <div className="sc-bar"><span>Mobile LCP</span><div className="sc-track"><i style={{ width: '78%', background: '#e3a122' }} /></div></div>
            </div>
            <div className="sc-fix"><b>Fix:</b> add a 30–60s edge cache for /api/availability…</div>
            <p className="sc-note">Illustrative · sample data</p>
          </div>
        </div>
      </div>
    </section>
  );
}

/* --------------------------------- Pricing ---------------------------------- */

function PricingSection({
  plans,
  launchPack,
}: {
  plans: ReturnType<typeof planList>;
  launchPack: typeof LAUNCH_PACK;
}) {
  return (
    <section className="section" id="pricing">
      <div className="section-head">
        <p className="section-kicker">Pricing</p>
        <h2>Start free. Upgrade when you're about to launch.</h2>
        <p className="section-sub">
          The free tier is genuinely useful: 3 launch tests a month. Paid tiers add Crowd IPs,
          hybrid scale and history.
        </p>
      </div>
      <div className="pricing-grid">
        {plans.map((p) => (
          <Card key={p.name} className={`plan-card ${p.name === 'pro' ? 'plan-featured' : ''}`}>
            {p.name === 'pro' ? <Pill tone="indigo" className="plan-pop">Most popular</Pill> : null}
            <h3>{p.label}</h3>
            <div className="plan-price">{p.priceLabel}</div>
            <p className="plan-blurb">{p.blurb}</p>
            <ul className="plan-list">
              <li><Check size={14} /> {p.maxVisitors} visitors / test</li>
              <li><Check size={14} /> {p.maxTestsPerMonth} tests / month</li>
              <li><Check size={14} /> {p.maxRegions} regions</li>
              <li>
                {p.allowCrowd ? <Check size={14} /> : <span className="plan-x">—</span>} Crowd IP mode
              </li>
              <li>
                {p.allowScale ? <Check size={14} /> : <span className="plan-x">—</span>} Scale (hybrid) tests
              </li>
            </ul>
            <Button to="/pricing" variant={p.name === 'pro' ? 'primary' : 'secondary'} size="md" block>
              {p.priceMonthly > 0 ? 'Choose ' + p.label : 'Start free'}
            </Button>
          </Card>
        ))}
        <Card className="plan-card plan-launchpack">
          <Pill tone="amber" className="plan-pop">One-off</Pill>
          <h3>{launchPack.name}</h3>
          <div className="plan-price">{launchPack.priceLabel}</div>
          <p className="plan-blurb">{launchPack.blurb}</p>
          <ul className="plan-list">
            <li><Check size={14} /> One 40-IPv4 Crowd hero run</li>
            <li><Check size={14} /> Private report + AI fix prompts</li>
            <li><Check size={14} /> One re-test after you fix</li>
          </ul>
          <Button to="/pricing" variant="secondary" size="md" block>
            Learn more
          </Button>
        </Card>
      </div>
      <p className="pricing-foot">
        Open source (Apache-2.0) is free forever — CLI, probe, report and self-host included. The
        hosted plan sells managed IP diversity, scale and convenience.
      </p>
    </section>
  );
}

/* ----------------------------------- FAQ ------------------------------------ */

function FaqSection() {
  const faqs = [
    {
      q: 'Is this a DDoS tool?',
      a: 'No. Runs are strictly capped, limited to one active check per host, rate-limited, SSRF-guarded, and automatically aborted immediately if a site starts throwing errors or timing out. Only test sites you own or are authorized to test.',
    },
    {
      q: 'Does "40 unique IPs" mean 40 real people?',
      a: 'No — be precise. These are concurrent real-browser sessions. Default quick checks use probe IPs; Crowd mode uses an ephemeral IPv4 fleet. They are honest for performance and per-IP logic, though some analytics and WAFs filter datacenter traffic.',
    },
    {
      q: 'Why not just use IPv6 /64 on Vercel?',
      a: 'Two reasons we are upfront about: Vercel (and similar edge platforms) do not assign a /64 to each visitor, and edge rate limiters generally treat a whole /64 as one client. So IPv6 /64 diversity does not bypass per-IP limits there. We support IPv6 /64 where it genuinely helps, and say when it does not.',
    },
    {
      q: 'How accurate is the result?',
      a: 'One run is indicative, not definitive. We use real browsers and measure what they see, but mobile is emulated (throttled CPU/network) and we do not globally purge caches. For confident p95/p99 numbers or before/after claims, run the same test 2–3 times and compare medians.',
    },
    {
      q: 'Is it really open source and self-hostable?',
      a: 'Yes. The CLI, probe agent, browser + HTTP engine, report engine and self-host orchestrator are Apache-2.0. You can run a full local crowd and self-host probes.',
    },
    {
      q: 'What data do you collect?',
      a: 'The minimum needed to produce the report: session metrics, request timing, a viewport screenshot of the page (not private or authenticated data), and the source IPs used.',
    },
    {
      q: 'Who is this for — and not for?',
      a: 'For solo founders and vibe-coders who shipped with Lovable, Bolt, Cursor, v0 or Claude Code and are about to post it publicly; later, agencies. Not for SRE teams running 10k-VU soak tests — use k6 or Gatling for that.',
    },
    {
      q: 'How long does a test take?',
      a: 'About 25 seconds. Drop your URL and LoadParty automatically runs a fast, tuned burst of real desktop and mobile Chromium visitors with zero configuration.',
    },
  ];
  return (
    <section className="section section-alt" id="safety">
      <div className="section-head">
        <p className="section-kicker">FAQ & safety</p>
        <h2>Straight answers</h2>
      </div>
      <div className="faq">
        {faqs.map((f) => (
          <details key={f.q} className="faq-item">
            <summary>
              <span>{f.q}</span>
              <span className="faq-chevron">+</span>
            </summary>
            <p>{f.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/* --------------------------------- Final CTA --------------------------------- */

function FinalCta() {
  const { user } = useAuth();
  const href = user ? '/app' : '/';
  return (
    <section className="section">
      <div className="cta-band">
        <div>
          <h2>Find your breaking point before launch day.</h2>
          <p>
            Just drop a URL · real Chromium visitors · a report you can actually read in ~25 seconds.
          </p>
        </div>
        <div className="cta-band-actions">
          <Button to={href} variant="light" size="lg" icon={<ArrowRight size={16} />}>
            Test your URL
          </Button>
          <Button
            href={GITHUB_REPO}
            target="_blank"
            rel="noopener noreferrer"
            variant="ghost-dark"
            size="lg"
            icon={<GitHub size={16} />}
          >
            View on GitHub
          </Button>
        </div>
      </div>
    </section>
  );
}
