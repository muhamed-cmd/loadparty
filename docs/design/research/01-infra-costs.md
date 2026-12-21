# Infrastructure Costs & Feasibility — Crowd Load Test

**Scope:** cheapest reliable infra to run (a) browser load-generator agents and (b) a control plane for an open-source website load-testing tool (30–40 concurrent visitors, extendable to 100s; real-browser Core Web Vitals + HTTP latency/errors; different source IPs).
**Research date:** 2026-12-18. Prices are per official pages/docs fetched live unless flagged. Treat exact cents as "verify in console" — Hetzner in particular renumbered lines after its 2026 price adjustments.

---

## TL;DR recommendation

- **Load generators:** one or a few **Hetzner Cloud** shared VMs (CX/CPX/CAX) running 30–40 headless browsers, using the free **IPv6 /64** for source-IP diversity *when the target is IPv6-reachable*. For IPv4-only targets, use a small **ephemeral fleet** of tiny VMs (Hetzner hourly / Vultr / EC2 Spot), each with its own IPv4.
- **Control plane:** **Cloudflare Workers + D1 + R2 + Queues** = $0/mo, with free R2 egress for shareable reports/screenshots. Fallback: one Hetzner CX22 + SQLite + R2/S3 ≈ €6/mo.
- **MVP cost:** ~€6–13/mo all-in for 40 concurrent browser VUs.
- **Why not serverless for the generators:** serverless (Lambda/Cloud Run/Workers/Vercel) has shared egress IPs, short timeouts, no long-lived browser, and ToS/anti-abuse friction. Use it for the *control plane*, not the *generators*.

---

## 1. Provider comparison table

| Provider / plan | Monthly price | RAM / vCPU | Regions | Egress | IPv4 / IPv6 | Caveats |
|---|---|---|---|---|---|---|
| **Hetzner CX23** (Cost-Optimized) | €5.99 (€0.0096/hr) | 4 GB / 2 vCPU (shared Intel/AMD) | eu-central (FSN1/NBG1/HEL1), ap-southeast (SIN), us-east (ASH), us-west (HIL) | 20 TB included EU (€1/TB over); SIN 0.5 TB (€7.40/TB) | Primary IPv4 €0.50/mo; free **/64 IPv6** | "Cost-Optimized" stock limited; hourly billed, monthly cap |
| **Hetzner CAX11** (Ampere ARM) | €6.49 (€0.0104/hr) | 4 GB / 2 vCPU (Ampere) | same as CX | 20 TB included EU | same | ARM; check Chromium/Playwright image support (now standard) |
| **Hetzner CPX02** (Regular Perf, "New") | €5.49 (€0.0088/hr) | 1 GB / 1 vCPU (AMD) | eu-central, SIN | 20 TB EU / 0.5 TB SIN | same | smallest/cheapest current CPX; may be too little RAM for browsers |
| **Oracle Always Free** | **$0** | up to **2 OCPU + 12 GB** (Ampere A1 Flex, split 2×) + 2× AMD micro (1/8 OCPU + 1 GB) | home region only (you choose at signup) | **10 TB/mo outbound** | IPv4 + IPv6 (**/64** VCN prefix) | credit card + phone required; A1 frequently "out of host capacity"; idle reclamation (<20% util / 7 days) |
| **Fly.io** shared-cpu-1x | $2.19 (256 MB) / ~$3.19 (512 MB, flag) / $6.70 (1 GB) | 256 MB–1 GB / 1 shared vCPU | ~35 regions | $0.02/GB (NA/EU), $0.04/GB (APAC/SA) | 1 dedicated IPv4 + IPv6 per app | Free plan: $1 credit no card (5-min runtime/Machine), $5/mo w/ card, ≤3 Machines |
| **Vultr** Regular 512 MB | $3.50 ($0.005/hr); IPv6-only $2.50 | 512 MB / 1 vCPU | 32+ DCs | 0.5 TB included | 1 IPv4 + **/64 IPv6** per instance | hourly billing; regional price variance |
| **DigitalOcean** Basic | ~$4 (512 MB / 1 vCPU) | 512 MB / 1 vCPU | 12+ regions | 500 GB included, $0.01/GB over | 1 IPv4 + **/124 (16 IPv6 addrs)** | per-second billing (min 60 s / $0.01) since 2026-01; IPv6 block too small for wide source diversity |
| **OVHcloud** VPS-1 / Starter | ~€3.81–4.54 | ~2 GB / 1–2 vCPU (specs vary) | EU + CA + SG | ~"unlimited" (fair-use) | IPv4 + IPv6 (verify /64) | specs/limits vary by line; verify live page |
| **Scaleway** STARDUST1-S | €0.43 (€0.0006/hr) | 1 GB / 1 vCPU | fr-par, pl-waw, nl-ams, etc. | **included** + IPv6 included | IPv4 extra ~€0.005/hr (~€3.72/mo); **/64 IPv6** | 100 Mbps NIC, shared CPU — fine for control plane, marginal for heavy browser load |
| **Scaleway** DEV1-S | ~€6.55 (2 GB / 2 vCPU, 200 Mbps) | 2 GB / 2 vCPU | same | included | same | mid-tier dev instance |

