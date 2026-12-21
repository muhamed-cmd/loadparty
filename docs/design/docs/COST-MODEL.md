# Crowdload — Cost model

**Observed:** 2026-12-18. Prices are list prices excluding VAT unless noted. Cloud prices and stock change; **re-check in the console before committing**. Interactive version: [cost-calculator.html](../cost-calculator.html).

**Bottom line**

- **Validate for $0–15/month**, mostly on local CLI + free tiers.
- **Hosted beta with 40 real browsers from 2 regions: ~$50–70/month** (EU 16 GB + US 4 GB + control plane). With Oracle Always Free covering one region, **~$30–35/month**.
- **3 regions: ~$70–95/month**. **Hybrid 100–500 VUs: ~$80–150/month**.
- **Guaranteed 40 unique IPv4s per test: ~$0.30–$1.10 per run** (typical **~$0.56** on Vultr 2 GB hourly). At >100 crowd runs/month, an owned `/27` IPv4 block can win.
- **Marginal cost of a normal 40-browser run on owned probes: <$0.10–$0.17** fully loaded; the expensive part of the business is guaranteed IPv4 diversity, not load.

---

## 1. Verified price inputs

### 1.1 Compute (browser probes)

| Provider / plan | Specs | Monthly | Hourly | Regions | Notes |
|---|---|---|---|---|---|
| **Hetzner CAX31** | 8 Ampere vCPU / 16 GB / 160 GB | **€21.49** | €0.0344 | EU (NBG1/HEL1) | Best price for 40 browser contexts; **stock was flaky at research time** ("not available") |
| **Hetzner CAX21** | 4 vCPU / 8 GB / 80 GB | €10.99 | €0.0176 | EU | Good for ~15–20 contexts |
| **Hetzner CAX11** | 2 vCPU / 4 GB / 40 GB | €6.49 | €0.0104 | EU | ~6–10 light contexts; okay for crowd 1 visitor/VM |
| **Hetzner CPX32** | 4 AMD vCPU / 8 GB / 160 GB | €30.49 | €0.0489 | EU | Fallback if CAX unavailable |
| **Hetzner CPX22** | 2 AMD vCPU / 4 GB / 80 GB | €16.99 | €0.0272 | EU | Fallback |
| **Hetzner CPX02** | 1 vCPU / 1 GB / 20 GB | €5.49 | €0.0088 | EU; SIN €7.99 | Good control-plane VPS; not for browsers |
| **Hetzner US** | e.g. CPX21 4 GB / CPX31 8 GB / CPX41 16 GB | €32.49 / €62.99 / €120.99 | — | HIL (US West) | Expensive vs EU; check locations |
| **Vultr 2 GB** | 1 vCPU / 2 GB | **$10** | **$0.014** | 30+ incl. US, EU, APAC | Safe minimum for 1 full browser; 40 VMs = **$0.56/hr** |
| **Vultr 1 GB** | 1 vCPU / 1 GB | $5 | $0.007 | 30+ | Chromium tight; validate; 40 VMs = $0.28/hr |
| **Vultr 4 GB** | 2 vCPU / 4 GB | $20 | $0.027 | 30+ | ~6–10 contexts; good regional worker |
| **Vultr 8 GB** | 4 vCPU / 8 GB | $40 | $0.055 | 30+ | ~15–20 contexts; US/APAC worker |
| **Vultr 16 GB** | 6 vCPU / 16 GB | $80 | $0.110 | 30+ | 30–40 contexts if Hetzner unavailable |
| **Oracle Always Free** | 2 OCPU / 12 GB ARM + 2× AMD micro (1 GB) | **$0** | — | Home region only | 10 TB egress; capacity roulette, idle reclamation; 2 OCPU is CPU-tight for 40 browsers |
| **DigitalOcean** | ~$6–48/mo for 1–8 GB | — | per-second (min 60 s) | 12+ | **Only `/124` IPv6 (16 addrs)**; fine for probes, not IPv6 crowd |
| **Fly.io** | 256 MB $2.19; 1 GB ~$6.70 | — | per-second | ~35 | Egress IPv4 shared/anycast; poor for unique IPs; good tiny control plane |
| **Scaleway STARDUST1-S** | 1 GB / 1 vCPU | €0.43 + IPv4 ~€3.72 | — | EU | Ultra-cheap control plane; 100 Mbps NIC; not for browser load |
| **AWS EC2 Spot** | t3.micro 1 GB / t4g 2 GB | — | ~$0.002–0.010 + IPv4 $0.005 | Many | Cheap for fleet, but quotas/IAM/orchestration overhead; spot interruption; more setup |

