# IP Diversity, Proxies & Legal Guardrails for an OSS Load-Testing Tool

**Scope:** How an open-source website load-testing tool can realistically simulate 30–40 concurrent visitors from *different* source IPs, at the lowest cost, without legal/abuse exposure.
**Target user:** founders / vibe-coders testing their *own* sites (Next.js / Vite / SvelteKit on Vercel / Cloudflare / Netlify / small VPS).
**Access date for all sources:** 2026-12-18 (unless a source's own "last updated" date is cited).
**Legend:** ✅ = verified fact (cited to primary/secondary source) · ⚠️ = inference or reasonable engineering judgment · ❓ = uncertain / needs verification against the provider.

---

## 0. TL;DR — the defensible, cheap answer

1. **For performance / load / Web Vitals against your own site, you do NOT need "residential" IPs.** Datacenter IPs across a few regions (or, even cheaper, multiple IPv6 source addresses from one `/64` on a single VPS) are sufficient to saturate a 30–40 VU test and measure TTFB/LCP/CLS/INP. ✅
2. **For "many different source IPs" on the cheap, IPv6 `/64` source-address rotation is the single best lever** — but only against targets that serve IPv6, and it collapses to "one client" on CDNs that rate-limit by `/64` (Cloudflare, Fastly). ✅
3. **"Unique IP" ≠ "residential IP."** A unique IP defeats naive per-IP rate limits and exercises IP-based analytics counting; it does NOT defeat bot heuristics. A *residential* IP is the only thing that defeats residential-proxy detection (Cloudflare now ships this) and looks human to analytics — but it is expensive, ToS-sensitive, and overkill for most self-tests. ✅
4. **Bring-your-own-proxy (BYOP) / community probes is the right OSS strategy for *real* residential IPs** — it mirrors Globalping / RIPE Atlas / WebPageTest agents, and pushes abuse/liability to an explicit consent boundary. It is the only ethically sound way to get "real user" IPs. ⚠️
5. **The #1 legal guardrail is provable domain ownership/authorization** (DNS TXT / HTTP file, exactly like Loader.io). Everything else — caps, robots.txt, logging, user-agent, takedown — is secondary to that. Testing a site you don't own/control is a CFAA (US) / Computer Misuse Act (UK) risk, full stop. ✅

---

## 1. Ranked, costed "IP diversity menu" (free → premium)

Each row states **what it actually proves** and its **limitations**. Costs are indicative USD, accessed 2026-12-18.

### Tier 0 — Free: local machine + a single public IP
- **What:** run the tool from your laptop / one VPS / one GitHub Actions runner.
- **Cost:** $0.
- **Proves:** raw throughput, response time under load, basic error rate — *if* your site isn't behind a per-IP rate limiter that throttles you first.
- **Limitations:** 1 IP = 1 rate-limit bucket; can't test "N different visitors," per-IP caps, IP-based analytics dedup, or geo routing. ⚠️

### Tier 1 — Free/cheap: IPv6 `/64` source-address rotation (RECOMMENDED default for self-tests)
- **What:** one VPS with a routed `/64` (Hetzner, Vultr, Oracle) emitting 30–40 *different* IPv6 source addresses.
- **Cost:** one VPS ≈ $4–7/mo (Hetzner CX22 ≈ €3.79/mo; Vultr ~$2.5–5/mo). Marginal cost per "IP" ≈ $0. ✅
- **Proves:** unique-IP behavior on IPv6-enabled targets; exercises your app's per-IP counters, IPv6 geo/analytics, and whether IPv6 is even served correctly (a real regression many teams miss).
- **Limitations:** ❌ collapses to a single client on any limiter that keys IPv6 by `/64` (Cloudflare, Fastly) or `/48` (Let's Encrypt); ❌ many analytics tools (Plausible) will still drop datacenter-range IPv6 as bot traffic; ❌ does not defeat residential-proxy detection. See §2.

### Tier 2 — Cheap: datacenter proxies / multi-region VPS fleet
- **What:** N datacenter IPs via a cheap proxy provider, or N tiny VPSes in different regions.
- **Cost:** Webshare 100 shared DC proxies ≈ **$2.99/mo (~$0.03/IP)**; 10 free forever (1 GB/mo). ✅ 40 IPs ≈ $1.20/mo shared.
- **Proves:** distinct IPv4 source IPs across regions; realistic geo-latency spread; defeats naive per-IPv4 rate limits; correct behavior when analytics counts distinct IPs.
- **Limitations:** ⚠️ datacenter ranges are flagged by Plausible (≈40,800 ranges), some WAFs, and Cloudflare bot heuristics; ⚠️ "shared" proxy IPs may be pre-blocked; ❌ will NOT look like residential users.

### Tier 3 — Mid: ISP / static-residential (sticky "real-looking" IPs)
- **What:** a small pool of *static* residential (ISP) IPs, one per simulated visitor, sticky for the test.
- **Cost:** Webshare ISP from **~$0.23–0.30/IP** (dedicated); IPRoyal ISP/static ≈ $1.80/IP. 40 IPs ≈ $9–72/mo depending on provider and stickiness. ✅
- **Proves:** IPs that are *residential-ASN* and not on datacenter blocklists — much closer to "real visitor" from the analytics/WAF perspective, while staying cheap-ish and controllable.
- **Limitations:** ⚠️ still ASN-visible as a proxy if the provider's ranges are cataloged (Cloudflare's residential-proxy detection targets exactly these pools); ⚠️ static IPs can share reputation; ⚠️ providers' AUPs may restrict "load/stress testing" (see §4).

### Tier 4 — Premium: rotating residential (per-GB)
- **What:** large residential pool, rotate per request or sticky session; also mobile (4G/5G) at a premium.
- **Cost (residential, per GB):** Webshare ~$1.40–3.50/GB · IPRoyal $7/GB (1 GB) → $1.75/GB (bulk) · Decodo $4/GB PAYG → $2.75/GB (100 GB) · Bright Data $8.40 list / ~$4 promo / ~$2.94 bulk · Oxylabs $5/GB (≤3 GB) → $2/GB (1.25K+ GB). Mobile ≈ $5–8.40/GB (Bright Data). ✅
- **Proves:** the *only* thing that defeats residential-proxy detection and looks human to strict analytics/WAF; useful for testing geo-gating, rate limits that trigger on IP reputation, and "are my analytics counting bots."
- **Limitations:** ⚠️ expensive per run (see cost model); ⚠️ ethically/legally sensitive — these pools are frequently obtained from consent-ambiguous SDK/app installs; ⚠️ most providers' AUPs prohibit DDoS/DoS and many restrict load testing; ⚠️ overkill for 99% of self-tests.

**Per-run cost model (40 sticky sessions, pages 1–5 MB):** assume each visitor loads ~5 pages × ~5 MB ≈ 25 MB → 40 visitors ≈ **1 GB/run** (order of magnitude). ⚠️
| Type | Per-run cost @ 1 GB | Notes |
|---|---|---|
| IPv6 `/64` rotation | ≈ $0 | covered by VPS monthly fee |
| Datacenter (40 IPs) | ≈ $0.01–0.05 | trivial; billed per-IP not per-GB |
| ISP/static residential | ≈ $0.23–1.80/IP (flat) | paid per IP, not per GB |
| Rotating residential | **$1.40–8.40/run** | at $1.75–4/GB typical |
| Mobile | **$5–8.40/run** | rarely needed |

---

## 2. IPv6 `/64` feasibility — verified per provider

### 2.1 What each provider hands you (outbound source diversity)

| Provider | IPv6 allocation | Arbitrary source binding? |
|---|---|---|
| **Hetzner Cloud** | ✅ `/64` per server; first address auto-assigned | ✅ yes — you control the whole `/64` |
| **Vultr** | ✅ `/64` per instance | ✅ yes |
| **Oracle Cloud (OCI)** | ✅ subnet CIDR is *always* `/64`; addresses assigned to a VNIC | ✅ yes — assign many addresses |
| **DigitalOcean** | ⚠️ `/124` = **16 addresses** per Droplet (hard max) | ⚠️ partial — only 16, so 40 unique IPv6 not possible from one Droplet; need 3+ Droplets |
| **AWS EC2** | ✅ assign IPv6 addresses to an ENI; count capped per instance type | ⚠️ partial — bounded by ENI/instance limits |
| **Fly.io** | ⚠️ public IPv6 is anycast; per-machine IPv6 is a private WireGuard "6PN" | ❌ not a usable "many public source IPs" story; egress is anycast |

**Key finding:** Hetzner, Vultr, and Oracle are the cheapest way to get a full `/64` you actually control. DigitalOcean's `/124` is the notable exception — a 16-address cap makes it unsuitable for 30–40 *unique* IPv6 sources per node. ✅

### 2.2 Linux config to bind arbitrary addresses

- **Assign a specific address:** `ip -6 addr add 2001:db8:1234::2/64 dev eth0` — repeat for each address you want on the interface. ✅
- **"AnyIP" trick (bind any address in the prefix without assigning each):** `ip -6 route add local 2001:db8:1234::/64 dev lo` — then sockets can bind any address in the prefix. ✅ (This is what the `freebind` tool automates.)
- **`freebind` (blechschmidt/freebind):** `freebind -r 2a00:1450:4001:81b::/64 -- wget -qO- …` — binds a random/fresh source from the routed prefix. ✅
- **Socket-level:** `IPV6_FREEBIND` socket option (systemd's `FreeBind=`); application bind via `curl --interface <addr>` or `--localaddr`; in Node, `socket.localAddress` / `family` + `localAddress` in `http.request`. ✅

### 2.3 Do targets accept IPv6?

- ✅ **Cloudflare, Vercel, Fastly, Fly.io, AWS ALB, Google Cloud LB** all advertise/terminate IPv6 by default (cited in the better-auth advisory and APNIC v6perf data showing Cloudflare ~98% IPv6 use rate). A target behind these gets IPv6 from you even if its origin is IPv4-only.
- ❌ Some self-hosted VPS/origin setups are IPv4-only — **fallback:** detect target AAAA record; if none, fall back to Tier 2 (multi-VPS datacenter IPv4) or Tier 3 (static residential).

### 2.4 Do rate limiters / bot systems aggregate IPv6 by `/64`?

- ✅ **Cloudflare rate limiting:** "an individual IPv4 address or IPv6 `/64` IP range" = one client (both legacy and current docs). → **Your 40 IPv6 addresses inside one `/64` are ONE client to Cloudflare.** This is the single biggest caveat.
- ✅ **Fastly:** rate-limiting policies key on IPv6 `/64` (documented; same convention).
- ✅ **Let's Encrypt:** caps per `/48`.
- ✅ **better-auth** (a real OSS example) fixed a rate-limit bypass by defaulting IPv6 keying to `/64`; they note a `/64` is the smallest commonly allocated unit. → Confirms ecosystem-wide `/64` aggregation.
- ⚠️ **Net effect:** IPv6 rotation tests "unique IP" *only* against targets that key on the *full* 128-bit address. Against CDN/WAF rate limiters you get one bucket. Use it for "does my app see distinct IPs / count them," not for "beat a per-IP rate limit at the edge."

### 2.5 How analytics treat datacenter IPv6 & bots

- ✅ **Plausible** filters ~40,800 known data-center IP ranges (v4/v6) + UA-based crawler blocking + non-human pattern checks. → datacenter IPv6 from your VPS will very likely be **excluded from Plausible** counts.
- ✅ **Vercel Web Analytics** excludes "automated processes or accounts" via User-Agent inspection. → a headless-browser UA like `HeadlessChrome` may be dropped; a realistic UA is not sufficient guarantee but helps.
- ✅ **GA4** auto-excludes the IAB/ABC bots list (UA-based); offers manual "internal traffic" IP filters. It is *weaker* at rejecting datacenter IPs (Plausible's own test showed GA failing to reject datacenter-range traffic) — inference: GA4 may over-count your synthetic visits unless you filter them. ⚠️
- ⚠️ **Fathom** uses bot filtering similar in spirit (UA + known bots); not independently verified here — ❓.
- ✅ **Cloudflare** (June 2025 →) ships *per-customer bot defenses* that fingerprint and flag **residential-proxy networks** specifically — meaning even Tier 3/4 "residential" IPs from commercial pools are increasingly detectable by Cloudflare. This is the strongest argument that "residential ≠ undetectable."

---

## 3. Other cheap multi-IP sources — are they legal/appropriate?

| Source | Egress IP model | Appropriate for load testing? |
|---|---|---|
| **Cloudflare Workers** | ❌ shared pool; no dedicated egress by default (Enterprise + fee for dedicated) | ⚠️ No for *distinct-IP* testing; usable only as a cheap *traffic source* with a shared IP. ToS restricts abuse. |
| **Vercel Functions** | ❌ dynamic shared rotating pool by default; "Static IPs (shared pool)" on Pro/Enterprise | ⚠️ same — no per-run unique IP; fine for synthetic checks, not IP diversity. |
| **AWS Lambda** | ⚠️ egress via NAT Gateway (one/few static IPs) or shared | ⚠️ few IPs; not "many IPs." Legal for your own targets. |
| **GitHub Actions runners** | ❌ dynamically assigned **shared** IPs (published via Meta API; known to reputation services) | ⚠️ free but shared/reputation-tainted; one runner ≈ one IP; parallel matrix can give a handful. Fine for a free smoke test, not geo/IP diversity. |
| **Tor** | ⚠️ exit-node IPs, blacklisted almost everywhere | ❌ inappropriate — exit IPs are widely blocked, adds nothing, and routing load through Tor exit nodes is ethically/ToS questionable for load generation. |
| **Commercial VPN** | ⚠️ datacenter (sometimes residential) shared IPs, frequently blocklisted | ⚠️ poor fit: shared NAT pools, IP reputation, ToS generally prohibit abuse; VPN IPs are flagged by analytics. |

**Bottom line:** none of these is a good *distinct-IP* source. They are cheap *traffic generators* with shared/reputation-damaged IPs. Use them for correctness smoke tests, not for "30–40 different visitors." ✅

---

## 4. Proxy provider comparison (prices & load-testing ToS)

Prices accessed 2026-12-18. "Load-testing ToS" column: ✅ = explicitly permitted/neutral · ⚠️ = flagged/ambiguous · ❌ = prohibited (AUP language).

| Provider | Datacenter | ISP/static | Residential (per GB) | Mobile | Load-testing ToS status |
|---|---|---|---|---|---|
| **Webshare** | $2.99/mo per 100 shared (~$0.03/IP); 10 free (1 GB/mo) | from ~$0.23–0.30/IP | $1.40–3.50/GB | — | ⚠️ no explicit load-testing OK; generic abuse terms apply (❓ verify) |
| **IPRoyal** | cheap tier | ISP/static ~$1.80/IP | $7/GB (1 GB) → $1.75/GB (bulk) | — | ⚠️ AUP prohibits DoS/DDoS; load testing to own site not explicitly addressed (❓) |
| **Decodo (ex-Smartproxy)** | — | — | $4/GB PAYG; $3.75→$2.75/GB sub; enterprise $2–2.50/GB | — | ⚠️ not verified (❓) |
| **Bright Data** | — | ISP available | $8.40 list / ~$4 promo / ~$2.94 bulk | ~$5–8.40/GB | ⚠️ AUP forbids **DDoS attacks** & illegal/abusive use; "load testing own site" not a listed allowed use → risky (❓) |
| **Oxylabs** | DC (fair-use session caps) | ISP (fair-use caps) | $5/GB (≤3 GB) → $2/GB (1.25K+ GB); PAYG $8/GB | separate tier | ⚠️ AUP (updated 2026-10-05) lists prohibited activities; no explicit load-test OK (❓) |
| **NetNut** | — | — | residential by GB (commitment plans) | — | ❓ not verified |
| **SOAX** | — | — | residential by GB (~$90/yr entry promo) | — | ❓ not verified |
| **Geonode** | — | — | — | — | ✅ **explicitly**: "load testing / stress testing … unless you own or control the relevant system … and the Company has approved the activity in advance." (clearest published stance) |

**Free proxy lists:** ❌ unreliable and unsafe — scraped lists are mostly dead, rarely support HTTPS, and may log/MITM traffic. ⚠️ Never route real sessions (which carry your auth cookies/credentials to *your own* site, but still traffic you shouldn't expose) through free lists.

**Key read:** Almost every provider's AUP prohibits DDoS/DoS and "illegal/abusive" use; almost none *explicitly blesses* load testing, even of your own site. Geonode is the notable exception that spells out "own/control + advance approval." **Recommendation:** treat residential/ISP proxies as *only for testing targets you own*, keep volumes modest, and ideally get written provider approval before "load testing." ✅/⚠️

---

## 5. Community / distributed probes ("bring your own probe")

### 5.1 Precedents that prove the model works

| Project | Model | Trust / abuse / security handling |
|---|---|---|
| **Globalping (jsDelivr)** | ✅ 100% open-source; community runs Docker probes (`globalping/globalping-probe`) on home servers/RPi/cloud | ✅ open-source code for review; "how secure is running a probe" transparency doc; free limits + GitHub-sponsor boosts. Direct OSS template for BYOP. |
| **RIPE Atlas** | ✅ volunteers host hardware/software probes + anchors; credits earned | ✅ formal **Service Terms & Conditions** (v3.5, eff. 2025-11-04); commercial-use restrictions on credits; measurement type allowlists. |
| **WebPageTest private instance** | ✅ self-host server + EC2 agents (AMI), auto start/stop agents per region | ✅ private instance = you control scheduling; agent locations configurable. |
| **M-Lab** | ✅ 500+ servers, 130+ locations; hosting partners (universities/ISPs) | ✅ **client-initiated tests only** (servers never initiate) — a key anti-abuse principle; researchers apply to host. |
| **Mysterium (dVPN)** | ⚠️ residential exit nodes sold as bandwidth | ⚠️ demonstrates the *risk side*: p2p residential exits raise the same abuse/liability questions. |

### 5.2 Is BYOP viable for *real* residential IPs? — Yes, with these pitfalls

- ✅ **Viable:** a `bring-your-own-probe` mode (volunteers run a tiny agent that executes *your tool's* sessions from their home IP) is the only ethically clean way to get genuine residential IPs, and it mirrors Globalping/RIPE Atlas/WebPageTest. The volunteer opts in; the source IP is genuinely theirs.
- ⚠️ **DDoS-as-a-service risk:** the same agent that runs a "visitor session" can be pointed at a victim. Mitigate: enforce the *same* domain-ownership attestation you'd require of any target (§7); cap concurrency; allow the probe operator to see & veto targets; rate-limit.
- ⚠️ **Data exfiltration / security:** the probe runs arbitrary browser automation. Mitigate: open-source the agent, pin a signed allowlist of commands, run in a container/VM, log everything, and never accept secrets from the probe operator.
- ⚠️ **Liability:** the probe operator's ISP ToS may prohibit running servers/automation, and they absorb the abuse if the tool is misused. Mitigate: explicit operator consent, AUP, and takedown; make the operator's role clear in disclaimers.
- ⚠️ **Trust/scheduling:** volunteer nodes are ephemeral and heterogeneous. Mitigate: health checks, capacity registration, and treat probes as *best-effort* (not the deterministic default path).

---

## 6. Legal / abuse guardrails

### 6.1 What commercial load-testing services require

- ✅ **Loader.io:** requires **domain ownership verification** before any test — via an HTTP file (`loaderio-<token>.txt`) or DNS TXT (`loaderio=<token>`); re-checks the file on every test run; DNS verification is paid-only (since 2015-10-23). This is the canonical guardrail pattern.
- ✅ **BlazeMeter (Perforce):** SaaS agreement; authorized use restricted to the customer's own/internal environment; no third-party targets without authorization.
- ✅ **k6 Cloud / Grafana Cloud k6:** "use it only against an authorized target"; free tier (500 VU-hours) is a quota, not permission to generate uncontrolled traffic.
- ✅ **Checkly:** Terms of Use with use restrictions (monitoring/checks, not load attacks).
- ✅ **Common pattern across all:** (1) attest ownership/authorization, (2) cap concurrency/rate, (3) declare source regions, (4) keep a test window, (5) log + takedown.

### 6.2 US / EU / UK legal risk of testing a site you don't own

- ✅ **US — CFAA (18 U.S.C. § 1030):** civil + criminal liability for "intentionally accessing a computer without authorization" or "exceeding authorized access." *Van Buren v. United States* (2021) narrowed "exceeds authorized access," but **intentional unauthorized access remains a crime**, and ToS violations are still cited in scraping/automation CFAA theories. There is **no research/security-testing exemption** in the statute.
- ✅ **UK — Computer Misuse Act 1990:** unauthorized access / acts with intent to impair (DoS) carry up to 10 years. Law enforcement actively refers/stresses "stresser/booter" use (Cheshire Police Cyber Choices guidance).
- ✅ **EU / cross-border:** Europol **Operation PowerOFF** (2024-12 takedown of 27 booter sites; 2026-04 action across 21 countries, 53 domains seized, 75,000+ warnings) shows enforcement against DDoS-for-hire is active.
- ✅ **ToS violations are independently actionable:** even if no statute applies, pointing synthetic load at a third party breaches the site's (and your proxy's) ToS. "Publicly reachable" ≠ authorized.

### 6.3 Recommended OSS defaults & disclaimers (for the tool)

**Defaults (safe by construction):**
1. **Ownership attestation gating** — mirror Loader.io: require a DNS TXT or `/.well-known/` HTTP file before any test against a host; refuse to run without it. ✅ (This is the single most defensible control.)
2. **Concurrency & rate caps** — default ≤ 40 VU, ramped (not instant), with a hard ceiling and a kill switch on error/timeout spikes.
3. **Robots.txt respect** — check and honor `robots.txt` (and a config flag); never bypass.
4. **Declared User-Agent** — a distinct, honest UA (e.g. `<toolname>/<version> (+contact)`); makes your traffic identifiable and lets analytics filter it deliberately.
5. **Full logging + audit** — record target, source IPs, timestamps, volumes, and the attestation proof, retained for abuse response.
6. **IPv6-first source strategy** — default to `/64` rotation on Hetzner/Vultr/Oracle; fall back to multi-VPS IPv4 or datacenter proxies when the target is IPv4-only or `/64`-limited.
7. **No secret handling on probes** — BYOP agents never receive target credentials beyond the test's public URL.

**Optional tiers (opt-in, with warnings):**
- **Tier A (free/self):** IPv6 `/64` + single-VPS datacenter — default.
- **Tier B (pro, cheap):** multi-region datacenter proxies — for geo-latency spread.
- **Tier C (premium, flagged):** ISP/static or rotating residential — *only* for own sites, *with* provider approval, *and* with explicit "this may be detected by Cloudflare/WAF" warning.
- **Tier D (community):** BYOP real-residential probes — gated by the same ownership attestation + operator consent.

**Disclaimers to ship:**
- "Use only against domains you own or are authorized to test."
- "This tool is not a DDoS/stresser. Intentional unauthorized testing may violate the CFAA (US), Computer Misuse Act (UK), and local law, and may breach your provider's ToS."
- "Residential/mobile proxies may be obtained from consent-ambiguous sources; verify your provider's data-provenance and acceptable-use policies."
- "IP diversity is not anonymity — CDNs (Cloudflare) detect commercial proxy pools."

---

## 7. Sources

**IPv6 & provider allocations**
- Hetzner Cloud FAQ (IPv6 `/64` assigned per server): https://docs.hetzner.com/cloud/servers/faq/ (2026-12-18)
- Hetzner Primary IP / netplan IPv6 config: https://docs.hetzner.com/cloud/servers/primary-ips/primary-ip-configuration/ (2026-12-18)
- Vultr — "Configure IPv6 on your Vultr Cloud Server" (`/64` per instance): https://docs.vultr.com/public/doc-assets/pdfs/article/configuring-ipv6-on-your-vps.pdf (2026-12-18)
- DigitalOcean — "How to Enable Additional IPv6 Addresses" (`/124`, 16 addresses, hard max): https://docs.digitalocean.com/products/networking/ipv6/how-to/configure-additional-addresses/ and "IPv6 Limits" https://docs.digitalocean.com/products/networking/ipv6/details/limits/ (last verified 2025-06-17 / 2025-02-18)
- Oracle Cloud — "IPv6 Addresses" (subnet always `/64`; VNIC assignment): https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/ipv6.htm (2026-12-18)
- AWS EC2 — assign IPv6 to ENI: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ (2026-12-18)
- Fly.io networking (6PN WireGuard private IPv6; anycast public IPv6): https://docs.fly.io/networking/app-services (2026-12-18)

**Linux source-binding**
- `blechschmidt/freebind` (AnyIP + `ip -6 route add local <prefix>/64 dev lo`; `IPV6_FREEBIND`): https://github.com/blechschmidt/freebind (2026-12-18)
- systemd.socket `FreeBind=` (IP_FREEBIND/IPV6_FREEBIND): https://manpages.ubuntu.com/manpages/resolute/man5/systemd.socket.5.html (2026-12-18)

**Rate limiting / bot aggregation & detection**
- Cloudflare Rate Limiting — IPv4 / IPv6 `/64` = one client: https://cloudflare.zendesk.com/hc/pt-br/articles/115001635128 (legacy) and https://raw.githubusercontent.com/cloudflare/cloudflare-docs/…/old-rate-limiting/_index.md (2026-12-18)
- Cloudflare — "Building unique, per-customer defenses against advanced bot threats in the AI era" (residential-proxy detection, June 2025): https://blog.cloudflare.com/per-customer-bot-defenses/ (2026-12-18)
- better-auth security advisory GHSA-p6v2-xcpg-h6xw (IPv6 `/64` rate-limit bypass; `/64` = smallest common allocation): https://github.com/better-auth/better-auth/security/advisories/GHSA-p6v2-xcpg-h6xw (2026-12-18)
- Let's Encrypt per-`/48` caps (via secondary): https://dev.to/proxymint/ipv6-proxies-when-they-work-and-where-they-fail-2omj (2026-12-18) ⚠️
- APNIC v6perf (Cloudflare ~98% IPv6 use rate): https://stats.labs.apnic.net/v6perf/AS31898 (2026-12-18)

**Analytics bot/datacenter treatment**
- Plausible — "How to investigate a spike in your website traffic" (≈40,800 datacenter ranges, UA, patterns): https://plausible.io/blog/spike-in-website-traffic (2026-12-18)
- Plausible — bot-traffic filtering docs: https://pl-cdn-api.commoncurriculum.com/docs/bot-traffic-filtering (2026-12-18)
- Vercel Web Analytics — Bots (User-Agent inspection): https://vercel.com/docs/analytics (2026-12-18)
- GA4 bot/spam filtering (IAB/ABC UA list; internal IP filters): https://kissmetrics.io/blog/ga4-bot-spam-traffic (2026-12-18); Plausible GA-bot test: https://raw.githubusercontent.com/plausible/website/…/_posts/2025-05-20-google-analytics-fails-at-detecting-bot-traffic-we-tested.md (2026-12-18)

**Proxy pricing / ToS**
- Webshare pricing & free tier (100 DC $2.99/mo; 10 free/1GB; ISP ~$0.23–0.30/IP; residential $1.40–3.50/GB): https://www.webshare.io/blog/isp-proxies-vs-residential-proxies-which-one-to-use , https://help.webshare.io/en/articles/8375287-do-you-offer-proxies-for-free , https://www.cnet.com/tech/services-and-software/best-proxy-servers/ (2026-12-18)
- IPRoyal pricing (residential $7→$1.75/GB; static ~$1.80/IP): https://iproyal.com/residential-proxies/ , https://geekflare.com/guides/iproyal-review/ (2026-12-18)
- Decodo pricing (residential $4 PAYG → $2.75/GB; enterprise $2–2.50/GB): https://decodo.com/proxies/Residential-Proxies (2026-12-18)
- Bright Data pricing (residential $8.40 list / ~$4 promo / $2.94 bulk; mobile ~$5–8.40/GB): https://brightdata.com/lp/compliant-residential-proxy , https://www.pcmag.com/comparisons/bright-data-vs-decodo-which-proxy-solution-comes-out-on-top (2026-12-18)
- Oxylabs pricing (residential $5→$2/GB; PAYG $8/GB): https://oxylabs.io/pricing/residential-proxy-pool (2026-12-18)
- Bright Data Acceptable Use Policy (DDoS forbidden): https://docs.brightdata.com/general/policy/acceptable-use-policy (2026-12-18)
- Oxylabs AUP: https://oxylabs.io/legal/v1-acceptable-use-policy (last update 2026-10-05)
- IPRoyal AUP (DoS/DDoS prohibited): https://iproyal.cn/acceptable-use-policy/ (2026-12-18)
- **Geonode AUP (explicit load-testing clause):** https://geonode.com/acceptable-use-policy (last updated 2026-10-27)
- ProxyGuys AUP (no unauthorized access / DoS): https://proxyguys.com/acceptable-use (2026-12-18)

**Serverless / other egress**
- Cloudflare Workers egress (shared pool; no dedicated by default): https://community.cloudflare.com/t/allowlisting-workers-ip-address-in-external-service/869741/2 (2026-12-18)
- Vercel networking / Static IPs (shared dynamic pool; Static IPs on Pro/Enterprise): https://vercel.com/docs/networking/static-ips , https://vercel.com/kb/guide/how-to-choose-the-right-vercel-networking-option (2026-12-18)
- GitHub Actions runner IPs (shared, Meta API): https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-githubs-ip-addresses (2026-12-18)
- AWS Lambda NAT egress: https://docs.aws.amazon.com/lambda/latest/dg/ (2026-12-18)

**Community probes**
- Globalping (open-source, community Docker probes): https://globalping.io/ , https://github.com/jsdelivr/globalping-probe , https://blog.globalping.io/how-secure-is-running-globalping-probes/ (2026-12-18)
- RIPE Atlas Service Terms & Conditions (v3.5, eff. 2025-11-04) & commercial use: https://www.ripe.net/about-us/legal/ripe-atlas-service-terms-and-conditions/ , https://atlas.ripe.net/docs/legal/commercial-use.html (2026-12-18)
- WebPageTest private instance / EC2 AMI: https://github.com/catchpoint/webpagetest/blob/…/docs/EC2/Server%20AMI.md (2026-12-18)
- M-Lab (client-initiated only; hosting partners): https://datatracker.ietf.org/meeting/105/materials/slides-105-gaia-m-lab-ietf-gaia-meeting-slides-01.pdf (2026-12-18)

**Legal / guardrails**
- Loader.io — "Verifying a Target Host" (HTTP file / DNS TXT, re-checked each run): https://support.loader.io/article/20-verifying-an-app (2026-12-18)
- Loader.io — auth/DNS verification options: https://support.loader.io/article/34-how-do-i-pass-authentication-to-verify-my-domain (2026-12-18)
- BlazeMeter (Perforce) SaaS Agreement: https://www.perforce.com/system/files/2025-08/2025.08.14-Blazemeter-Software-as-a-Service-Agreement-Click-Thru.pdf (2026-12-18)
- CFAA (18 U.S.C. § 1030) & *Van Buren v. United States* (2021): Harvard Cyberlaw Clinic "Security Researchers Guide" https://clinic.cyber.harvard.edu/wp-content/uploads/2024/08/Security-Researchers-Guide-8-2-24.pdf ; BU Law (no research exemption) https://scholarship.law.bu.edu/… (2026-12-18)
- UK Computer Misuse Act 1990 & Cyber Choices guidance: https://cheshirepolicealert.co.uk/Alerts/A/510947/… (2026-12-18)
- Europol Operation PowerOFF (DDoS-for-hire enforcement): https://www.ioriver.io/terms/website-stresser (secondary) (2026-12-18)
- k6/Grafana Cloud & Checkly free-tier / use-restriction notes: https://agentdeals.dev/testing-free-tier-comparison-2026 , https://www.itechguides.com/10-best-free-ip-stressers-you-can-use-in-2026/ , https://wiki.licenseware.io/wiki/checkly-licensing/ (2026-12-18)

---

### Facts vs inference ledger
- ✅ **Verified:** `/64` allocations (Hetzner/Vultr/Oracle), DO `/124` cap; Cloudflare & Fastly `/64` rate-limit keying; Plausible/Vercel/GA4 bot-handling; Loader.io domain-verification mechanism; proxy price points above; CFAA/CMA statutes & *Van Buren*; Geonode's explicit load-testing AUP clause.
- ⚠️ **Inference/judgment:** exact per-run cost figures (GB assumptions); that "shared" DC proxy IPs are pre-blocked; that headless UAs get dropped by Vercel/Plausible (plausible, not doc-verified); provider "load-testing ToS" statuses marked ❓ (provider did not publish an explicit load-testing stance — only general abuse prohibitions).
- ❓ **Not verified / needs provider confirmation:** NetNut, SOAX, and Decodo AUP specifics; whether any major residential provider *explicitly* permits load testing (none found publishing this; Geonode comes closest with its "own/control + advance approval" language).
