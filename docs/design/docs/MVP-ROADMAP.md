# Crowdload — Validation & MVP roadmap

Assumes a solo technical founder (or two), part/full-time. Goal: **public beta in 2 weeks, public launch in 4–5 weeks**, spending **<$50** on infra during the build.

**Definition of "MVP done":** a stranger can paste a URL, verify ownership, run **40 real-browser visitors from 2 regions**, watch it live, and share a report that tells them what broke and what to fix — with a Crowd mode that can produce **40 unique IPv4s** for a hero launch run.

---

## 1. Validate before you build too much (days 0–4)

### 1.1 Customer discovery (5–10 conversations)

Talk to founders/vibe-coders who launched a site in the last 6 months (X, Discord, Reddit, Indie Hackers, local network). Don't pitch; ask:

- "What happened on your launch day traffic-wise? Did anything break or slow down?"
- "How did you check performance before posting? Lighthouse? A friend? Nothing?"
- "Have you ever tested concurrency — 20 or 40 people at once? What stopped you?"
- "If a report showed you'd break at 25 visitors, what would you do with it?"
- "Would you pay for a 40-visitor / 40-IP launch check? How much — $5, $15, $30?"
- "Would you run a CLI/GitHub Action, or only a website?"

**Signals to look for:** they have felt a launch-day outage or free-tier limit; they can't read k6/Grafana; they'd share a report card; worth $10–20 for a launch test; the URL verification step is acceptable (or a friction point).

