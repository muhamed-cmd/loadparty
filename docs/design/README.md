# Crowdload — design blueprint (Historical Archive)

> [!NOTE]
> **Historical pre-implementation design archive.** The production codebase is implemented as **LoadParty** at the repository root — see [`../../README.md`](../../README.md), [`../HOSTING.md`](../HOSTING.md), and [`../GCP-HOSTING.md`](../GCP-HOSTING.md).

> **Working name:** `Crowdload` (placeholder; its .com is already registered). Naming research found two clean candidates — **`loadparty`** (top pick) and **`visitstorm`** — both free on npm, GitHub org, and .com/.dev/.io as of 2026-12-18. See [LAUNCH-PLAYBOOK](docs/LAUNCH-PLAYBOOK.md).  
> **Status:** initial design + cost model + validation spikes, December 2026.

## The one-liner

**Launch-day load testing for sites built with AI.**

> *Meet your first 40 visitors before launch day does.*
>
> Paste your URL. 40 real visitors from different IPs and regions hit your site for three minutes. You get a plain-English report: did it hold, where did it bend, and what should you fix before posting it?

## Why this can win

Vibe-coders can ship a full product in a weekend, but they inherit launch-day failure modes that a local preview never shows: serverless cold starts, database connection limits, image-optimizer quotas, rate limits, and 3 MB hero images. Existing tools are built for performance engineers:

- **k6 / Artillery / Locust** make you write scripts and read engineer dashboards; they do not produce a ready-made Core Web Vitals report under load.
- **Lighthouse / PageSpeed** test one visitor with no concurrency and no multi-region or multi-IP view.
- **WebPageTest** has great waterfalls but a dated, expert-oriented UX and is not a concurrent load tool.
- **Loader.io / BlazeMeter** are priced for teams/enterprise ($99.95+/mo), and Loader.io is HTTP-only from one datacenter region.

No existing tool packages **real browsers + concurrency + Core Web Vitals + multiple regions/IPs + a founder-readable verdict** into a free, open-source, zero-config workflow. That is the gap.

## The key insight: separate "load" from "IP identity"

Most people assume 40 concurrent visitors need 40 different IPs. For measuring **whether the site holds up**, that is false: a single clean probe can generate 40 concurrent sessions, and 40 random proxies mostly add noise and WAF blocks. What IP diversity actually buys you is:

1. **Testing per-IP behaviour** — rate limits, quotas, geo-routing, analytics/log dedup.
2. **Believability** — a report that shows "40/40 unique source IPs across 3 regions" is a stronger launch story than "40 from one box".
3. **Reachability** — some failures only appear from another network/region.

So the product has two independent dials, and the report is explicit about which was tested:

| Dial | Cheapest high-quality setting | What it proves |
|---|---|---|
| **Load realism** | Playwright Chromium visitors + record/replay HTTP VUs at scale | Does the app survive and stay fast under concurrency? |
| **Network realism** | Clean probes in 2–4 regions + IPv6 `/64` rotation (when supported) + optional 40-VM IPv4 crowd | Do distinct IPs/regions behave correctly? |

And one honest boundary: **unique IP ≠ residential IP.** Datacenter IPv6/IPv4 is enough for performance and rate-limit tests; it is **not** a realistic audience sample, and analytics tools often filter it. We say so in the report instead of selling fake visitors. Residential/real-device IPs come later through opt-in **community probes** or **bring-your-own-proxy (BYOP)**, never a bundled proxy pool.

## What a run looks like (defaults)