*(Hetzner CX/CPX/CAX "from" prices and exact renumbering should be confirmed in the console; Hetzner adjusted prices 2026-04-01 and 2026-06-15.)*

---

## 2. Hetzner Cloud (primary recommendation)

- **Lines:** Cost-Optimized (CX, Intel/AMD shared), Regular Performance (CPX, AMD shared), General Purpose (CCX, dedicated). Entry points: CX23 2 vCPU/4 GB/40 GB = **€5.99/mo**, CAX11 (Ampere) = **€6.49/mo**, CPX02 1 vCPU/1 GB = **€5.49/mo**. Hourly billed; bill never exceeds monthly cap.
- **Traffic:** ≥20 TB included on EU locations (overage €1/TB EU); Singapore 0.5 TB (€7.40/TB); US locations have different allowances — check per location.
- **IPv4:** Primary IPv4 **€0.50/mo** ($0.60); Floating IPv4 €3.00/mo. IPv6-only saves €0.50. ([IP pricing](https://docs.hetzner.com/general/infrastructure-and-availability/ipv4-pricing/))
- **IPv6:** every server gets a free **/64**, fully routed to the server → all addresses in it are usable as outbound source addresses.
- **Billing:** hourly; you can create/destroy per test.
- **Limits:** default ~10 servers/project (typical for new accounts), requestable to 30+ servers / 200 vCPUs. Limits are per project; use the "Limits" tab / request change.
- **ToS / load testing:** Hetzner's AGB §7 (Acceptable Use / Fair Use) prohibits scanning **third-party** networks/IPs and "structurally unsuitable deployments that regularly generate peak loads and affect other customers." Load-testing **your own** (or authorized) sites is fine; unsolicited third-party load tests risk suspension. See [fair-use note](https://docs.hetzner.com/managed/webhosting/fair-use-web-hosting/) and the AGB.

**Takeaway:** Hetzner is the cheapest place to get a /64 and 20 TB egress; the entire 120 GB/month scenario is ~0.6% of the allowance (essentially free egress).

---

## 3. Oracle Cloud Always Free — what's actually free

Verified from the [Always Free docs](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm):

- **Compute:** Ampere A1 Flex (ARM) — first **1,500 OCPU-hours + 9,000 GB-hours/mo** free = **2 OCPUs + 12 GB RAM** (one 2-OCPU instance or two 1-OCPU/6 GB). Plus **2× AMD micro** (VM.Standard.E2.1.Micro, 1/8 OCPU + 1 GB, 50 Mbps).
- **Storage:** 200 GB block volume (min boot volume 47–50 GB each), 20 GB object storage, 5 volume backups.
- **Egress:** **10 TB/month** outbound free.
- **Networking:** VCNs support **IPv4 + IPv6** (min /64 prefix); 2 VCNs on free tier; 1 free 10 Mbps flexible load balancer.
- **Caveats:** signup needs credit card + phone (not charged unless you upgrade); free compute only in your **home region**; Ampere A1 frequently returns **"out of host capacity"** (retry AD/region); **idle reclamation** — instances <20% CPU/net/mem over 7 days may be reclaimed.
- **ToS:** OCI load-testing stance is not prominent in the free-tier docs; general OCI AUP applies (no attacks on third parties). ARM means you must ensure your Chromium/Playwright binaries run on aarch64 (they do, as of current Playwright).

**Takeaway:** genuinely $0 for a small always-on generator pool (2 A1 cores / 12 GB can run ~15–25 headless browsers) + a free control plane, but signup friction, capacity roulette, and ARM make it a "nice-to-have," not a dependable primary.

---

## 4. Fly.io / Vultr / DigitalOcean / OVHcloud / Scaleway

- **Fly.io:** shared-cpu-1x at 256 MB = **$2.19/mo** ($0.0030/hr), 1 GB = **$6.70/mo**; billed per second; egress $0.02/GB (NA/EU). Free plan = $1 credit (no card, 5-min Machine runtime) or **$5/mo usage with a card**, ≤3 Machines. IPv6 is per-app (dedicated), not a routable /64 pool per instance — **poor for source-IP diversity**. Great as a cheap control-plane host.
- **Vultr:** Regular 512 MB = $3.50/mo ($0.005/hr), IPv6-only $2.50/mo; **/64 IPv6 per instance** (verified in docs); 32+ DCs; hourly billing. Strong choice for ephemeral IPv4/IPv6 fleets.
- **DigitalOcean:** per-second billing since 2026-01; ~$4/mo Basic with IPv4; **IPv6 = /124 = 16 addresses per droplet** (not /64) → inadequate for wide source diversity; 500 GB egress included, $0.01/GB over.
- **OVHcloud:** VPS entry ~€3.81–4.54/mo; specs/limits vary by line; IPv6 included (verify /64). Not a strong value vs Hetzner for this use case.
- **Scaleway:** STARDUST1-S **€0.43/mo** (1 GB, 100 Mbps) is the cheapest verified VPS; egress + **/64 IPv6 included**; public IPv4 extra ~€3.72/mo. Excellent ultra-cheap control plane / tiny generator; 100 Mbps NIC and shared CPU cap browser throughput.

---

## 5. Serverless / serverless-ish options — suitability

| Option | As load generator? | As control plane? | Source-IP behavior | Duration limits | Key cost | ToS risk |
|---|---|---|---|---|---|---|
| **AWS Lambda** | Weak — no long-lived browser, cold starts; source IP = VPC NAT | OK | NAT gateway / shared egress; not per-request distinct | 15 min default (900 s); up to 90 min async | $0.20/M req + $0.0000166667/GB-s (Arm ~20% cheaper) | AWS stress-test policy applies |
| **AWS EC2 Spot** | **Strong** — full VMs, distinct IPv4 | OK (overkill) | per-instance IPv4 | no limit | t3.nano $0.0052/hr on-demand → **spot ~$0.0017/hr**; t4g.nano $0.0042/hr → spot ~$0.0012/hr | standard AWS; spot interruption |
| **AWS Fargate** | OK (browser containers) | OK | per-task ENI/IP | task-level | ~$0.04/vCPU-hr + ~$0.0044/GB-hr | standard AWS |
| **Google Cloud Run** | Moderate — shared egress IPs, browser containers OK | OK | shared pool | 60 min (services); ≤8 vCPU/32 GB | ~$0.000018/vCPU-s + $0.000002/GiB-s; free tier 240K vCPU-s + 2M req/mo | GCP AUP (no unauthorized access) |
| **Cloudflare Workers** | **No** — source IP = CF edge; free 1,000 req/min; anti-abuse/DDoS triggers | **Excellent** | CF edge IPs | CPU 30 s (Workers paid) | 100K req/day free | AUP; not for load generation |
| **Vercel functions** | **No** | Marginal | shared | 300 s (Hobby), up to 800 s / 1800 s beta (Pro) | usage-based | AUP: no proxy/egress abuse |
| **Railway / Render** | No (shared egress, low CPU) | OK (low traffic) | shared | n/a | Railway $0/$5 + $0.05/GB; Render $7/web service | standard |
| **GitHub Actions runners** | **No** — explicitly restricted | No | shared NAT egress | 6 h/job hosted | free tier minutes | **see ToS below** |

### GitHub Actions ToS (verified verbatim, effective 2026-08-27)

From [GitHub Terms for Additional Products and Features](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features) (Actions section), regardless of self-hosted runners, Actions **should not be used for**:

> - Disrupting, gaining, or attempting to gain unauthorized access to, any service, device, data, account, or network…
> - Any activity that places a burden on our servers, where that burden is disproportionate to the benefits provided to users…
> - If using GitHub-hosted runners, any other activity unrelated to the production, testing, deployment, or publication of the software project…

Plus: *"You may only access and use GitHub Actions to develop and test your application(s)."*

**Conclusion:** GitHub-hosted runners are effectively disallowed as load generators (third-party targets are "unrelated" + "burden" clauses; even self-hosted is constrained). Do **not** build the generator on GitHub Actions.

---

## 6. Control plane options (queue tests, store reports/screenshots, share results)

| Option | Cost | Notes |
|---|---|---|
| **Cloudflare Workers + D1 + R2 + Queues** | **$0/mo** | Workers 100K req/day; D1 5 GB storage + 5M reads/day + 100K writes/day; R2 10 GB storage + 1M Class A + 10M Class B/mo, **egress free**; Queues $0.40/M ops (1M free). Overage: D1 $0.75/GB-mo + $0.001/M reads + $1/M writes; R2 $0.015/GB-mo. Best value; R2 free egress makes sharing reports/screenshots free. |
| **Hetzner CX22 + SQLite + R2/S3** | ~€6/mo | One box, no cold starts, simplest to reason about; push screenshots/reports to R2 (free egress) or Hetzner Object Storage. |
| **Supabase** | $0 free / $25 Pro | Free: 500 MB Postgres, 0.5 GB RAM, 2 active projects, **pauses after 1 week of inactivity**. Pro doesn't pause. |
| **Turso** (SQLite/libSQL) | $0 free / $5.99 Developer | Free: 5 GB storage, 100 DBs. |
| **Neon** (Postgres) | $0 free | Free: 1 GB storage, 100 projects, autosuspend. |
| **Fly.io** | $2.19–6.70/mo | Cheap container host; pair with LiteFS/SQLite or their managed Postgres. |

**Cheapest sane setup:** Cloudflare Workers + D1 (job queue/state) + R2 (reports/screenshots, free egress) + Queues (dispatch) for **$0/mo**, with a Hetzner VPS as the durable/stateful fallback if you outgrow D1's 5 GB.

---

## 7. Ephemeral VM fleet (launch ~40 tiny VMs for a 5–10 min test, then tear down)

Cost per 40-VM × 10-min run (0.167 hr):

| Provider | Instance | $/hr | Cost/test (40 × 10 min) | Practical limits |
|---|---|---|---|---|
| Hetzner | CX22 | €0.0096 | ~€0.064 | default ~10 servers/project → request increase for 40; pre-bake image |
| Vultr | 512 MB | $0.005 | ~$0.033 | per-account instance limits; 32+ DCs |
| AWS EC2 Spot | t3.nano | ~$0.0017 | ~$0.011 | spot interruptions; ~30–60 s provision; higher default limits |
| AWS EC2 Spot | t4g.nano (ARM) | ~$0.0012 | ~$0.008 | ARM only |
| Scaleway | STARDUST1-S | €0.0006 | ~€0.004 | 100 Mbps NIC; shared CPU — too weak for real browsers |

- **Hourly minimums:** all of the above bill hourly (Vultr/DigitalOcean/Hetzner) or per-second (AWS, min 60 s; DO min 60 s/$0.01). A 10-min test still bills ~1 hour on Hetzner/Vultr (hourly granularity), so effective cost = 1 hour × instance-hr-rate (i.e., 40 × €0.0096 ≈ **€0.38** on Hetzner, not €0.064 — unless you pack multiple VUs per VM).
- **Feasibility:** 40 tiny VMs are API-provisionable in ~1–3 min with a pre-baked snapshot (browser + agent preinstalled) — do **not** apt-install Chromium at boot. Hetzner/Vultr/EC2 all have robust APIs. The practical ceiling is the **default server quota** (Hetzner ~10 → request increase) and image warm-up time.
- **Better hybrid:** for 30–40 VUs you usually do **not** need 40 VMs. Pack ~8–10 browsers per 4 GB VM (Hetzner CX22/CAX11 or 2 GB Vultr) → 4–5 VMs. Reserve the "one VM per IP" model for IPv4 source-IP diversity on IPv4-only targets.

---

## 8. Bandwidth math & egress effect

- One 30–40 VU run on 1–5 MB pages: 40 VUs × 3 MB = **120 MB/run**. **1,000 runs/month = 120 GB/month** (plus ~1–3 MB of screenshots/report per run → ~1–3 GB/month more).
- **Hetzner:** 120 GB vs 20 TB allowance ≈ **0.6% → egress effectively free** (overage would only kick in at 20 TB).
- **Fly.io:** 120 GB × $0.02 = **$2.40/mo** (plus screenshots) — cheap but not free.
- **AWS:** 120 GB × ~$0.09 = **~$10.80/mo** egress — the priciest, and it adds up at 100–500 VU scale (500 VUs × 3 MB = 1.5 GB/run → 1.5 TB/mo ≈ $135/mo).
- **Cloudflare R2:** **egress is free** — ideal for serving shareable reports/screenshots; you pay only storage ($0.015/GB-mo, 10 GB free).
- **Screenshots/reports storage:** ~5–10 MB per run × 1,000 = 5–10 GB/mo. R2 ($0.15/GB over free tier) or Hetzner Object Storage (S3-compatible, low €/TB — verify current price) are cheapest.

**Effect on choices:** with Hetzner's 20 TB included, egress is a non-issue for the load generators; pick the *control plane's* storage/egress carefully — R2 (free egress) beats AWS S3 (paid egress) for public report sharing.

---

## 9. IPv6 /64 source-address binding — feasibility findings

- **Who gives a real /64 per server:** **Hetzner** (free, fully routed), **Vultr** (/64 per instance), **Scaleway** (/64 per instance, routed), **Oracle OCI** (VCN prefix min /64). **DigitalOcean does not** — /124 = 16 addresses per droplet.
- **Binding arbitrary outbound source addresses works** because the entire /64 is routed to the instance: add addresses to the interface (`ip -6 addr add <addr>/64 dev eth0`) and they become valid on-link source addresses. Hetzner community/docs confirm the whole subnet is usable ("the last 64 bits are free for you to pick from — everything in there will work"). [Hetzner netplan doc](https://docs.hetzner.com/robot/dedicated-server/network/network-configuration-with-netplan/) ("Server has a /64 IPv6 subnet for the HOST").
- **How to actually vary source IP per VU:** Chromium/Playwright expose **no source-IP flag**. Standard approaches: (1) put each VU in its own **Linux network namespace (netns)** with its own /64 source address and run the browser inside it; (2) run a tiny per-VU SOCKS/proxy that `bind()`s a distinct source address; (3) fewer, simpler: `curl`/HTTP-level checks can `--interface <ipv6>` directly (easy for latency/error checks, not for real-browser CWV).
- **Critical caveat — IPv4-only targets:** source-IP diversity via IPv6 only works if the **target resolves AAAA and is reachable over IPv6**. Many sites are IPv4-only. For those, the only way to get distinct source IPs is **distinct IPv4s** (Hetzner primary IPv4 €0.50/mo each + justification, Vultr 1 IPv4 per VM, or a fleet of VMs). Budget for this: IPv4 diversity is inherently more expensive than IPv6 diversity.
- **DNS/route requirements:** the VM's IPv6 default route must be on-link via the /64 (it is, automatically); no special DNS needed beyond AAAA reachability of the target. No provider-side "announcement" needed for addresses *within* your own routed /64 (unlike BGP for your own IP space).

**Bottom line:** IPv6 /64 source-IP diversity is real, free, and works on Hetzner/Vultr/Scaleway/OCI — but it's only half the solution; you still need an IPv4 story for IPv4-only targets.

---

## 10. Recommendations by budget tier

- **$0/mo (free):** Cloudflare Workers + D1 + R2 + Queues control plane ($0). Generators on **Oracle Always Free** (2 A1 OCPU/12 GB + 2 AMD micro + 10 TB egress) running ~15–25 headless browsers + IPv6 /64 diversity. *Caveats:* signup friction, A1 capacity roulette, ARM, idle reclamation.
- **~$5–15/mo (MVP, 40 concurrent browser visitors):** one **Hetzner CX22/CAX11 (€5.99/6.49)** or 2× CPX11-class VMs, always-on, running 40 headless browsers in netns with **IPv6 /64 source diversity**; control plane on Cloudflare free (or the same VPS). Add a second region for realism. ~€6–13/mo.
- **~$50–150/mo (1,000 tests/mo, 100–500 VUs):** a small always-on **Hetzner fleet** — e.g., 4–8× CX32/CPX31/CAX21 (~€14–40/mo each) or CPX11 × 8 — plus Cloudflare D1/R2 for state/reports. Egress negligible (20 TB included). ~€50–150/mo.
- **Per-test ephemeral fleet:** launch N tiny VMs per test, tear down after. Hetzner CX22 (€0.0096/hr) or Vultr ($0.005/hr) or EC2 Spot t3.nano (~$0.0017/hr). At hourly granularity, a 40-VM/10-min test ≈ **€0.38 (Hetzner) / $0.20 (Vultr) / $0.068 (Spot)** if 1 VU per VM — cheaper if you pack 8–10 VUs per 4 GB VM. Best for bursty 100–500 VU runs; requires pre-baked images and a limit increase for >10 Hetzner servers.

---

## 11. ToS clauses that matter

1. **GitHub Actions** — verbatim restriction (above): not for "disrupting… any service/network," not for "burden disproportionate to benefits," and (hosted) "unrelated to production/testing/deployment." **Do not use as generators.**
2. **Hetzner AGB §7 (AUP/Fair Use)** — prohibits third-party network/IP scanning and "structurally unsuitable deployments that regularly generate peak loads and affect other customers." Load tests must target sites you own or are authorized to test.
3. **AWS** — load testing is a "Network Stress Test"; AWS directs customers to its **Stress Test policy** (now under "Simulated Events") and requires it be against your own infrastructure; large-scale stress tests may require notification/approval. Third-party targets need written permission.
4. **Google Cloud AUP** — prohibits unauthorized access/intrusion; third-party load testing without permission is disallowed.
5. **Cloudflare Workers** — free plan ~1,000 req/min; load-testing through Workers may trip anti-abuse/DDoS protection; intended for *your* control plane, not for generating load against third parties.
6. **Vercel** — AUP prohibits proxy/egress abuse; functions not for load generation.
7. **Universal requirement (product implication):** every provider requires the load-test **target to be your own or explicitly authorized**. The product must gate tests on **ownership/consent** (e.g., DNS/verification token or explicit permission) to stay compliant.

---

## 12. Facts vs. uncertainties

**Verified (official pages/docs, 2026-12-18):**
- Hetzner CX23 €5.99/CAX11 €6.49/CPX02 €5.49, 20 TB EU egress, IPv4 €0.50/mo, /64 IPv6, hourly billing (hetzner.com/cloud).
- Oracle Always Free: 2 OCPU + 12 GB A1, 2× AMD micro, 200 GB block, 10 TB egress, /64 VCN IPv6, idle-reclamation + capacity caveats (docs.oracle.com).
- Fly.io shared-cpu-1x 256 MB $2.19 / 1 GB $6.70, egress $0.02/GB, free plan $5/mo (≤3 Machines) (docs.fly.io/about/pricing, /free-plan).
- Vultr 512 MB $3.50, /64 IPv6 per instance (docs.vultr.com).
- DigitalOcean /124 IPv6 (16 addrs), per-second billing (docs.digitalocean.com).
- Scaleway STARDUST1-S €0.43, /64 IPv6 + egress included, IPv4 extra (scaleway.com).
- Cloudflare D1/R2/Queues limits & pricing, R2 free egress (developers.cloudflare.com).
- Supabase free 500 MB + pause-after-1-week; Turso/Neon free tiers.
- GitHub Actions ToS verbatim restriction (github.com docs, effective 2026-08-27).
- AWS Lambda/Fargate/EC2-Spot price signals; AWS/GCP load-testing policy exists.

**Uncertain / to re-verify before committing budget:**
- Exact Hetzner CX/CPX/CAX **model renumbering** and per-location prices (post 2026 price adjustments) — confirm in the console.
- Fly.io **512 MB** exact price (~$3.19, interpolated).
- **OVHcloud** VPS-1 exact specs/IPv6 /64 — only secondary sources fetched.
- **Scaleway DEV1-S** exact price (fetched page showed ~€6.55 but layout ambiguous).
- **Hetzner Object Storage** current €/TB and egress policy (not fetched this pass).
- **AWS stress-test** current approval threshold (policy is now under "Simulated Events"; exact notification triggers not fetched).
- Whether your target Chromium build runs cleanly on **Ampere/ARM** (generally yes, but validate for your version).
- Per-account **default instance quotas** (Hetzner ~10, Vultr varies) — confirmed only via secondary sources.

---

## 13. Sources (accessed 2026-12-18)

- Hetzner Cloud pricing — https://www.hetzner.com/cloud/ , /cloud/cost-optimized/ , /cloud/regular-performance/
- Hetzner IP pricing — https://docs.hetzner.com/general/infrastructure-and-availability/ipv4-pricing/
- Hetzner traffic — https://docs.hetzner.com/robot/general/traffic/
- Hetzner fair use — https://docs.hetzner.com/managed/webhosting/fair-use-web-hosting/
- Hetzner netplan (IPv6 /64) — https://docs.hetzner.com/robot/dedicated-server/network/network-configuration-with-netplan/
- Oracle Always Free — https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm ; Free Tier signup — https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm ; IPv6 — https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/ipv6.htm
- Fly.io pricing — https://docs.fly.io/about/pricing ; free plan — https://docs.fly.io/about/free-plan
- Vultr IPv6/BGP — https://docs.vultr.com/configuring-bgp-on-vultr-with-openbsd.md ; API subnet /64
- DigitalOcean IPv6 — https://docs.digitalocean.com/products/networking/ipv6/how-to/configure-additional-addresses/ ; droplet pricing — https://www.digitalocean.com/pricing/droplets
- Scaleway virtual instances — https://www.scaleway.com/en/pricing/virtual-instances/ ; IPv6 — https://www.scaleway.com/en/blog/ipv6-the-future-proof-internet-protocol/ ; routed IPv6 /64 — scaleway docs-content
- Cloudflare D1/R2/Queues pricing — https://developers.cloudflare.com/d1/ , /r2/ , /queues/platform/pricing/
- Supabase pricing/compute — https://supabase.com/pricing , https://supabase.com/docs/guides/platform/compute-and-disk
- GitHub Actions ToS — https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features (effective 2026-08-27)
- AWS penetration/load-testing policy — https://aws.amazon.com/security/penetration-testing/
- AWS Lambda pricing — https://aws.amazon.com/lambda/pricing/ (rates via AWS Builder Center)
- Google Cloud Run pricing — https://cloud.google.com/run/pricing ; GCP AUP
- Vercel limits/plans — https://vercel.com/docs/limits , /docs/plans/hobby
- Railway/Render pricing — railway.com/pricing , render.com/pricing