**Hetzner notes (observed):** traffic included ≥20 TB on EU plans (US plans 1–5 TB, Singapore 0.5 TB); primary IPv4 €0.50/mo; free routed IPv6 `/64`; hourly billing with monthly cap; default project limits often ~10 servers (request increase). Several plans showed "currently unavailable" on 2026-12-18 — treat Hetzner as preferred *when stocked*, build provider-agnostic.

**Vultr plans** were read from the public plans API (`api.vultr.com/v2/plans`); prices shown are base; some locations may differ. Vultr's 40 × 2 GB ephemeral fleet = **$0.56/hour**, which is the cleanest "40 unique IPv4s for a launch test" cost we found.

### 1.2 Control plane, storage, bandwidth

| Item | Choice | Cost | Notes |
|---|---|---|---|
| Control-plane VPS | Hetzner CPX02 (€5.49) / Vultr 1 GB ($5) / Fly 1 GB (~$6.70) / Scaleway (~€4.15) | **€4–7/mo** | API + SQLite + SSE + report builder; enough for early traffic |
| Alternative control plane | Cloudflare Workers + D1 + R2 + Queues | **$0–5/mo** | Free: 100K req/day, D1 5 GB, R2 10 GB + free egress; more vendor coupling |
| Artifact storage | Cloudflare R2 | **$0** for ≤10 GB, then $0.015/GB-mo; **egress free** | ~2–5 MB/run (JSON + screenshots); 1,000 runs ≈ 2–5 GB |
| Bandwidth (probes) | Included on Hetzner (20 TB EU), Vultr, Oracle (10 TB), most VPS | **$0** at our scale | 40 visitors × 3 MB = **120 MB/run**; 1,000 runs = 120 GB (~0.6% of Hetzner EU allowance) |
| Domain | `.com`/`.dev` | ~$10–15/yr | |
| Email | Resend/Postmark free tier | $0 | 3K/mo free |
| GitHub / CI | Free / Actions minutes | $0 | Don't generate load from Actions |
| Payments | Polar/Lemon Squeezy (MoR) vs Stripe | ~5%+ or 2.9%+$0.30 | MoR handles EU VAT; decide when charging |
| Total fixed overhead (no compute) | | **~€6–8/mo** | |

---

## 2. Reference scenarios

Assumes 40 **real browser** visitors, 70/30 desktop/mobile, 30 s ramp + 2 min hold; ~2–4 MB pages; 12 GB/8 vCPU for 40 contexts; 8 GB/4 vCPU for ~15–20; 4 GB/2 vCPU for ~6–10. Prices from §1. Add ~€6 control plane + ~$0.20–$1 R2 unless noted.

| Scenario | Configuration | Fixed/month | Capacity / notes |
|---|---|---|---|
| **A. Weekend validation** | Local CLI + Cloudflare free + Oracle Always Free (12 GB, one region) + ephemeral crowd VMs on demand | **$0–15** | One region; 40 browsers only if CPU/memory behave on 2 OCPU; signup/capacity risk; use for demos and price validation |
| **B. Lean single-region hosted** | Hetzner CAX31 16 GB (EU) + control VPS + R2 | **~€27–36 (~$31–42)** | 40 browsers in EU; 1 IPv4 (+ up to 40 IPv6 if target has AAAA); good for first beta |
| **C. Recommended 2-region hosted** ⭐ | EU Hetzner CAX31 16 GB (€21.49) + US Vultr 4 GB ($20) + control €5.49 + R2 (~$0.30) — distribution ~28 EU / 12 US | **~€27 + $20 ≈ $51** | All 40 browsers; 2 IPv4s; up to 40 IPv6 where supported; US 4 GB is tight → cap ~10–12 US sessions |
| **C'. 2-region, safer split** | EU CAX31 16 GB (€21.49) + US Vultr 8 GB ($40) + control €5.49 + R2 | **~€27 + $40 ≈ $71** | 20/20 split; both boxes comfortable |
| **C''. 2-region with Oracle free** | EU CAX31 16 GB (€21.49) + Oracle A1 12 GB in US ($0, if available) + control €5.49 + R2 | **~€27–33 (~$31–38)** | Best case; Oracle capacity/idle risk; 2 OCPU for ~15 US browsers |
| **D. 3-region hosted** | EU CAX31 16 GB (€21.49, 20 visitors) + US Vultr 8 GB ($40, 12) + APAC Vultr 4 GB ($20, 8) + control €5.49 + R2 | **~€27 + $60 ≈ $91** | 3-region coverage; APAC 4 GB handles ~6–8 light contexts |
| **D'. Lean 3-region** | EU CAX31 16 GB (€21.49, 24) + US Vultr 4 GB ($20, 10) + APAC Vultr 4 GB ($20, 6) + control + R2 | **~€27 + $40 ≈ $71** | Tight regional boxes; fine for light landing pages; validate |
| **E. Hybrid 100–500 VUs** | Same as D + record/replay HTTP engine on probes; 10–12 browser VUs + 100–500 protocol VUs | **~$85–150** | Browser VUs unchanged; HTTP VUs cheap; egress still small (500 × 3 MB = 1.5 GB/run; 1,000 runs = 1.5 TB — within Hetzner EU 20 TB; check US/APAC allowances) |
| **F. Full-browser 200 visitors** | 4–6 × 16 GB workers or 40-VM fleet | **$200+/mo or ~$0.60/run** | Not recommended as a default; hybrid is better value |