| Setting | Default | Why |
|---|---|---|
| Visitors | **40 real browser sessions** (up to 50) or hybrid 40 for scale mode | Matches the launch-day promise |
| Ramp | 0 → 40 over 30 s, hold 2 min, ramp down 15 s | Avoids an artificial thundering herd; exposes latency-vs-concurrency curve |
| Regions | **EU + US East**, APAC on demand (3-region plan) | Covers most launch audiences; US/EU first is cheapest |
| Devices | 70% desktop / 30% mobile-emulated (Slow 4G + 4× CPU) | Mobile is where vibe-coded sites break; report splits the cohorts |
| Cold vs warm | First 5 visitors = cold cohort; remaining 35 = warm cohort | Separates cold starts/CDN misses from steady-state behaviour |
| Metrics | TTFB, FCP, LCP (+ element), CLS, lab INP/TBT, JS errors, failed requests, bytes, third-party breakdown, cache headers | A diagnosis, not just a score |
| Regions / IPs | 2–4 probes for load; IPv6 `/64` rotation when target has AAAA; 40-VM ephemeral IPv4 fleet for guaranteed 40 IPv4s | See [IP strategy](#ip-strategy-at-a-glance) |
| Abort rules | Stop if error rate > 15% over 10 s or p95 TTFB > 10 s | Protects the target and keeps results meaningful |

Full test design and heuristics: [ARCHITECTURE.md § Engine](docs/ARCHITECTURE.md).

## Recommended architecture (cheap, OSS-first)

```mermaid
flowchart LR
  U["Founder / vibe-coder"] -->|"paste URL, CLI or GitHub Action"| CP
  subgraph CP ["Control plane — one small VPS or Cloudflare ($0–7/mo)"]
    WEB["Web app + shareable report"] --- API["API + queue + verification"]
    API --- DB[("SQLite / D1")]
    API --- R2[("R2 / S3 reports + screenshots")]
  end
  CP -->|"signed, scoped job"| PR
  subgraph PR ["Probe pool — 2–4 tiny VMs + optional 40-VM crowd fleet"]
    P1["EU probe\nPlaywright + HTTP engine\nIPv4 + IPv6 /64"]
    P2["US probe\nPlaywright + HTTP engine\nIPv4 + IPv6 /64"]
    P3["APAC probe\n(on demand)"]
    P4["Crowd mode\n40 ephemeral VMs = 40 IPv4s"]
  end
  P1 -->|"HTTP/HTTPS, per-visitor egress IP"| T["Target site (CDN → origin)"]
  P2 --> T
  P3 --> T
  P4 --> T
```

- **Real-browser tier:** Playwright Chromium, one `BrowserContext` per visitor, isolated cookies/cache; per-context proxy via a tiny local egress proxy that binds each context to its own source IP. No Chromium source-IP flag exists, so this is the key implementation trick.
- **HTTP tier (for 100–500+ visitors):** record the page's asset graph once in a browser, then replay it with a small Go/Node engine (one module per browser-like connection, think time, cookies). Browser VUs stay at ~10% for Web Vitals. **Do not embed k6** in the core: k6 is AGPL-3.0; an optional user-invoked k6 adapter can be added later.
- **No serverless for load generation:** Cloudflare Workers / Vercel Functions / Lambda / GitHub Actions share egress IPs, have time limits, and/or prohibit this use. Serverless is only for the control plane if you want it.
- **OSS + hosted:** Apache-2.0 core (recommended; MIT is a fine simpler alternative) — CLI, probe agent, report, and self-hostable server. A hosted version sells managed probes, verification, history, the Crowd IPv4 fleet, and scheduled tests. Self-host is `docker compose up`.

## IP strategy at a glance

| Mode | How it gets different IPs | Cost | Works on Vercel? | What it proves | Use it for |
|---|---|---|---|---|---|
| **Probe IPs (default)** | 2–4 regional probes; each has 1 IPv4 + a routed IPv6 `/64` | Included (~$6–30/mo per probe) | Yes (IPv4) | Multi-region latency and load behaviour; 2–4 distinct IPs | Default Launch test, CI |
| **IPv6 `/64` rotation** | Bind 30–40 addresses from one probe's `/64` (HTTP + per-context egress proxy) | **~$0 marginal** | **No** — Vercel doesn't serve custom domains over IPv6 yet ([docs](https://vercel.com/docs/domains/troubleshooting#ipv6-support)) | Up to 40 distinct source IPs on IPv6 targets; app-level per-IP logic | Cheap unique-IP mode for Cloudflare/Lovable/Netlify-DNS/IPv6 VPS targets |
| **40-VM IPv4 crowd** | Launch 40 tiny VMs for one test, 1 visitor per VM; tear down | **~$0.30–$1.10 per run** (typical ~$0.56; hourly minimum) | Yes — any IPv4 target | **Guaranteed 40 unique IPv4s**, clean ASNs, multi-region; no proxy ToS | Hero "40 visitors / 40 IPs" run; paid Crowd test; launch day |
| **Owned IPv4 block** | Route a `/27` or `/28` to one probe (e.g., OVHcloud `~€24–48/mo` for 16–32 IPs) | ~€50–90/mo fixed | Yes | 16–32 permanent unique IPv4s; no boot overhead | High-volume Crowd tier (post-traction) |
| **BYOP / community probes** | User-owned proxies, or opt-in volunteer devices on home/mobile networks | User pays; community = credits | Yes | Real residential ASNs & real devices | Later: "real audience" tests, with verification + consent |

**Why not just buy 40 proxies?** Most proxy AUPs prohibit stress/load testing without written consent — e.g., [Webshare explicitly prohibits it](https://help.webshare.io/en/articles/9987853-restricted-activities-with-webshare-proxies), and residential proxies are costly and ethically sensitive. We support BYOP only when the user has permission; the bundled Crowd mode uses our own cloud VMs, which is clean under cloud ToS.

**Two caveats to put in every report:**

1. **IPv6 `/64` is one client to Cloudflare/Fastly-style rate limiters.** 40 addresses in one `/64` collapse to one bucket at the edge ([Cloudflare docs](https://developers.cloudflare.com/waf/reference/legacy/old-rate-limiting/)); verify your own rule's IPv6 prefix setting. IPv6 rotation tests app-level per-IP logic, not edge per-IP rate limits.
2. **"40 unique IPs" is not "40 real visitors".** Datacenter IPs get filtered by analytics (Plausible, Vercel, GA4 heuristics), headless browsers may be challenged, and all 40 IPv6s share one ASN/geo. The report shows IP count, type, ASN/org, and regions; it never promises analytics counts.

## Cost at a glance

All prices observed 2026-12-18 from official pages; Hetzner availability fluctuates (many plans showed "currently unavailable" at research time). Full tables: [COST-MODEL.md](docs/COST-MODEL.md) and the [interactive calculator](cost-calculator.html).

| Stage | Setup | Fixed monthly | Per-test marginal |
|---|---|---|---|
| **0 — Validate** | Local CLI + Cloudflare free + Oracle Always Free (2 OCPU/12 GB) + ephemeral crowd VMs when needed | **$0–15** | ~$0.56 per 40-IPv4 crowd run |
| **1 — Lean hosted beta** | 1× 16 GB/8 vCPU worker (EU) + 1 small control-plane VPS + R2; 40 real browsers, 1 region | **~€27–35 (~$30–40)** | <$0.10 |
| **2 — Recommended multi-region** | EU 16 GB + US 4–8 GB (or Oracle free) + control; 40 browsers across 2 regions; APAC on demand | **~$50–70** | <$0.10 |
| **3 — 3-region + crowd** | Add APAC 4–8 GB; 40-VM Crowd runs as paid add-on | **~$70–100** + crowd usage | ~$0.56 per crowd run |
| **100–500 VUs** | Hybrid: 2–4 workers + record/replay HTTP; control plane | **~$100–150** | <$0.20 |

**The margin is in the free tier.** A 40-browser run on owned probes costs roughly €0.03–0.06 in compute and negligible egress (Hetzner includes 20 TB/month; R2 egress is free). Even 1,000 free tests/month is a few hundred dollars of infra *if* you cap concurrency and queue jobs. The $0.30–$1.10 (typical ~$0.56) Crowd IPv4 run is the one real variable cost — charge for it or make it BYO-cloud.

## Business model (open-core, optional)

| Tier | Price | What it includes |
|---|---|---|
| **OSS / local** | $0 | CLI, probe agent, report, self-host, bring-your-own cloud/proxies |
| **Free hosted** | $0 | 3 Launch tests/month (40 visitors, 2 regions, 2–3 min), sandbox/domain, queue, public share opt-in |
| **Launch Pack** | **$9–19 one-time** | 40 unique IPv4 Crowd run (or 100–200 hybrid visitors), private report, copy-paste AI fix prompts, one re-test |
| **Founder** | **$19–29/mo** | Scheduled checks, 3–5 sites, history/trends, alerts, CI budgets, Launch Packs included |

The free OSS path stays genuinely useful; the paid path sells managed IP diversity, scale, convenience, and recurring checks. Evidence and comparable pricing: [LAUNCH-PLAYBOOK §5](docs/LAUNCH-PLAYBOOK.md#5-monetization--sustainability).

## MVP: what to build first

**Two weeks to a public beta; four to five weeks to a launch.** Full plan with acceptance criteria: [MVP-ROADMAP.md](docs/MVP-ROADMAP.md).

1. **Spike, then build the probe.** Validate IPv6 `/64` source binding on a real VM; measure 40 Playwright contexts on 8 vs 16 GB; verify the per-context local egress proxy; test 40 ephemeral VMs. (Spike harness started in [`spikes/`](spikes/).)
2. **CLI + probe + report (Week 1).** `npx crowdload test <url> --visitors 40` runs 40 real browsers from configured probes, produces JSON + a shareable HTML report. This is the whole product in one command.
3. **Hosted flow (Week 2–3).** Paste URL → verify ownership → queue test → live progress → shareable report/OG image; GitHub OAuth; free tier capped at 40 visitors, 2 regions, 2–3 min; GitHub Action with budgets.
4. **Crowd mode + launch assets (Week 4).** 40-VM ephemeral IPv4 fleet; demo video; benchmark "same site on 5 hosts"; README/docs; Show HN, Product Hunt, X/TikTok/Reels.

**Cut from MVP:** residential proxies, community probes, multi-step auth journeys, POST/checkout flows, scheduled monitoring, AI auto-fix PRs, team accounts. Keep them on the roadmap.

## Safety is a feature, not a disclaimer

The tool must never become a DDoS-as-a-service. Non-negotiables:

- **Ownership verification before every hosted test** (DNS TXT, HTML meta tag, or `/.well-known/` file, re-checked each run) — the same pattern Loader.io uses. Preview URLs (`*.vercel.app`, etc.) get a small unverified sandbox only, with GitHub auth and tight caps.
- **Hard caps + ramp + auto-abort** (default 40 visitors; global RPS ceiling; stop on error/timeout spikes).
- **SSRF guard:** public HTTP(S) only, ports 80/443, block private/link-local/metadata ranges, re-validate redirects and DNS resolution.
- **Identifiable UA, robots.txt warning, audit logs, abuse takedown, legal disclaimer** (own/authorized targets only; CFAA/CMA references).
- **Community probes:** only control-plane-signed jobs for verified targets; operator can see/veto targets; open-source agent; no arbitrary relay.

Details: [ARCHITECTURE.md § Safety & legal](docs/ARCHITECTURE.md).

## Recommended stack

| Layer | Choice | Why |
|---|---|---|
| Language / repo | TypeScript strict monorepo (pnpm + Turborepo), Node 22/24 LTS | Shared types from probe to report; easiest contributor pool |
| Browser tier | Playwright + Chromium (Apache-2.0) | Per-context proxy, CDP timing, Web Vitals, real rendering |
| HTTP tier | Small Go engine (or Node/undici); optional k6 adapter | Permissive license, easy source-IP binding; avoids k6 AGPL in the core |
| Control plane | Hono/Fastify + SQLite (Drizzle) on one small VPS; R2 for artifacts; Cloudflare in front | Self-host parity, simple ops, cheap; CF Workers+D1 optional later |
| Web/report | React + Vite + Tailwind + Recharts/visx; server-generated OG image | Fast, shareable; report is the marketing |
| Probe deploy | Docker image + systemd/cloud-init; optional Terraform for Crowd fleet | Portable across Hetzner/Vultr/Oracle/DO |
| Payments (later) | Stripe or Polar | Only when paid tiers exist |

## Open decisions (need your call)

1. **Name + domain** — `Crowdload` is a placeholder. Top clean candidates: **`loadparty`** and **`visitstorm`**; do a trademark + handle check before registering ([LAUNCH-PLAYBOOK §2](docs/LAUNCH-PLAYBOOK.md#2-naming)).
2. **License** — Apache-2.0 recommended (explicit patent grant, enterprise-friendly, still permissive); MIT if you prefer maximum simplicity; avoid AGPL in the core (k6 owns that lane and it costs adoption).
3. **Control plane** — single VPS for speed/self-host parity (recommended for MVP) vs Cloudflare Workers/D1/R2 ($0–5/mo, more vendor coupling).
4. **Crowd IPv4 pricing** — Launch Pack at **$9–19 one-time** (cost ~$0.60–$1.20) vs included in Founder plan; this determines how much ephemeral fleet you run.
5. **First target audience** — Next.js/Vercel founders vs Lovable/Bolt-style no-code builders. The product works for both, but launch content and verification UX differ.

## Deliverables in this folder

| File | What it is |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Deep design: modes, engine, IP binding, control plane, report, safety, OSS repo |
| [docs/COST-MODEL.md](docs/COST-MODEL.md) | Provider prices, scenarios, per-test and per-IP costs, unit economics |
| [docs/MVP-ROADMAP.md](docs/MVP-ROADMAP.md) | Validation spikes, 2–4 week build plan, launch checklist, metrics |
| [docs/LAUNCH-PLAYBOOK.md](docs/LAUNCH-PLAYBOOK.md) | Positioning, names, README/assets, channel plan, monetization |
| [cost-calculator.html](cost-calculator.html) | Interactive cost model (open in a browser) |
| [sample-report.html](sample-report.html) | Illustrative report UI — what the founder sees |
| [../../public/preview-report.png](../../public/preview-report.png) | Screenshot of the sample report |
| [spikes/](spikes/) | Preliminary harnesses: browser concurrency, per-context egress proxy (validated locally); next are cloud `/64` and 40-VM spikes |
| [research/](research/) | Raw research notes with sources (infra, IP/proxies/legal, tools/methodology, market/launch) |