**Kill/pivot signal:** if none have had issues and none would pay, test the adjacent wedge: CI performance budgets for AI-generated PRs, or "launch checklist" for agencies. (The tool's core engine still applies.)

### 1.2 Concierge test (before UI)

- Build CLI + probe first; manually run 5 tests for founders (their domains, with permission) using the CLI/probe and hand them the report.
- Ask: "What did you learn? What would you fix? Would you share this?" Watch where they look first.
- This validates report UX and messaging before you build auth/billing/dashboard.

### 1.3 Technical spikes (parallel, ~2–3 days)

Use [`spikes/browser-memory.mjs`](../spikes/browser-memory.mjs) as a starting harness. Detailed pass criteria are in [ARCHITECTURE § 9.1](ARCHITECTURE.md#91-must-validate-spikes-beforewhile-building).

| Spike | What to prove | Budget |
|---|---|---|
| 1. IPv6 `/64` egress | 40 source addresses from one Hetzner/Vultr/Oracle VM reach target + echo endpoint; target matrix (Cloudflare, Lovable, Netlify, Vercel) | 1 hourly 16 GB VM (~€0.05) |
| 2. Per-context egress proxy | 40 Playwright contexts each bound to a distinct IPv6; no TLS/WS breakage; stable | same VM |
| 3. Browser density | 40 contexts on 16 GB vs 20 on 8 GB vs 8–10 on 4 GB; RSS, CPU, p95 TTFB, OOM | ~2–4 hours |
| 4. Crowd fleet | 40 Vultr 2 GB VMs from snapshot; 40 unique IPv4s; ready <2 min; destroy cleanly | ~$0.56 + snapshot |
| 5. Replay fidelity | Record Next.js/Vite page; compare 10 replays vs browser (request count, bytes, TTFB) | local/fixture |
| 6. Vercel/Netlify/Cloudflare matrix | Auto-fallback + honest reporting; WAF challenge detection | free |

**Decision gates:** if 40 contexts can't run reliably on 16 GB → split across probes or default to hybrid; if IPv6 is blocked on key targets → hero Crowd mode uses VMs, not IPv6; if replay mismatch >20% → browser-only for ≤40 and journeys for SPAs.

### 1.4 Naming & repo setup (parallel)

- Pick name from [LAUNCH-PLAYBOOK](LAUNCH-PLAYBOOK.md) (**`loadparty`** / **`visitstorm`** are the clean top picks); do a trademark + handle check, then register GitHub org, npm, domain, X handle.
- Create GitHub repo (public from day 1 or at beta), Apache-2.0 license (recommended), README skeleton, Discussions, issue templates, Code of Conduct, SECURITY.md.
- Set up landing page with waitlist + sample report (`sample-report.html` is a good base); post 2–3 build-in-public updates.

**Build-phase cost:** ~$5–25 (hourly VMs + snapshot + domain) + domain ~$12/yr. Use free tiers for the rest.

---

## 2. Build plan

### Week 1 — Engine, CLI, report (the whole product in one command)

**Goal:** `npx crowdload test https://my-fixture.test --visitors 40` produces a trustworthy JSON + HTML report from a single probe; 40 contexts proven on a 16 GB VM.

| Epic | Tickets | Acceptance |
|---|---|---|
| Repo & fixtures | pnpm monorepo, TS config, lint/format, local fixture site (Next.js + Vite + heavy-image + slow-API variants), CI | CI green; fixture runnable with one command |
| Browser visitor engine | Playwright context-per-visitor; init-script vitals; navigation/resource/JS error capture; screenshots; desktop/mobile cohorts; cold/warm; session records | 40 contexts on 16 GB VM complete 2-min run; metrics match manual Chrome checks on fixture; no leaks after 3 consecutive runs |
| Egress proxy & IP binding | Local CONNECT/HTTP proxy with `localAddress`; IPv6 `/64` AnyIP setup script; IP echo check; provenance fields; fallback to probe IPv4 | 40/40 distinct IPv6s verified on Hetzner/Vultr; Vercel target falls back cleanly to IPv4 with label |
| HTTP engine skeleton | Record asset graph in browser; replay GET assets at N VUs; fidelity check | 100 protocol VUs on fixture; request count/bytes within 20% of recording; TTFB curve sensible |
| Core report | Zod schemas; verdict + CWV thresholds; percentiles; concurrency curve; region/device/cold-warm splits; diagnostics heuristics; copy-paste AI fix prompts; JSON + HTML report | Report renders offline; verdict changes correctly on pass/fail fixture; every finding cites a metric |
| CLI | `test`, `report`, `--json`, budgets/exit codes, `--i-own-this-site`, config file | One command from fresh install → report; works on macOS + Linux; README quickstart |

**Checkpoint:** run the CLI against your own demo site on Vercel, Cloudflare Pages, and a VPS. Record which IP modes work and what the report says.

### Week 2 — Hosted MVP (paste URL → verify → run → share)

**Goal:** a stranger can run a 40-visitor Launch test in the browser and share the report; safety guardrails are enforced server-side.

| Epic | Tickets | Acceptance |
|---|---|---|
| Control plane | Hono/Fastify API; SQLite schema; auth via GitHub OAuth; API tokens; SSE live progress; job queue with leases/retries | Test dispatched, progress updates <2 s, survives API restart mid-queue |
| Domain verification | DNS TXT + meta tag + `.well-known`; re-check at dispatch; preview-host sandbox (5–10 visitors, 1 region, 60 s, no share) | Unverified 40-visitor test rejected; tampered verification rejected on re-check; sandbox quotas enforced |
| Probe agent | Registration/join token; WS claim; signed job validation; health/capacity check; artifact upload; heartbeat; version reporting | Probe joins, runs job, streams progress, uploads artifacts; stale probe prevented by lease |
| Safety | SSRF/DNS guard + redirect re-check; private/loopback/metadata block; port restriction; caps; auto-abort; global kill switch; audit log; abuse denylist | Security test suite: localhost/169.254.169.254/IP-literal/redirect-to-private all blocked; error-rate fixture triggers abort; kill switch stops probes |
| Reports & sharing | R2 artifacts; shareable signed public page; OG image; retention; privacy defaults; delete run | Share link works logged-out; OG card renders; private runs not indexable/public; delete removes artifacts |
| UI | Landing page, run form, live run view, report page, verification flow, run history; mobile-responsive | User can complete flow without docs; report passes a 60-second comprehension test with 3 people |
| Self-host | Docker Compose (app + SQLite volume + local probe); `.env.example`; docs | `docker compose up` on a clean VM → self-hosted flow works; no telemetry |
| Ops | Backups (SQLite → R2), error tracking, uptime check, budget alert, staging + prod | Restore tested; alerts fire; staging separate from prod |

**Checkpoint:** 10 people from your waitlist/community run their own sites; collect report feedback and drop-off points. Fix verification friction first.

### Week 3 — Crowd mode, CI, mobile/cold polish, launch readiness

**Goal:** "40 visitors from 40 unique IPv4s" works in one click; GitHub Action posts budgets; launch content ready.

| Epic | Tickets | Acceptance |
|---|---|---|
| Crowd fleet | Snapshot build (probe + Chromium); provider API launcher (Vultr first, Hetzner/EC2 later); 40 VMs across regions; ready barrier; orphan sweeper; cost logging; UI mode + paid gate | Crowd run produces 40/40 unique IPv4s verified, ready in <3 min, 40 sessions complete, VMs destroyed; cost per run recorded within model |
| Crowd provenance | IP echo + ASN/geo lookup; report shows 40 IPv4s / ASNs / regions; "what this proves" notes | Report differentiated from IPv6/probe runs; no false "residential" claim |
| Mobile & cohort polish | 70/30 desktop/mobile; Slow 4G + 4× CPU; cold-cohort tagging; cache headers; CWV element attribution | Report splits mobile LCP; fixture shows expected degradation; cold/warm clearly explained |
| GitHub Action | Action calls hosted API; PR comment + check; budgets; artifact; self-hosted endpoint option | Tested on a demo repo; fails on tight budget; no load generated from runner |
| Docs & examples | Quickstart, self-host, IP modes, methodology, safety, CLI reference, Action, API, FAQ, "how to allowlist our UA" | New user can go from README to first test in <5 min; security/abuse docs present |
| Fix prompts / MCP (stretch) | Each finding includes a copy-paste prompt for Cursor/Claude Code; optional MCP server so the AI agent can run a test and read the report | Prompt actually useful on the fragile demo app; MCP demo works in Cursor/Claude Code (stretch only) |
| Ops hardening | Rate limits, abuse report page, incident runbook, status page, cost dashboard, Crowd spend cap | Simulated abuse run gets blocked; budget cap stops fleet; kill switch rehearsed |

### Week 4–5 — Launch & learn

- **Launch assets:** 45–60 s screen recording (paste URL → dots on map → live chart → verdict → fix); 3 share cards; 1 benchmark report; README hero; Product Hunt assets; Show HN draft; X thread; short-form vertical videos.
- **Benchmark content:** deploy **the same demo app** (identical Next.js/Astro page + a Supabase API, deliberately including a 1.8 MB hero and a non-pooled DB call) to Vercel, Netlify, Cloudflare Pages, Render, and a $6 VPS; run 40-visitor tests; publish findings. This avoids testing third-party sites without permission and gives a genuinely useful comparison. Also build the **fragile demo app you own** for the 60s video and fix-prompt demo.
- **Launch sequence:** see [LAUNCH-PLAYBOOK](LAUNCH-PLAYBOOK.md).
- **Post-launch:** triage reports; convert; add APAC region/owned IP block only when demand justifies; start community-probe design only after 100+ tests.

---

## 3. Scope: build / defer / never (for v1)

| Build in v1 | Defer (Phase 2–3) | Never (or only with explicit policy) |
|---|---|---|
| CLI + probe + hosted 40-browser Launch test | Community probes | Anonymous unverified tests |
| Domain verification + preview sandbox | BYOP UI + residential add-on | Bundled proxy pools without written consent |
| IPv6 `/64` auto mode + fallback | Owned `/28`/`/27` IPv4 block | WAF evasion / bot-detection bypass |
| 40-VM Crowd mode (paid/BYO) | Scheduled monitoring + alerts | Dynamic stress-to-destruction on public targets |
| Record/replay hybrid (100–500 VUs) | Multi-step auth journeys / POST flows | Open load-generator API / "stresser" |
| SSE live view + shareable report + OG image + fix prompts | MCP server (stretch), Jira/Linear/Slack integrations | Unlimited free crowd runs |
| GitHub Action + budgets | AI auto-fix PRs / code patches (beyond prompts) | Reselling residential proxies |
| Docker Compose self-host | Team/agency accounts, white-label | Community probes without target verification + operator veto |
| Mobile split, cold/warm, diagnostics | Compare/before-after (maybe v1.5) | Real-user monitoring (RUM) in core |

**Cut aggressively:** no billing in week 2 (invoice/manual or waitlist); no APAC; no custom domains for the landing page beyond one; no admin dashboard beyond a SQL console + kill switch; no design system—use a clean report template.

---

## 4. Launch readiness checklist

### Product & reliability
- [ ] 40-browser Launch test passes on 3 consecutive runs across 2 regions with <80% probe CPU/mem.
- [ ] 40-VM Crowd run verified 40/40 unique IPv4s; orphan sweeper tested; spend cap tested.
- [ ] Vercel (IPv4-only), Cloudflare Pages, Netlify, Lovable demo, and a VPS all tested; fallback labels correct.
- [ ] WAF/403 case produces a "blocked — likely bot protection" verdict, not an app fail.
- [ ] Auto-abort triggers on 5xx/429/timeout fixture; manual kill switch tested.
- [ ] Unverified/preview sandbox limits enforced; SSRF test suite green.
- [ ] Backup restore + incident runbook rehearsed.
- [ ] Cost per run/logged; billing alerts; Crowd fleet TTL.
- [ ] Load test your own landing page + report (dogfood); embed the shared report as social proof.

### Content & launch
- [ ] README with 15-s GIF, one-line pitch, quickstart, self-host, IP modes, safety, roadmap.
- [ ] 90-second demo video + 3 vertical clips; sample report; benchmark article draft.
- [ ] Landing page with waitlist/email, sample report, "Run your launch test" CTA.
- [ ] Docs: quickstart, verification help (DNS/meta), allowlisting UA, methodology, limitations, security, contributing.
- [ ] Launch posts drafted: Show HN, Product Hunt, X thread, 2–3 subreddits, LinkedIn, Indie Hackers, Discord/communities.
- [ ] 10 beta users lined up to run and share their report on launch day.
- [ ] Support/abuse inbox monitored; incident contact; status page.

### Metrics to watch (first 30 days)
- **Activation:** % of signups who verify ownership and complete a run; time-to-first-report (<5 min target).
- **Value:** % of reports with at least one actionable finding; self-reported "would fix"; share rate (% of runs made public).
- **Growth:** GitHub stars, npm downloads, waitlist → signup, organic shares/referrals, Show HN/PH traffic.
- **Revenue:** Launch Pack purchases, Founder plan conversions, waitlist for 3-region/CI.
- **Cost:** infra $/run, Crowd cost/run, free-tier cost/user, queue time, probe utilization.
- **Guardrails:** blocked unverified attempts, abuse reports, aborted runs, WAF-blocked share.

**Rough targets for launch month (adjust after baselines):** 100+ runs, 30+ unique domains, 20%+ public share rate among runs, 10+ paying users or 30+ waitlist, cost <$150/mo. Don't optimize stars over activation; a few founders getting real value and sharing reports beats a big empty launch.

---

## 5. Decision checkpoints & pivot options

| Checkpoint | Question | If no / weak |
|---|---|---|
| After 5 concierge tests | Do founders learn something and say they'd act/share? | Rework report/diagnostics before building UI; focus on one persona (e.g., Vercel + Supabase AI apps) |
| After hosted beta (10 users) | Is verification friction killing activation? | Add Vercel/Netlify OAuth verification; relax sandbox for preview URLs; or make self-host the primary path |
| After 20 Crowd runs | Do users pay for 40-IP runs or only free IPv6/probe tests? | Drop Crowd from default; sell it as agency/launch add-on; or make it BYO-cloud (Terraform one-click) |
| After launch month | Do free users convert to Launch Packs / Founder plan / CI? | Focus on GitHub Action + CI budgets for AI-generated PRs (recurring use), or productize the benchmark/monitoring angle |
| If WAF blocks are common | Are results still trusted? | Make allowlisting first-class (published UA/IPs, verification header), default to user's allowed probes, or reposition as "pre-launch check with your own probes" |
| If infra costs spike | Is free tier too generous? | Tighten quotas, queue, reduce free browser count to hybrid, or move free tier to self-host/CLI |

**Two things not to compromise:** measurement honesty (no fake "40 residential visitors") and safety guardrails (no DDoS path). Everything else is negotiable.