**Ramp/region notes:** region visitor distribution is configurable. For a US-heavy audience, flip C: US 16 GB ($80) + EU 8 GB (€10.99 or Vultr $40) ≈ $100/mo; or start with US-only + EU on demand. Don't pay for APAC always-on until you have APAC users or launch content; spin an APAC VM hourly for a test (~€0.03–$0.03/hr) or use the Crowd fleet.

**Why not cram 40 browsers into 8 GB?** 40 contexts ≈ 5–10 GB RAM plus OS/browser overhead and 8+ vCPU; on 8 GB you will hit swapping/OOM or CPU saturation, producing **false slowness** and unreliable CWV. Saving €10/mo at the cost of bad measurements is the worst trade in this product. Use 16 GB for 40, or split across 2–4 boxes.

---

## 3. Crowd mode: guaranteed 40 unique IPv4s

### 3.1 Ephemeral VM fleet (recommended for MVP and low/medium volume)

| Provider / size | Hourly | 40 VMs × 1 hr (min billing) | Boot/notes |
|---|---|---|---|
| **Vultr 2 GB** | $0.014 | **$0.56** | Recommended; 1 browser/VM comfortable; snapshot deploy; 30+ regions; API quotas to verify |
| Vultr 1 GB | $0.007 | $0.28 | Tight for Chromium; validate; light pages only |
| Vultr 4 GB | $0.027 | $1.08 | Comfortable; can also run a second visitor (then fewer unique IPs) |
| Hetzner CAX11 4 GB | €0.0104 | **€0.42** | ~€0.50 incl. VAT; best value if stock + quota (40 servers) secured; EU only for CAX |
| Hetzner CPX22 4 GB | €0.0272 | €1.09 | EU |
| AWS EC2 Spot t3.micro + IPv4 | ~$0.010/hr all-in | ~$0.40 | ~$0.30–$0.50; more setup; spot interruption; quotas |
| Owned `/27` block (32 IPv4s) + 16 GB probe + control | — | **~€65–85/mo fixed** | OVHcloud additional IPv4 ≈ €1.50/IP/mo historically; `/27` ≈ €48/mo (2022 list; verify current + justification); 32 IPs → 30/40 range; unlimited runs; no boot overhead |

**Cost per crowd run:** typical **$0.56 (Vultr 2 GB)**; range **$0.30–$1.10**; add report/control ~$0.01–$0.03. Fleet setup takes **~1–3 min** (pre-baked snapshot; do not install Chromium at boot). At 1,000 runs/month, ephemeral fleet = $560; owned `/27` fixed ~€65–85/mo is far cheaper — crossover around **100–150 runs/month**.

**Crowd + regions:** 40 VMs can be spread across US/EU/APAC (e.g., 20 US / 12 EU / 8 APAC) → **40 unique IPv4s and 3 regions** for ~$0.56/run. This is the cleanest "40 visitors from 40 IPs" story and works for Vercel/Netlify/IPv4-only targets.

**ToS:** You are running your own VMs; cloud providers allow load testing of your own/authorized targets; respect quotas and fair use. No proxy-provider AUP issue. VMs must be destroyed after the run (orphan sweeper + hard cap).

### 3.2 Proxies: cheap on paper, risky in practice

