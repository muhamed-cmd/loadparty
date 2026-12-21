# 04 — Market & Launch Brief: Crowd Load Test for Vibe-Coders

**Date:** 2026-12-18 · **Author:** launch-researcher (delegated research) · **Status:** research complete, recommendations are judgment calls

**Product under study:** dead-simple "crowd load test" — paste a URL → 30–40+ concurrent visitors from different IPs (real browsers) → friendly report with latency, errors, Core Web Vitals, where it breaks, what to fix. CLI + GitHub Action + self-hostable OSS core; hosted cloud later.

**Method & verification legend.** Star counts/licenses pulled live from the GitHub REST API on 2026-12-18. Name availability checked via npm registry HTTP status, GitHub user/org API, GitHub repo search, and RDAP (rdap.org, rdap.verisign.com, rdap.identitydigital.services). Pricing fetched from official pages where possible. Reddit blocks direct fetches from this environment (HTTP 403), so subreddit rules are **secondhand** (LaunchList directory pages that quote the subs' own rules, checked Oct–Nov 2026, plus mirrors) — re-read each sidebar on posting day.

- ✅ = verified directly this session (API/page fetch, 2026-12-18)
- 🟡 = verified via official-page search excerpt or consistent secondary sources
- ⚠️ = secondhand / unverified — treat as a lead, not a fact
- ❓ = unknown / check failed

**Nothing was purchased, registered, or reserved.** RDAP 404 means "no registration record at check time," not a guarantee of availability or trademark clearance.

---

## 0. TL;DR — recommended decisions

1. **Positioning:** "The launch-day load test for AI-built sites." Zero config, real browsers, many IPs, plain-English fixes. Not "another load tester" — a pre-launch ritual for people who ship with Lovable/Bolt/Cursor/v0 and deploy on free tiers.
2. **Name:** **loadparty** (first choice) or **visitstorm** (runner-up). Both were clean on all five checks (npm, GitHub org, GitHub repo search, .com/.dev/.io RDAP) on 2026-12-18. ✅
3. **License:** **Apache-2.0** for the core (CLI, runner, report engine, Action, self-host). Keep the managed IP fleet + scheduling/history closed. The moat is the fleet and the report UX, not the code.
4. **Launch sequence:** repo + no-signup demo → Show HN (Tue/Wed) + X thread same day → r/SideProject + dev.to (D+1) → r/vibecoding (mod approval started 2 weeks earlier) + r/ChatGPTCoding (D+2) → r/selfhosted **New Project Megathread** (D+3; standalone posts only after 3 months) → r/webdev **Showoff Saturday** (D+5/6) → Product Hunt (week 2) → "state of vibe-coded sites" data post (D+30, own/opt-in sites only).
5. **Money:** free hosted tier (datacenter IPs, capped) → **$9–19 one-time "Launch Pack"** (residential IPs, bigger/longer test, private report, fix-prompts) → **$19–29/mo Founder plan** (scheduled pre-launch checks, history, alerts). Sponsors = tip jar, not a business. Anchors: loader.io $99.95/mo, Checkly $24/mo, Artillery $199/mo — a $9 impulse pack undercuts all of them for the launch-day use case. ✅ pricing verified below.
6. **Biggest risk to manage:** abuse/consent. Require target verification (DNS/meta/file) on the hosted version, cap concurrency/duration, and only benchmark sites you own or have written opt-in for. HN will attack unsolicited load testing of third-party sites; make the ethics a feature, not an afterthought.

---

## 1. Landscape

### 1.1 Snapshot table (GitHub API, 2026-12-18 ✅)

| Project | Stars | License | What it is | Last push |
|---|---:|---|---|---|
| grafana/k6 | 32,570 | AGPL-3.0 | Go engine, JS scripts; cloud version distributed | 2026-12-17 |
| GoogleChrome/lighthouse | 31,390 | Apache-2.0 | Single-visitor perf/quality audit | 2026-12-18 |
| locustio/locust | 28,357 | MIT | Python-scripted load, distributed workers | 2026-12-13 |
| artilleryio/artillery | 9,137 | MPL-2.0 | YAML/JS load + Playwright E2E; AWS/Azure workers | 2026-12-08 |
| mcollina/autocannon | 8,555 | MIT | Fast single-machine HTTP benchmark CLI | 2026-11-16 |
| GoogleChrome/lighthouse-ci | 7,192 | Apache-2.0 | Lighthouse in CI, regression budgets | 2026-12-17 |
| gatling/gatling | 6,974 | Apache-2.0 | Scala/Java/Kotlin DSL load testing | 2026-12-15 |
| sitespeedio/sitespeed.io | 5,060 | MIT | Real-browser perf metrics, Docker/Grafana | 2026-12-17 |
| harlan-zw/unlighthouse | 5,004 | MIT | Site-wide Lighthouse | 2026-12-16 |
| catchpoint/WebPageTest | 3,304 | **PolyForm Shield 1.0.0** (not OSI open source) | Real-browser, multi-location page tests | 2025-09-19 |
| alexfernandez/loadtest | 2,627 | MIT | Simple Node load CLI/library | 2026-01-13 |
| checkly/checkly-cli | 97 | Apache-2.0 | OSS CLI for closed Checkly platform | 2026-12-17 |
| vegaload/vegaload | 13 | Apache-2.0 | New (created 2026-10-01): single binary, JS/Python, **built-in MCP server** | 2026-12-17 |
| swarmlet/swarmlet | 815 | — | Archived self-hosted PaaS (name-collision data point) | 2023-04-13 |

Commercial/closed: **Checkly** (synthetic monitoring), **Loader.io** (SendGrid's hosted URL load test), **Grafana Cloud k6 / Synthetic Monitoring**, **Treo** (CrUX/Lighthouse speed monitoring), **WebPageTest Pro** (now LogicMonitor).

### 1.2 Per-tool notes: what they do well / badly *for a vibe-coder*

- **k6** ✅ — Best-in-class developer UX *for engineers*: JS scripts, thresholds, huge ecosystem, Grafana backing. k6 Studio records browser journeys into scripts; k6 browser API (Playwright-inspired) captures Web Vitals under load; cloud runs from 20+ load zones, up to 1M VUs. **Bad for our audience:** you still write/maintain a script, think in VUs/iterations/thresholds, and read engineer-grade output. Default OSS runs from one machine/IP. AGPL core; cloud is the business. ([k6 repo](https://github.com/grafana/k6), [Grafana Cloud k6 product page](https://grafana.com/products/cloud/performance-load-testing-k6/))
- **Locust** ✅ — Plain Python, great docs, 28k stars, MIT. **Bad:** Python scripting is a wall for non-coders; no browser/CWV; distributed mode is a DevOps project (master/workers). ([repo](https://github.com/locustio/locust))
- **Artillery** ✅ — Closest OSS architecture to ours: YAML scenarios + serverless distributed workers on AWS/Azure (many datacenter IPs), Playwright E2E included. **Bad:** YAML + cloud account + worker config; output is engineer dashboards; free cloud tier is 30 reports/mo, paid starts at $199/mo. ([repo](https://github.com/artilleryio/artillery), [pricing](https://www.artillery.io/pricing))
- **WebPageTest** ✅ — The gold standard for *single-visitor* real-browser page analysis (filmstrip, video, Lighthouse, global locations). **Bad for load:** one visitor at a time, queue-based free tier; **license is PolyForm Shield 1.0.0 — source-available with a non-compete clause, not open source** (verified LICENSE.md ✅). Catchpoint acquired it in 2020 ⚠️; LogicMonitor completed the Catchpoint acquisition **Dec 2, 2025** 🟡; repo last pushed 2025-09-19 (slowing OSS momentum ✅). ([repo](https://github.com/catchpoint/WebPageTest), [LICENSE.md](https://raw.githubusercontent.com/catchpoint/WebPageTest/master/LICENSE.md), [LogicMonitor press](https://www.logicmonitor.com/press/page/49?press_releases_lmPage=2))
- **Lighthouse / Lighthouse CI** ✅ — Everyone knows the score dial; CI budgets prevent regressions. **Bad:** single visitor, lab conditions, no concurrency, no "will it survive launch day" answer. A site can score 95 and die at 40 users. ([lighthouse](https://github.com/GoogleChrome/lighthouse), [lighthouse-ci](https://github.com/GoogleChrome/lighthouse-ci))
- **sitespeed.io** ✅ — Serious real-browser metrics over time, Grafana dashboards, MIT. **Bad:** Docker + config + dashboard plumbing; built for perf engineers, not founders. ([repo](https://github.com/sitespeedio/sitespeed.io))
- **Unlighthouse** ✅ — Lovely zero-ish-config site-wide Lighthouse, 5k stars, MIT; a good OSS-launch precedent (solo maintainer, Harlan Wilton). **Bad:** still single-visitor audits, no load. ([repo](https://github.com/harlan-zw/unlighthouse))
- **Checkly** ✅ — Playwright-based monitoring-as-code, strong dev brand, OSS CLI (Apache-2.0). **Bad:** it's *monitoring* (scheduled checks), not load; TypeScript checks; paid platform. Hobby free: 1,000 browser runs/mo; Starter $24/mo (annual). ([pricing](https://www.checklyhq.com/pricing/), [checkly-cli](https://github.com/checkly/checkly-cli))
- **Loader.io** ✅ — **The closest UX predecessor and the cautionary tale:** paste a host, verify it, pick client count, watch a live graph. Free: 10,000 clients/test, 1 host, 1-minute tests, 2 URLs. Pro $99.95/mo: 100k clients, 10-min tests. **Bad:** raw HTTP connections, not browsers (no CWV, no JS execution); **all tests from one Amazon US-East datacenter** (their FAQ ✅); SendGrid-owned, visibly under-invested (marketing site © 2026 but frozen in ~2015 design). One 2026 tool directory even lists it as "Discontinued" ⚠️ while the official site is live with current pricing ✅ — treat official site as authoritative, but the neglect is the opportunity. ([loader.io](https://loader.io/), [pricing](https://loader.io/pricing), [directory entry](https://perf.jmeter.ai/?trk=keyword-landing-page-text#2))
- **Grafana Synthetic Monitoring** ✅ — k6-based checks from global probes, generous free tier (100k API + 10k browser executions/mo). **Bad:** it's uptime/monitoring inside an observability platform; SRE-shaped, not founder-shaped. ([product/pricing page](https://grafana.com/products/cloud/synthetic-monitoring/))
- **Treo** ✅ — CrUX + Lighthouse speed monitoring, clean product, free tools as marketing (lighthouse-ci-action, web-vitals-reporter). **Bad:** no load at all; pricing now $75–375/mo (verified ✅) — upmarket. ([treo.sh/pricing](https://treo.sh/pricing))
- **autocannon / loadtest / hey / wrk / vegeta** ✅ — beloved single-IP HTTP hammer CLIs. **Bad:** one IP looks like a bot/attack (you end up testing the WAF, not capacity), no browsers, no CWV, raw numbers out. ([autocannon](https://github.com/mcollina/autocannon), [loadtest](https://github.com/alexfernandez/loadtest))
- **Gatling + Gatling Studio** ✅ — enterprise-grade; Studio (Nov 2025) turns recorded browser journeys into load tests — incumbents *are* moving toward record-don't-script. **Bad:** JVM/DSL world, enterprise pricing, SRE audience. ([gatling](https://github.com/gatling/gatling), [Studio Show HN](https://news.ycombinator.com/item?id=45993711))
- **VegaLoad** ✅ — brand-new (Oct 2026) Apache-2.0 single-binary load tool with a **built-in MCP server** so Claude Code/Cursor can run tests and read results. 13 stars — no traction yet, but it validates the "AI-agent-runnable load test" thesis. Still script-first and single-machine. ([repo](https://github.com/vegaload/vegaload), [review](https://perf.jmeter.ai/tools/vegaload/), [MCP listing](https://theresanaiforthat.com/mcp/vegaload/))

### 1.3 The gap for vibe-coders

Nobody combines all five of these today:

1. **Zero config** — paste a URL, no script/YAML/Python/account-with-API-keys (loader.io comes closest; everything else fails).
2. **Real browsers + Core Web Vitals *under concurrency*** — Lighthouse/WPT/sitespeed measure one visitor; k6 browser can do it but requires scripting + cloud.
3. **IP diversity by default** — OSS tools hammer from one IP (trips rate limits/WAFs, measures the wrong thing); k6 Cloud/Artillery distribute across *datacenter* IPs in a few regions; residential/ISP diversity is nowhere in OSS.
4. **A friendly verdict + plain-English fixes** — every tool outputs engineer telemetry (p95, RPS, thresholds). None says "your database ran out of connections — here's the setting to change, and here's a prompt to paste into Cursor."
5. **Launch-day framing** — "will it survive 40 strangers at once?" instead of "define your VU ramp-up profile."

Secondary gap: **agent-native delivery** (MCP server + fix-prompts) so the AI tool that built the site can also test and fix it. VegaLoad is the only mover here and is script-first.

### 1.4 Recent launch precedents (HN Algolia API, 2026-12-18 ✅)

| Launch | Date | Points | Lesson |
|---|---|---:|---|
| [Show HN: k6](https://news.ycombinator.com/item?id=14279389) | 2017-05-06 | 101 | "developer-centric load testing" framing worked; category is HN-friendly |
| [Show HN: Goad (Lambda load testing)](https://news.ycombinator.com/item?id=10974169) | 2016-01-26 | 69 | serverless-distributed angle resonated |
| [Show HN: Loadjitsu](https://news.ycombinator.com/item?id=30025804) | 2022-01-21 | 67 | "modern alternative to JMeter" — replacement framing works |
| [Show HN: Multiple](https://news.ycombinator.com/item?id=38445762) | 2023-11-28 | 38 | "load test any API with JS + npm" — modest outcome |
| [Show HN: Gatling Studio](https://news.ycombinator.com/item?id=45993711) | 2025-11-20 | 6 | **Big-brand launches can flop on HN** when they read as product marketing; founder-voice + tryable demo matters more than brand |
| [Show HN: Memories (FOSS Google Photos)](https://news.ycombinator.com/item?id=39783223) | 2024-03-21 | 797 | OSS "alternative to X you already know" + self-hostable + demo = huge |
| [Show HN: Fresh (Rust terminal editor)](https://news.ycombinator.com/item?id=46135067) | 2025-12-03 | 187 | recent solo/OSS craft launch that worked |
| [Show HN: Web-eval-agent](https://news.ycombinator.com/item?id=43822659) | 2025-04-28 | 84 | "let the coding agent debug itself" — agent-native dev tools get attention |

Takeaway: HN rewards **craft + instantly tryable + honest founder voice + a surprising result**. "Paste a URL, watch 40 strangers break your site, get a human report" is exactly that shape. Avoid the Gatling-Studio failure mode (corporate feature announcement).

---

## 2. Positioning & naming

### 2.1 The "why now" hook (sharpest first)

**"AI lets anyone ship a production website in a weekend. Nobody load-tests them. Their first load test is launch day — and it's conducted by strangers, for free, in public."**

Supporting evidence:

- Vibe-coded apps routinely bypass production basics: "Apps get built at 100 miles per hour, get deployed at 85, and screech to a halt at anything resembling production." — CNCF blog, Sept 2026 🟡 ([cncf.io](https://www.cncf.io/blog/2026/09/09/how-cloud-native-goes-ai-native/))
- **Free-tier limits are the breakage surface.** Supabase free runs on Micro compute: **60 direct / 200 pooler Postgres connections**; Realtime free = 200 concurrent peak connections; Edge Functions free = 500k invocations ✅ ([supabase.com/pricing](https://supabase.com/pricing)). Netlify Free = **300 credits/month, hard limit** ✅ ([docs.netlify.com](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/)). AI-generated code often opens a DB connection per request without pooling — 40 concurrent visitors is precisely where this explodes. (Vercel Hobby 300s function max duration ⚠️ secondhand.)
- **Launch-day spikes are real and this size.** HN front page ≈ 10,000–30,000 visitors/24h ⚠️ ([guide with case studies](https://awesome-directories.com/blog/hacker-news-front-page-guide/)); Product Hunt top-10 ≈ 1,500–3,000 uniques/48h ⚠️ ([dowhatmatter.com](https://dowhatmatter.com/guides/product-hunt-vs-hacker-news-pre-seed)); solo PH launches realistically 300–800 ⚠️ ([dev.to post-mortem](https://dev.to/ahmet_saridag_9232a4f1a24/does-product-hunt-still-work-for-indie-app-launches-what-actually-happened-when-i-tried-it-1ona)). Arrivals are bursty; with slow pages, *instantaneous* concurrency of tens is normal. **40 concurrent visitors is a conservative, honest simulation of a small launch spike** (judgment, not a measured law).
- **Incumbents are moving upmarket, not down.** k6 Studio and Gatling Studio reduce scripting for engineers; Grafana/Checkly/Treo sell to teams. Nobody is courting the Lovable/Bolt/v0 founder. Meanwhile VegaLoad (Oct 2026) proves agent-native testing is emerging — first-mover window is open but not empty. ✅
- Cultural tailwind: "vibe coding" is a mainstream term with dedicated communities (r/vibecoding ~399k members 🟡, Lovable Discord 160k+ builders ✅ [lovable.dev/discord](https://lovable.dev/discord)) and a steady drumbeat of "my AI app broke in production" stories.

**Secondary hook (agent angle):** "Your AI agent built it, deployed it, and can debug it — but it has never seen 40 users at once. Give it a crowd." Ship an MCP server + fix-prompts so Cursor/Claude Code can run the test and apply the fixes.

### 2.2 Positioning statement & one-sentence pitch

> **For** founders and vibe-coders who ship websites with AI tools and deploy on free/serverless tiers, **[name]** is a **crowd load test** that simulates a launch-day spike — 40+ real-browser visitors from 40+ different IPs — and returns a plain-English verdict with prioritized fixes. **Unlike** k6/Locust/Artillery (script-first, engineer-grade, single-origin by default) and loader.io (raw HTTP, one datacenter region, no browser metrics), it needs zero configuration and explains results like a friend who happens to be an SRE. **Unlike** Lighthouse/WebPageTest (one visitor), it tests concurrency.

**One-sentence pitch:**
> "[Name] is an open-source crowd load test: paste any URL and 40 real visitors from 40 different IPs hit your site at once, then a friendly report shows latency, errors, Core Web Vitals, where it broke, and exactly what to fix — no scripts, no YAML, no SRE required."

**Category language:** keep the founder's term **"crowd load test"** (fresh, ownable, explains itself). Alternative: "launch-day load test." Avoid "synthetic monitoring" (owned by Checkly/Grafana) and "performance testing" (engineer-coded).

### 2.3 Tagline options

1. "Meet your first 40 visitors before launch day does."
2. "Paste a URL. 40 strangers walk in. See what breaks."
3. "Will your AI-built site survive launch day?"
4. "Load testing for people who ship, not SREs."
5. "Throw a launch party your site can survive." (if loadparty)
6. "Your site's first crowd — on your terms." (if visitstorm)

### 2.4 Name candidates & availability (checked 2026-12-18)

**How to read:** npm `free` = registry 404 (no package). GitHub org `free` = no user/org with that name (404). Repo search = top starred repo matching the name. Domains via RDAP: `free` = 404 (no registration record), `taken` = 200, `?` = check failed. **All ⚠️ unverified in the trademark sense; nothing purchased; re-check before committing.**

| # | Name | npm | GH org | GH repo search (top hit) | .com | .dev | .io | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | **loadparty** | free ✅ | free ✅ | none ✅ | free ✅ | free ✅ | free ✅ | **Cleanest. Top pick.** Fun, pronounceable, "a party of visitors" |
| 2 | **visitstorm** | free ✅ | free ✅ | none ✅ | free ✅ | free ✅ | free ✅ | **Equally clean. Runner-up.** More descriptive/serious |
| 3 | launchrush | free ✅ | free ✅ | none ✅ | taken | free ✅ | free ✅ | Strong launch-day association; .com gone |
| 4 | loadling | free ✅ | free ✅ | Ali7597/Loadling (0★) | taken | free ✅ | free ✅ | Cute "-ling" (small load); minor repo squatter |
| 5 | gueststorm | free ✅ | free ✅ | none ✅ | taken | free ✅ | free ✅ | Guests = visitors metaphor; .com gone |
| 6 | herdtest | free ✅ | free ✅ | Yarikf01/HerdTest (4★) | taken | free ✅ | free ✅ | Herd = crowd; small existing repo |
| 7 | spikecheck | free ✅ | free ✅ | bhadarsingh-star/spikecheck (0★) | taken | free ✅ | free ✅ | Traffic-spike framing; generic-ish |
| 8 | rushcheck | free ✅ | free ✅ | hayeah/rushcheck (7★) | taken | free ✅ | free ✅ | Rush-hour framing; existing small repo |
| 9 | vibeload | free ✅ | **taken** | IsaacFirmino/VibeLoad (0★) | taken | free ✅ | free ✅ | Perfect audience resonance, but org + .com taken; usable only with modifier (e.g. vibeload.dev) |
| 10 | crowdprobe | free ✅ | **taken** | crowdprobe/docker (1★) | taken | free ✅ | free ✅ | Org taken; "probe" is engineer-coded |
| 11 | crowdcheck | free ✅ | **taken** | unrelated 4★ repo | taken | taken | taken | **Drop** — domains + org taken |
| 12 | swarmlet | free ✅ | **taken** | **swarmlet/swarmlet (815★, archived PaaS)** | taken | taken | free ✅ | **Drop** — established OSS name collision |

Raw check log: npm registry HTTP statuses, `api.github.com/users/<name>`, `api.github.com/search/repositories?q=<name>+in:name`, RDAP via rdap.org / rdap.verisign.com (.com) / rdap.identitydigital.services (.io); .dev via rdap.org after rate-limit retries. First-pass 429s were retried successfully except where noted; all 12 names have complete domain data.

### 2.5 Recommendation & caveats

- **Pick `loadparty`** if you want a brand with personality (fits the friendly-report tone; "throw a launch party your site can survive"; verb-able: "loadparty your site before you launch"). **Pick `visitstorm`** if you want instant descriptiveness and a more serious infra brand. Both are clean across all five checks today.
- Before committing: (a) trademark search (USPTO/EUIPO + common-law web search) — **not done here** ⚠️; (b) say the name aloud on a call; (c) check @handle on X/GitHub/Discord; (d) register nothing until the founder decides (per instruction, nothing was bought).
- Avoid names containing "k6", "loadrunner", "jmeter" echoes; avoid "vibe" in the *product* name if you want the tool to outlive the meme (use "vibe-coders" in copy, not necessarily in the trademark). `vibeload` is the exception that trades longevity for resonance.

---

## 3. Launch assets & repo checklist

### 3.1 README structure (in order)

1. **Hero:** logo/name + one-line pitch + **demo GIF above the fold** (URL → live crowd → verdict card) + badges (CI, license, npm/Docker version, GitHub stars).
2. **Try it in 30 seconds:** hosted demo link (**first test with no signup** — HN requirement and conversion best practice), then `npx loadparty https://your.site` and a `docker run` one-liner for self-hosters.
3. **Sample report screenshot** (annotated verdict card — this is the money shot, see 3.3).
4. **What you get:** latency p50/p95/p99, error breakdown in plain English, CWV (LCP/INP/CLS) under load vs idle, failure timeline ("at visitor #27, responses went 503"), prioritized fixes + copy-paste AI-agent prompts.
5. **Why this exists:** the vibe-coder story + free-tier limits (Supabase 60 connections, Netlify 300 credits) + "40 strangers ≈ your launch spike."
6. **How it works:** one architecture diagram (browser runners, IP diversity, orchestrator, report engine).
7. **Comparison table** vs k6 / Locust / Artillery / loader.io / Lighthouse / WebPageTest (honest: say what they do better — protocols, scale, scripting depth).
8. **GitHub Action** 5-line YAML snippet + PR-comment screenshot.
9. **Self-hosting** guide (bring your own cloud/IPs) + limits.
10. **Ethics & safety:** "only test sites you own or have permission for"; hosted verification; built-in caps.
11. Roadmap / Contributing / Code of Conduct / License / Sponsors / Discussions link / **star-history chart** footer.

### 3.2 Demo video / GIF (30–60s)

- **0–3s hook text:** "Your AI-built site vs. 40 strangers." (TikTok/Reels/Shorts cut starts here.)
- 3–10s: paste URL, hit go. Counter climbs 1→40 with a map/lighting-up of distinct IPs.
- 10–25s: live latency line bends upward; error ticks appear; a browser tile shows a 503.
- 25–45s: report card flips in: **"Verdict: fell over at visitor #27. LCP 4.2s. 17 errors. Looks like your DB pool ran out."** → fix list → "paste this into Cursor" prompt.
- 45–60s: CTA: `npx loadparty <url>` + repo URL + "open source, self-hostable."
- README GIF: ≤15s loop, ≤5MB, ~800px wide, 12–15fps, captions baked in (autoplay-muted everywhere). Record on a **deliberately fragile demo app you own** (e.g., a Lovable-built site on Supabase free) so the breakage is real and reproducible.

### 3.3 Sample report (the shareable artifact)

- **Verdict banner:** Survived / Wobbled / Fell over — with the visitor count where it broke. Meme-able, screenshot-able.
- Timeline of concurrency vs latency vs errors; per-visitor-origin breakdown (IP diversity proof).
- CWV under load vs single-visitor baseline (the "Lighthouse lied to you" moment).
- Plain-English error translations: "429 = your host is rate-limiting you", "503 + connection errors = likely DB pool exhaustion (Supabase free ≈ 60 direct connections)".
- **Prioritized fix list**, each with a copy-paste prompt for the user's AI agent. This closes the loop: test → understand → fix without becoming an SRE.
- **Public shareable permalink** with an OG-image verdict card (users sharing their own results = the growth loop), plus Markdown/JSON export and PR-comment mode for the Action.

### 3.4 Benchmark content hook — and the ethics guardrail

**Hook:** "I sent 40 visitors from 40 IPs to 10 AI-built websites. 7 fell over. Here's exactly where they broke."

**Guardrail (non-negotiable):** only test **your own properties and written opt-in volunteers** (recruit from Lovable/Bolt Discords, r/vibecoding, indie-founder friends). Unsolicited load against third-party production sites — even 40 concurrent — is ethically gray, can violate host ToS, and HN/Reddit will rightly attack it. Publish methodology, anonymize volunteers unless they want credit, and offer free re-tests after fixes (follow-up content: "they fixed it, here's the before/after").

**Hosted-product abuse controls (ship before launch):** target ownership verification (DNS TXT / meta tag / well-known file — the loader.io pattern; its paid tier lists "DNS Verification" ✅), hard caps on concurrency/duration, queue + kill switch, rate-limit respect, ToS + abuse contact. OSS self-host = user responsibility, documented loudly.

### 3.5 License decision

**Recommend Apache-2.0 for the core.** MIT is fine too (simpler); Apache adds an explicit patent grant and trademark clarity.

- The moat is the **managed IP fleet + report UX + brand**, not the engine code. Permissive licensing maximizes adoption, Action ecosystem uptake, and contributions — the distribution a solo founder needs.
- Precedents ✅: Locust MIT (no cloud), Artillery MPL-2.0 core + closed cloud, Checkly Apache-2.0 CLI + closed platform, k6 AGPL-3.0 (works for Grafana because they *own* the cloud and the brand; AGPL's clone-deterrence costs a solo founder adoption and contributor goodwill).
- **WebPageTest's PolyForm Shield is a cautionary tale** ✅: source-available non-compete licensing coincided with ossified community momentum (last push 2025-09). Don't go there.
- Open-core boundary: OSS = CLI, local runner, report engine, GitHub Action, self-host orchestrator (BYO cloud/IPs). Closed = managed fleet (esp. residential/ISP IPs), scheduling/history/alerts, teams, hosted verification/abuse system. Keep the boundary crisp and publish it in the README so contributors aren't bait-and-switched.

### 3.6 Repo hygiene checklist

- [ ] Issue templates (bug: URL + report link + expected/actual; feature: problem-first), PR template, `CONTRIBUTING.md` (dev setup in ≤3 commands), `CODE_OF_CONDUCT.md`, `SECURITY.md` (abuse/reporting contact).
- [ ] 8–12 seeded issues, ≥5 labeled `good first issue` (report copy, translations of error explanations, new "fix prompt" recipes — low-barrier, high-value contributions).
- [ ] **GitHub Discussions** on (Q&A + Show-and-tell of report cards). **Skip Discord at launch** — solo-founder bandwidth; revisit at ~1k stars or sustained demand.
- [ ] CI: lint/test/build + a smoke load test against a fixture app; release automation (release-please or changesets), semver tags, npm + Docker images + GitHub Releases with human changelogs; weekly-ish cadence early.
- [ ] **GitHub Action** in Marketplace: `uses: loadparty/action@v1`, inputs `url`, `visitors` (default 40), `duration`, `fail-on-error-rate`; outputs verdict + report URL; posts/updates a PR comment. Every adopting repo adds to the "Used by" counter — compounding distribution.
- [ ] **Social preview image** 1280×640: verdict card + "40 visitors. 40 IPs. One honest report." (This is what every X/Slack/HN link unfurls into — treat it as ad creative.)
- [ ] **star-history.com** chart in README footer; topics/tags (`load-testing`, `core-web-vitals`, `vibe-coding`, `self-hosted`, `github-actions`).
- [ ] **Landing page:** one page, embedded interactive demo (first test no signup), 60s video, sample report, pricing teaser, OSS links. Report permalinks double as SEO/LLM-citation surface.
- [ ] Docs: quickstart, CLI reference, self-host guide, Action reference, "reading your report" guide written for non-engineers.
- [ ] `llms.txt` + MCP server (roadmap or launch bonus) so AI agents can discover/run it — the audience lives in agents.

### 3.7 What actually gets shared, per platform

- **X:** the GIF + one surprising stat + build-in-public thread (numbers, mistakes, architecture). Report-card screenshots users post themselves.
- **HN:** craft + tryable-without-signup + honest founder comments + the data post. No marketing voice, no generated text (guidelines explicitly ban it ✅).
- **Reddit:** founder story + educational payload (what broke, why, how to fix) tailored per sub; the tool is the footnote, the lesson is the post.
- **TikTok/Shorts/Reels:** 30–60s screen-recording with the "40 strangers vs your website" hook in the first 2 seconds; native upload, captions, no watermarks; the verdict-card reveal is the payoff.
- Universal: **instant visual payoff, zero-friction try, a surprising number, and a story a non-expert can retell.** "7 of 10 AI-built sites died at 40 visitors" is retellable; "p95 latency degradation under distributed load" is not.

---

## 4. Channel plan — technical solo founder, $0

### 4.1 Channels, rules, and fit

Sizes are directory/archive estimates 🟡 unless noted; **re-read each sidebar on posting day** (Reddit blocked direct verification here ⚠️).

| Channel | Size | Self-promo rules that matter | Fit / what to post |
|---|---|---|---|
| **Hacker News (Show HN)** | 6M+ monthly uniques ⚠️ | Must be tryable, ideally **no signup wall**; non-trivial ("don't post quickly-generated one-offs"); **no generated text in posts/comments**; no vote solicitation; no landing-page-only posts; meaningful numbers in titles OK ✅ ([showhn](https://news.ycombinator.com/showhn.html), [guidelines](https://news.ycombinator.com/newsguidelines.html)) | **Primary launch.** Tue–Thu ~8–10am ET; founder answers comments all day; link the no-signup demo + repo |
| **r/SideProject** | ~905k 🟡 | Made for sharing projects; format "[Name] – [short description]"; feedback-oriented, any day ([LaunchList, Oct 2026](https://getlaunchlist.com/directories/subreddits/r-sideproject)) | Founder story + GIF + "roast my report" ask |
| **r/vibecoding** | ~399k 🟡 | **Dev tools need mod approval first**: join the Vibe Coding X community, post about the tool, wait for DM; then **one intro post**, later only major updates; project posts must teach (tools/process/insights); link-drops removed ([LaunchList, Nov 2026](https://getlaunchlist.com/directories/subreddits/r-vibecoding)) | **Start approval at D-14.** Educational intro: "how I load-test my AI-built sites" |
| **r/ChatGPTCoding** | ~412k 🟡 | Workflow/lessons posts welcome; read rules; no drive-by ads ([stats](https://www.deadsubs.com/r/ChatGPTCoding), [daily.dev roundup](https://daily.dev/blog/best-subreddits-for-ai-coding/)) | "My Cursor-built app died at 40 users — here's the test that caught it" |
| **r/selfhosted** | ~871k 🟡 | Promoted apps must be **production-ready with docs**; **projects <3 months old → New Project Megathread only**; **AI flair required** for apps using/written with AI; participation expected, ≤10% self-promo (mirror ⚠️); no URL shorteners ([LaunchList, Nov 2026](https://getlaunchlist.com/directories/subreddits/r-selfhosted), [rules mirror](https://old.feddit.dk/comment/21042582?source)) | Megathread at launch; **standalone post at month 3+** with Docker guide |
| **r/webdev** | ~3.3M 🟡 | Projects **only on Showoff Saturday**, correct flair, technical not commercial ([LaunchList](https://getlaunchlist.com/directories/subreddits/r-webdev)) | Saturday deep-dive: architecture + report anatomy |
| **r/indiehackers** | ~202k 🟡 | **One self-promo post per product** ([LaunchList guide](https://getlaunchlist.com/directories/subreddits)) | Launch story with numbers; save the bullet for D+1 |
| **r/SaaS / r/startups / r/Entrepreneur** | 225k / 2.2M / — 🟡 | r/SaaS: ≤1 mention or 3 links per 60 days; r/startups: only the weekly "Share Your Startup" thread; r/Entrepreneur: promotion barred ([LaunchList](https://getlaunchlist.com/directories/subreddits)) | Low priority; weekly thread only |
| **r/opensource** | — | ⚠️ **Unverified report** that it bans AI-made/AI-for projects (Oct 2026) and requires 1yr age + multiple contributors ([secondary research wiki](https://github.com/tylerjrbuell/reactive-agents-ts/blob/db6c586d00fafaec11c51407d694dd11fe6bbf2a/wiki/Research/2026-12-05-adoption-channels-research.md)) | **Skip at launch**; check sidebar later |
| **Product Hunt** | — | Live product only; featuring favors useful/novel/high-craft; no vote manipulation ([featuring guidelines](https://help.producthunt.com/en/articles/9883485-product-hunt-featuring-guidelines)) | Week 2, Tue–Thu 12:01am PT; solo-founder expectation: 300–800 visitors ⚠️; credibility + backlink more than traffic |
| **X (build in public)** | — | No formal rules; don't spam-tag influencers | Launch thread + GIF; daily small wins; engage AI-builder communities |
| **LinkedIn** | — | — | Founder story carousel: "I tested 10 AI-built sites…" (own/opt-in) |
| **TikTok / YouTube Shorts / Reels** | — | Native upload, no watermarks | The 60s demo cut; "40 strangers" hook; series potential ("site vs 40 strangers" episodes) |
| **Discord: Lovable (160k+ ✅, [official](https://lovable.dev/discord)), Bolt, Cursor, Replit, v0** | — | Showcase/self-promo channels only; read each server's rules; give help before promoting | Beta testers + opt-in benchmark volunteers; showcase post with GIF |
| **dev.to / Hashnode** | — | Canonical-link friendly | "Your AI-built site passes Lighthouse and dies at 40 users" — the educational anchor article |
| **GitHub itself** | — | — | Action Marketplace, `good first issue`, Discussions, awesome-list PRs (awesome-selfhosted, awesome-load-testing, vibe-coding tool lists) — slow but compounding |

### 4.2 Launch sequence (order matters)

- **D-14 → D-7 (prep):** repo polish + GIF + sample report + landing + Action; seed issues; enable Discussions; **apply for r/vibecoding mod approval via X** (slow path — start now); recruit 5–10 opt-in beta sites from Discords; warm up Reddit account (genuine participation, 9:1 guideline); verify hosted demo works with **no signup**.
- **D-3 (soft launch):** beta testers + friendly Discord showcase channels; fix what they break; collect 2–3 quotes/report cards.
- **D-Day (Tue or Wed):** **Show HN** ~8–10am ET. Title: `Show HN: LoadParty – Paste a URL, get 40 visitors from 40 IPs, see what breaks`. Founder in comments all day. **+2h:** X launch thread (GIF + verdict card + repo). Same evening: LinkedIn story.
- **D+1:** r/SideProject post; r/indiehackers (the one allowed post); dev.to anchor article.
- **D+2:** r/vibecoding intro (if approved; educational format); r/ChatGPTCoding workflow post.
- **D+3:** r/selfhosted **New Project Megathread** (+AI flair if applicable); publish the 60s cut to TikTok/Shorts/Reels.
- **D+5/6 (Saturday):** r/webdev **Showoff Saturday** technical deep-dive.
- **D+7 → D+14:** **Product Hunt** (Tue–Thu, 12:01am PT; assets + maker first comment; reply to everything). Second X wave with PH results.
- **D+30:** **"The state of vibe-coded sites" data post** (own + opt-in sites, methodology published) → second HN/Reddit wave; r/selfhosted standalone post once project ≥3 months; awesome-list PRs; Action Marketplace push.
- **Ongoing:** weekly changelog/build-in-public post; answer every issue <24h; monthly "site vs 40 strangers" video episode with volunteer sites.

### 4.3 Launch-week checklist (condensed)

- [ ] Demo works logged-out; report permalink + OG card render correctly
- [ ] README GIF ≤5MB; social preview 1280×640 set
- [ ] Hosted verification + caps + kill switch live (abuse controls)
- [ ] Show HN title/draft written **by the founder, in their own words** (no AI text — HN rule ✅)
- [ ] X thread, LinkedIn post, dev.to article drafted; Reddit posts tailored per sub (no copy-paste cross-posting same day)
- [ ] r/vibecoding approval status confirmed; megathread located; Showoff Saturday date confirmed
- [ ] PH assets (gallery, video, first comment) scheduled
- [ ] Analytics on landing + report permalinks; UTM-free clean links for Reddit/HN
- [ ] Founder calendar blocked for comment-replying on D-Day and D+1
- [ ] Opt-in benchmark consents archived; methodology page published

### 4.4 Concrete post titles / hooks (pick 3–5)

1. **HN:** "Show HN: LoadParty – Open-source crowd load test: paste a URL, get 40 visitors from 40 IPs"
2. **X / TikTok:** "I sent 40 strangers to 10 AI-built websites. 7 fell over. Here's where they broke." *(own + opt-in sites)*
3. **r/SideProject:** "LoadParty – I built a dead-simple load test for people who ship sites with AI (open source, self-hostable)"
4. **dev.to / LinkedIn:** "Your AI-built site scores 95 on Lighthouse and dies at 40 users. Here's the data."
5. **r/webdev (Showoff Saturday):** "A load tester that speaks human: latency, Core Web Vitals under load, and 'what to fix' for non-SREs"
6. **PH tagline:** "Meet your first 40 visitors before launch day does."

### 4.5 Platform rules that will bite if ignored

- **HN:** no generated/AI-edited text in posts *or comments*; no upvote solicitation (friends, Slack rings); no signup wall on the demo; no landing-page-only Show HN; don't delete-and-repost. ✅ verified guidelines.
- **Reddit:** 9:1 participation guideline; r/webdev Saturday-only; r/selfhosted <3-month megathread rule + AI flair + production-ready/docs requirement; r/vibecoding mod-approval + one-intro-post rule; r/indiehackers one-post-per-product; r/SaaS 60-day mention budget. 🟡 all secondhand — confirm day-of.
- **PH:** live product only; no vote rings/exchanges; featuring is editorial. 🟡
- **Discords:** promo only in designated channels; help-first culture. ⚠️
- **General:** disclose founder identity everywhere; astroturfing accusations kill launches faster than bad products.

---

## 5. Monetization & open-source sustainability

### 5.1 What comparable tools charge (verified 2026-12-18)

| Tool | Free tier | Entry paid | Notes |
|---|---|---|---|
| **Loader.io** ✅ | 10k clients/test, 1 host, 1-min tests, 2 URLs | **$99.95/mo**: 100k clients, 10-min, unlimited hosts | Single US-East datacenter region; raw HTTP; DNS verification on paid ([pricing](https://loader.io/pricing)) |
| **Artillery Cloud** ✅ | 30 reports/mo, ≤5 workers, ≤30-min tests | **Team $199/mo**, Business $499/mo (annual −20%) | Distributed AWS/Azure; enterprise add-ons from $1,199/mo ([pricing](https://www.artillery.io/pricing)) |
| **Grafana Cloud k6** 🟡 | 500 virtual-user-hours/mo | **$19/mo platform fee** incl. 500 VUh, then **$0.15/VUh** | 20+ load zones; up to 1M VUs; enterprise min $25k/yr ([product page](https://grafana.com/products/cloud/performance-load-testing-k6/)) |
| **Grafana Synthetic Monitoring** ✅ | 100k API + 10k browser executions/mo | **$5/10k API**, **$50/10k browser** + $19/mo platform fee | Monitoring, not load ([product page](https://grafana.com/products/cloud/synthetic-monitoring/)) |
| **Checkly** ✅ | 1k browser + 10k API runs/mo, 10 uptime monitors | **Starter $24/mo**, Team $64/mo (billed annually) | Overage: $4/1k browser runs, $1.80/10k API; Playwright-based ([pricing](https://www.checklyhq.com/pricing/)) |
| **WebPageTest (LogicMonitor)** 🟡 | Starter: 300 runs/mo (one source says 150 ⚠️ — unresolved) | **Pro $18.75/mo** or **$180/yr (~$15/mo)**, 1,000 runs/mo | Real browsers, 40 locations, API; no concurrency ([signup page excerpt](https://www.webpagetest.org/signup), [PricingSaaS Nov 2026](https://pricingsaas.com/companies/catchpoint), [G2](https://www.g2.com/it/products/catchpoint-webpagetest/pricing), [SpeedVitals](https://speedvitals.com/blog/best-website-speed-testing-tools/)) |
| **Treo** ✅ | 50 CrUX pages, 5 sites, no Lighthouse | **Vital $75/mo**, Pro $185/mo, Scale $375/mo (annual −25%) | Speed monitoring only ([pricing](https://treo.sh/pricing)) |
| **k6 OSS / Locust / sitespeed / Unlighthouse / Lighthouse CI** ✅ | Free (Apache/MIT/AGPL) | — | Self-host infra is the only cost |

**Read of the market:** engineer tools cluster at $19–199/mo subscriptions; the *simple URL load test* (loader.io) is stuck at $99.95/mo with a frozen product; single-visitor browser tests are cheap ($15–19/mo). **Nobody sells a one-off, launch-day-sized crowd test for impulse money.** That's the wedge.

### 5.2 Recommended model (realistic for solo)

1. **Hosted free tier:** e.g., 3 tests/mo, 40 visitors, 60s, **datacenter IPs**, public report permalink, verification required. Purpose: demo loop + HN tryability + top-of-funnel. Cap hard; queue.
2. **Launch Pack — one-time $9–19:** 100–200 visitors, 5-min test, **residential/ISP IP option**, private report, fix-prompts, PDF/Markdown export, re-test after fixes. Bought the evening before a PH/HN launch. Impulse-priced against loader.io's $99.95 and Checkly's $24/mo.
3. **Founder plan — $19–29/mo:** scheduled tests (pre-launch + weekly regression), history/trends, alerts (email/Slack/webhook), 3–5 sites, monthly packs included. This is the retention product: "know before your users do."
4. **Later (only if pulled):** teams $49–79/mo, agency white-label reports, CI minute packs. Don't build enterprise anything in year one.
5. **GitHub Sponsors:** enable day one, treat as tip jar. Community consensus: donations rarely sustain a living, even for large projects ([discussion #195174](https://github.com/orgs/community/discussions/195174)) ⚠️ opinion, but consistent with experience.
6. **Sponsor/affiliate:** proxy/compute providers (e.g., Bright Data/Oxylabs-class, cloud credit programs) as "powered by" credits in reports/README; disclose affiliations. Whether specific programs accept this use case is **unverified** ⚠️ — and note some residential-proxy ToS restrict load testing; check before reselling.

**Open-core boundary (publish it):** OSS Apache-2.0 = CLI, local runner, report engine, GitHub Action, self-host orchestrator (BYO IPs/cloud). Closed = managed multi-IP fleet (residential/ISP), scheduling/history/alerts, teams, hosted verification/abuse stack. The free OSS path must be genuinely useful (single-machine crowd from one IP + full report) so the community trusts the project; the paid path sells *IP diversity, scale, and convenience* — things a solo founder can't self-host cheaply.

### 5.3 Unit-economics sketch (⚠️ estimates, not quotes)

- A 40-visitor × 60s real-browser test moves roughly **100–200MB** (2–5MB/page × ~40 loads + assets).
- **Residential proxies at retail ≈ $4–8/GB** (range $1–15/GB across providers: [aimultiple](https://aimultiple.com/proxy-pricing), [ProxyFacts on Bright Data $4/GB PAYG promo](https://proxyfacts.com/blog/bright-data-vs-oxylabs), [Vendr $8–15/GB](http://vendr.com/marketplace/bright-data)) → **~$0.4–1.6 per residential test**. A $9–19 pack keeps ~80–95% gross margin at small scale.
- **Datacenter IPs on your own cloud ≈ $0.01–0.10/test** (egress + a few small containers) → free tier is sustainable with caps + queue + verification.
- Real costs are **abuse handling, support, and your time**, not compute. Price the pack so a support ticket doesn't erase the margin.

### 5.4 Realistic solo-founder path (judgment)

- **Months 0–3:** OSS + free hosted tier; goal 1–2k stars, 50–100 hosted signups, 10 paying pack buyers. Revenue: tens of dollars. The repo *is* the marketing.
- **Months 3–6:** Launch Packs + Founder plan; Action Marketplace distribution compounds; goal $100–500/mo.
- **Months 6–12:** if the niche resonates, $500–2k/mo is plausible; sponsors/affiliates are bonus. Don't quit the day job on this alone; don't build team/enterprise features before pull exists.
- Sustainability rule: **every paid feature must also reduce your support load** (better reports, fix-prompts, scheduled alerts) — otherwise solo margins die in tickets.

---

## 6. Risks & open questions

1. **Abuse/DoS liability** — hosted verification + caps + ToS are launch blockers, not polish. OSS self-host misuse is reputational risk; document limits loudly. (Design requirement, judgment.)
2. **Benchmark consent** — only own/opt-in sites; publish methodology; archive consents. One unsolicited test can become the top comment on your Show HN.
3. **Name/trademark** — RDAP/npm/GitHub checks ≠ trademark clearance. Do a real search before registering anything. ⚠️
4. **Community AI-fatigue** — HN explicitly warns against "quickly-generated one-offs" ✅; r/selfhosted requires AI flair 🟡; r/opensource reportedly bans AI projects ⚠️ (unverified). Lead with craft and data, disclose AI use honestly, never astroturf.
5. **Incumbent response** — k6 Studio / Gatling Studio / VegaLoad MCP show the "easier, agent-native" direction is being explored. Differentiate on zero-config + IP diversity + plain-English fixes + audience, and ship fast. ✅
6. **Platform-rule drift** — every Reddit rule here is secondhand; re-read sidebars day-of. LaunchList/mirror dates are Oct–Nov 2026.
7. **Loader.io status ambiguity** — official site live with 2026 copyright ✅ vs one directory calling it discontinued ⚠️. Either way: neglected incumbent = opening, but verify its actual test execution still works before citing it as a live alternative in copy.
8. **WebPageTest free-tier runs** — 300/mo (official signup excerpt, G2) vs 150/mo (SpeedVitals) ⚠️ unresolved; don't quote a number in comparison copy without re-checking.
9. **Solo bandwidth** — 8 channels is too many. Do HN + X + r/SideProject + r/vibecoding properly; everything else is opportunistic.
10. **Residential-proxy ToS** — some providers prohibit load/stress testing through their networks ⚠️; confirm before building the paid IP-diversity feature on them.

---

## 7. Sources (all accessed 2026-12-18)

**GitHub API (stars/licenses/activity ✅):**
- https://api.github.com/repos/grafana/k6 · https://api.github.com/repos/locustio/locust · https://api.github.com/repos/artilleryio/artillery · https://api.github.com/repos/catchpoint/WebPageTest · https://api.github.com/repos/GoogleChrome/lighthouse-ci · https://api.github.com/repos/GoogleChrome/lighthouse · https://api.github.com/repos/sitespeedio/sitespeed.io · https://api.github.com/repos/harlan-zw/unlighthouse · https://api.github.com/repos/checkly/checkly-cli · https://api.github.com/repos/mcollina/autocannon · https://api.github.com/repos/alexfernandez/loadtest · https://api.github.com/repos/gatling/gatling · https://api.github.com/repos/vegaload/vegaload · https://api.github.com/repos/swarmlet/swarmlet
- https://raw.githubusercontent.com/catchpoint/WebPageTest/master/LICENSE.md (PolyForm Shield 1.0.0 ✅)

**Name availability (✅ checks; ⚠️ not trademark clearance; nothing purchased):**
- https://registry.npmjs.org/<name> (12 names) · https://api.github.com/users/<name> · https://api.github.com/search/repositories?q=<name>+in:name
- RDAP: https://rdap.org/domain/<name>.{com,dev,io} · https://rdap.verisign.com/com/v1/domain/<name>.com · https://rdap.identitydigital.services/rdap/domain/<name>.io (429s retried; all 12 names resolved)

**Pricing (✅ fetched / 🟡 official excerpt + corroboration):**
- https://loader.io/ and https://loader.io/pricing ✅
- https://www.artillery.io/pricing ✅
- https://www.checklyhq.com/pricing/ ✅
- https://grafana.com/products/cloud/synthetic-monitoring/ ✅ (pricing cards in page)
- https://grafana.com/products/cloud/performance-load-testing-k6/ 🟡 (page fetched; pricing cards via official-page search excerpt, EN+JA consistent)
- https://treo.sh/pricing ✅
- https://www.webpagetest.org/signup 🟡 (search excerpt; page now redirects to Catchpoint→LogicMonitor) · https://pricingsaas.com/companies/catchpoint · https://www.g2.com/it/products/catchpoint-webpagetest/pricing · https://speedvitals.com/blog/best-website-speed-testing-tools/ · https://www.logicmonitor.com/pricing/web-performance-optimization (fetched, content truncated)
- https://www.logicmonitor.com/press/page/49?press_releases_lmPage=2 (Catchpoint acquisition completed Dec 2, 2025 🟡) · https://www.abondance.com/outils-seo/webpagetest (Catchpoint acquired WPT 2020 ⚠️)

**Launch precedents (✅ HN Algolia API):**
- https://hn.algolia.com/api/v1/search?query=load%20testing&tags=show_hn&numericFilters=points%3E30
- Items: https://news.ycombinator.com/item?id=14279389 (k6, 2017, 101pts) · id=10974169 (Goad, 2016, 69) · id=30025804 (Loadjitsu, 2022, 67) · id=38445762 (Multiple, 2023, 38) · id=45993711 (Gatling Studio, 2025-11-20, 6) · id=39783223 (Memories, 2024, 797) · id=46135067 (Fresh, 2025-12, 187) · id=43822659 (web-eval-agent, 2025, 84)

**Platform rules:**
- https://news.ycombinator.com/showhn.html ✅ · https://news.ycombinator.com/newsguidelines.html ✅
- https://getlaunchlist.com/directories/subreddits/r-selfhosted 🟡 (Nov 17, 2026; quotes sub rules) · https://getlaunchlist.com/directories/subreddits/r-sideproject 🟡 (Oct 28, 2026) · https://getlaunchlist.com/directories/subreddits/r-vibecoding 🟡 (Nov 17, 2026) · https://getlaunchlist.com/directories/subreddits/r-webdev 🟡
- https://old.feddit.dk/comment/21042582?source ⚠️ (r/selfhosted rule-2 mirror, Jun 2026)
- https://github.com/tylerjrbuell/reactive-agents-ts/blob/db6c586d00fafaec11c51407d694dd11fe6bbf2a/wiki/Research/2026-12-05-adoption-channels-research.md ⚠️ (r/opensource AI-ban claim — unverified)
- https://help.producthunt.com/en/articles/9883485-product-hunt-featuring-guidelines 🟡
- Reddit direct fetches returned 403 (all rules secondhand).

**Audience / why-now:**
- https://www.cncf.io/blog/2026/09/09/how-cloud-native-goes-ai-native/ 🟡 (vibe-coded apps vs production)
- https://supabase.com/pricing ✅ (Micro: 60 direct / 200 pooler connections; free Realtime 200 concurrent; free Edge Functions 500k invocations)
- https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/ 🟡 (Free: 300 credits/mo hard limit)
- https://awesome-directories.com/blog/hacker-news-front-page-guide/ ⚠️ (HN front page 10–30k visitors/24h)
- https://dowhatmatter.com/guides/product-hunt-vs-hacker-news-pre-seed ⚠️ (PH top-10 1.5–3k/48h) · https://dev.to/ahmet_saridag_9232a4f1a24/does-product-hunt-still-work-for-indie-app-launches-what-actually-happened-when-i-tried-it-1ona ⚠️ (solo PH 300–800)
- https://lovable.dev/discord ✅ (160k+ builders) · https://daily.dev/blog/best-subreddits-for-ai-coding/ 🟡 · https://www.deadsubs.com/r/ChatGPTCoding 🟡 (~412k, Nov 2026) · https://madsalt.tech/blog/lovable-alternatives/ ⚠️ (r/lovable, r/boltnewbuilders activity)
- https://github.com/orgs/community/discussions/195174 ⚠️ (Sponsors-as-living debate)

**Competitive signals / costs:**
- https://perf.jmeter.ai/tools/vegaload/ 🟡 · https://theresanaiforthat.com/mcp/vegaload/ 🟡 (VegaLoad MCP)
- https://perf.jmeter.ai/?trk=keyword-landing-page-text#2 ⚠️ (loader.io "discontinued" discrepancy)
- https://aimultiple.com/proxy-pricing ⚠️ ($1–15/GB residential) · https://proxyfacts.com/blog/bright-data-vs-oxylabs ⚠️ ($4/GB PAYG promo) · http://vendr.com/marketplace/bright-data ⚠️ ($8–15/GB)

*End of report. Only this file was created/modified.*