| Option | List price | Cost for 40 visitors | Verdict |
|---|---|---|---|
| Datacenter shared proxies (e.g., Webshare 100 IPs) | $2.99/mo (~$0.03/IP) | ~$0.01–$0.05/run | **Do not bundle:** [Webshare prohibits stress/load testing](https://help.webshare.io/en/articles/9987853-restricted-activities-with-webshare-proxies) without written consent; other providers have similar clauses. Support BYOP only with user confirmation. Shared IPs may be pre-blocked. |
| ISP / static residential | ~$0.23–$1.80/IP/mo | $9–72/mo for 40 IPs | Residential-ASN, but providers often prohibit load testing; still detectable as proxy pools; BYOP only |
| Rotating residential | $1.40–$8.40/GB | **$0.17–$1.00** for 120 MB (1 page) to **$1.40–$8.40** for ~1 GB (multi-page) | Only option that looks Residential to strict WAF; expensive, ToS/ethics sensitive; Cloudflare detects proxy pools; not for performance baseline |
| Mobile | ~$5–$8.40/GB | $0.60–$8.40/run | Rarely justified; skip |

**Conclusion:** proxies are **not** the cheapest effective path once ToS and quality are included. Own ephemeral VMs (clean IPv4s, ~$0.56/run) beat them for load/identity tests. Residential realism is a Phase 3 community/BYOP feature, not an MVP cost line.

### 3.3 IPv6 `/64`: the ~$0 marginal option (with caveats)

- One Hetzner/Vultr/Oracle probe includes a routed `/64`; binding 40 addresses costs **$0** extra.
- **Works only if the target has AAAA.** Cloudflare Pages/Cloudflare-proxied sites, Lovable domains with AAAA, Netlify DNS, and IPv6-enabled VPSs work. **Vercel custom domains do not serve IPv6** (Dec 2026 docs). 
- Cloudflare/Fastly rate limiters treat a `/64` as one client; analytics may filter datacenter IPs; all 40 share one ASN/geo. It is a cheap *unique-address* mode, not a *real audience* or edge-rate-limit test.
- Marginal infra cost: €0; optional Crowd IPv4 for targets/use cases where it matters.

---

## 4. Unit economics & pricing

### 4.1 Cost to serve

| Run type | Infra cost | Basis |
|---|---|---|
| Launch test (40 browsers, owned 2-region probes) | **~$0.03–$0.10** compute + storage | 1 hr share of ~$51/mo compute ≈ $0.07; 3-min test; R2 ~$0.01; fully loaded at 300 runs/mo ≈ **$0.17**; at 1,000 runs/mo ≈ **$0.05–0.07** |
| 3-region Launch test | ~$0.04–$0.12 | 1 hr share of ~$91/mo ≈ $0.12 |
| Crowd 40 IPv4 test | **~$0.57–$0.65** | 40 × Vultr 2 GB hourly $0.56 + report/control |
| Hybrid 200 VUs | ~$0.10–$0.20 | Same probes; HTTP VUs negligible compute; 120–600 MB egress included |
| Free user (3 Launch tests/mo) | ~$0.15–$0.35 | Fixed infra dominated by concurrency/queue; cap signups and queue during launch spikes |

### 4.2 Suggested tiers (validate willingness to pay)

| Tier | Price | Includes | Cost floor | Margin |
|---|---|---|---|---|
| **OSS / local** | $0 | CLI, probe agent, self-host, report; BYO cloud/proxies | $0 | Adoption |
| **Free hosted** | $0 | 3 Launch tests/month (40 visitors, 2 regions, 2–3 min), 1 sandbox/domain; queue; 30-day retention; public share opt-in; datacenter IPs (IPv6 `/64` where supported) | ~$0.15–$0.35/user/mo | Growth loop / HN tryability |
| **Launch Pack** | **$9–19 one-time** | One hero run: 40 unique IPv4s Crowd mode (or 100–200 hybrid visitors), 5 min, private report, copy-paste AI fix prompts, one re-test, PDF/Markdown | ~$0.60–$1.20 | ~90%+; impulse buy before a launch |
| **Founder** | **$19–29/mo** | Scheduled/weekly checks, 3–5 sites, history/trends, alerts (email/Slack/webhook), CI budgets, Launch Packs included | ~$2–5/mo used | Retention |
| **Scale add-on** | **$29–49/mo** | Hybrid 100–500 VUs, step ramp, priority queue | ~$2–5/mo used | Later / if pulled |
| **Agency / teams** | $49–99/mo | 10 domains, white-label report, 30 tests, API | ~$3–6 | Later |

- **Break-even:** ~$51/mo fixed → **3 Founder users at $19/mo**, or **3 Launch Packs at $19** (6 at $9), or ~6 Crowd runs at $9. Very achievable for a niche dev tool.
- **Free-tier guardrail:** if signups spike from a social post, queue jobs and cap free tests (3/month, or 1/day for launch week) rather than letting fixed costs scale unbounded; offer "bring your own cloud" for heavy free users.
- **Paid Crowd validation:** the ~$0.60 cost makes $9–19 Launch Pack pricing easy to defend; test price sensitivity (maybe $9 launch special, $19 standard). Do not bundle residential proxies unless you have written provider approval and a real cost model; residential adds ~$0.40–$1.60/test at 120–200 MB and carries AUP/detection risk.

### 4.3 Cost risks & controls

| Risk | Impact | Control |
|---|---|---|
| Hetzner stock/price changes | +€10–40/mo or unavailable | Provider-agnostic probes; Vultr fallback; Oracle free; re-check prices quarterly |
| Oracle A1 capacity/idle reclamation | Worker disappears | Health checks; paid fallback; don't make Oracle the only probe for paid tests |
| Crowd fleet orphan VMs / quota | Runaway bill | Tagged instances, hard TTL, orphan sweeper, budget alerts, max fleet size, provider spend caps |
| 500-VU tests on many regions | Egress/CPU | Hybrid by default; RPS/visitors caps; per-run egress estimate; queue |
| Free-tier abuse / viral spike | Cost + abuse | Quotas, verification, sandbox caps, queue, global concurrency; rate limits |
| Snapshot/trace storage | Storage creep | Store summaries + 1 screenshot, not raw HAR/traces by default; 30–90 day expiry |

---

## 5. Recommended cheapest-effective plan

1. **Week 0 (spike):** Local CLI + 1 hourly Hetzner/Vultr 16 GB VM for 2–3 hours (~€0.05–$0.12) to validate 40 contexts and IPv6 binding; 40 hourly Vultr 2 GB VMs once (~$0.56) to validate Crowd fleet. **Total: <$5.**
2. **Private beta:** Oracle Always Free (or local) + Cloudflare Pages/Workers free + R2 → **$0–10/mo**; add a 16 GB EU probe only if Oracle CPU/memory fails (€21.49/mo).
3. **Public launch:** EU 16 GB (€21.49) + US 4 GB ($20) + control VPS (€5.49) + R2 → **~$51/mo**; Crowd add-on per paid run (~$0.56 cost). Add US 8 GB / APAC 4 GB when demand or content requires (→ ~$70–95/mo).
4. **Owned IPv4 block** when Crowd runs exceed ~100–150/month; **APAC always-on** when APAC users justify it; **more workers** only when queue times exceed ~10 min.

**The cheapest high-quality combination is not "free":** paying ~$20–50/mo for clean probes with enough RAM is what makes the measurements trustworthy. Save money on regions (2 first), control plane (single VPS), and crowd IPs (ephemeral, paid per run), not on measurement quality.

---

## 6. Sources

- Hetzner Cloud pricing (plans, incl. observed 2026 prices/stock): <https://www.hetzner.com/cloud/> , <https://www.hetzner.com/cloud/cost-optimized/> , <https://www.hetzner.com/cloud/regular-performance/>
- Hetzner IPv4/IP pricing: <https://docs.hetzner.com/general/infrastructure-and-availability/ipv4-pricing/>
- Oracle Cloud Always Free: <https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm>
- Vultr plans and prices (API read 2026-12-18): <https://api.vultr.com/v2/plans>
- Fly.io pricing: <https://docs.fly.io/about/pricing>
- Cloudflare R2 / D1 / Workers pricing: <https://developers.cloudflare.com/r2/pricing/> , <https://developers.cloudflare.com/d1/platform/pricing/> , <https://developers.cloudflare.com/workers/platform/pricing/>
- DigitalOcean IPv6 limits (`/124`): <https://docs.digitalocean.com/products/networking/ipv6/details/limits/>
- OVHcloud additional IPv4 pricing (2022 list; verify current): <https://blog.ovhcloud.com/en/posts/additional-ipv4-new-pricing/>
- Proxy pricing/ToS: <https://help.webshare.io/en/articles/9987853-restricted-activities-with-webshare-proxies> , <https://www.webshare.io/pricing> , <https://iproyal.com/residential-proxies/> , <https://brightdata.com/lp/compliant-residential-proxy> , <https://oxylabs.io/pricing/residential-proxy-pool>
- Vercel IPv6 limitation: <https://vercel.com/docs/domains/troubleshooting#ipv6-support>
- Cloudflare IPv6 `/64` rate-limit aggregation: <https://developers.cloudflare.com/waf/reference/legacy/old-rate-limiting/>
- GitHub Actions terms: <https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features>

Raw research with additional citations: [research/01-infra-costs.md](../research/01-infra-costs.md), [research/02-ip-diversity-proxies-legal.md](../research/02-ip-diversity-proxies-legal.md).
