# Crowdload — Positioning, naming, launch & monetization playbook

**Date:** 2026-12-18. Companion to [ARCHITECTURE](ARCHITECTURE.md), [MVP-ROADMAP](MVP-ROADMAP.md), [COST-MODEL](COST-MODEL.md). Full source notes and verification flags: [research/04-market-launch.md](../research/04-market-launch.md).

---

## 1. Positioning

### 1.1 The category and the one-liner

**Category to own:** **crowd load test** — a launch-day ritual, not a performance-engineering tool. Avoid "synthetic monitoring" (owned by Checkly/Grafana) and "performance testing" (reads like an SRE chore).

**One-sentence pitch:**
> *LoadParty is an open-source crowd load test: paste any URL and 40 real visitors from 40 different IPs hit your site at once, then a friendly report shows latency, errors, Core Web Vitals, where it broke, and what to fix — no scripts, no YAML, no SRE required.*

**Tagline options (pick one, use it everywhere):**
1. **"Meet your first 40 visitors before launch day does."** ← recommended; strongest emotional hook
2. "Paste a URL. 40 strangers walk in. See what breaks."
3. "Will your AI-built site survive launch day?"
4. "Load testing for people who ship, not SREs."
5. "Throw a launch party your site can survive." (fits `loadparty`)
6. "Your site's first crowd — on your terms." (fits `visitstorm`)

**Opening hook for posts/video:**
> "AI lets anyone ship a production website in a weekend. Nobody load-tests them. So their first load test is launch day — conducted by strangers, for free, in public."

### 1.2 Why now (and why it is believable)

- **AI-built sites skip production hardening.** Vibe-coded apps routinely hit production walls; "apps get built at 100 miles an hour, get deployed at 85, and screech to a halt at anything resembling production" ([CNCF, Sep 2026](https://www.cncf.io/blog/2026/09/09/how-cloud-native-goes-ai-native/)).
- **Free tiers break at exactly this size.** Supabase free Micro has **60 direct / 200 pooled Postgres connections**; Realtime free is 200 concurrent peak; Edge Functions free is 500k invocations ([Supabase pricing](https://supabase.com/pricing)). Netlify Free has a **300 credits/month hard limit** ([Netlify docs](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/)). AI-generated code often opens a DB connection per request without pooling — 40 concurrent visitors is where it snaps.
- **Launch spikes are real and bursty.** A front-page HN day is on the order of 10k–30k visits/24h (secondary sources; treat as directional). A solo Product Hunt launch is hundreds of visits. With slow pages, instantaneous concurrency in the tens is normal. **40 concurrent visitors is a conservative, honest simulation of a small launch spike** — not a claim that everyone gets 40 at once.
- **Incumbents moved upmarket.** k6/Gatling now have recording studios, but still target engineers; Grafana/Checkly/Treo sell to teams; loader.io's UX is the closest predecessor but is raw HTTP from one US-East datacenter and visibly under-invested. Nobody is courting the Lovable/Bolt/Cursor/v0 founder.
- **Agent-native tailwind.** The audience lives in Cursor/Claude Code/v0. An **MCP server + copy-paste fix prompts** lets the agent that built the site also run the crowd test and apply fixes. VegaLoad (Oct 2026) shows the agent-runnable load-test thesis is emerging; nobody has combined it with real browsers + IP diversity + a human report.

### 1.3 Who it is for (ICP)

**Primary:** solo founders / vibe-coders who shipped a public site with Lovable, Bolt, v0, Cursor, Replit, or Claude Code and are about to post it on X/HN/Product Hunt/Reddit. They know Lighthouse; they don't know VUs, k6, or connection pools. They deploy on Vercel/Netlify/Cloudflare/Lovable/Supabase free tiers.

**Secondary:** agencies/indie hackers shipping client sites who want a repeatable pre-launch check (later paid tier).

**Not for (v1):** SRE teams running 10k-VU soak tests (use k6/Gatling), API-only load testing, or anyone testing sites they don't own.

### 1.4 The "Lighthouse lied to you" wedge

The report's most shareable insight should be: **a site can score 95 on Lighthouse and break at 40 visitors.** Lighthouse is one visitor, one moment, often in a lab; our test runs 40 real browsers concurrently across regions and shows the concurrency curve, error timeline, and mobile LCP under load. That is the story that makes founders screenshot the report.

### 1.5 Sample report & demo storyboard

The report is the marketing. Use [sample-report.html](../sample-report.html) as the design target:
- Verdict banner with the breaking point ("held at 40, but...") — screenshot-able.
- Concurrency curve + where errors start.
- Plain-English error translation ("429 = rate-limited", "500s + DB pool = connections exhausted").
- Prioritized fixes with expected impact and **copy-paste prompt for Cursor/Claude Code**.
- Honest "what this didn't prove" section — builds trust and preempts HN criticism.
- Public share permalink + OG image verdict card (growth loop).

**60-second demo / TikTok cut:**
1. 0–3s: "Your AI-built site vs. 40 strangers."
2. 3–10s: paste URL, hit go; counter climbs 1→40; map/IP dots light up across regions.
3. 10–25s: live curve bends; errors tick; one browser tile shows a failed API call.
4. 25–45s: report flips in: "Held at 40 — but the availability widget failed for 70% of visitors. Mobile LCP 3.9s." → fix list → "paste this into Cursor."
5. 45–60s: CTA: `npx loadparty <url>` + repo + "open source, self-hostable."

Record on a **deliberately fragile demo app you own** (e.g., a Lovable/Next.js app on Supabase free with no pooling + a 1.8 MB hero) so the breakage is real and reproducible. Keep the README GIF ≤15s, ≤5 MB, captions baked in.

**Benchmark content (D+30):** *"I sent 40 visitors from 40 IPs to 10 AI-built websites. 7 fell over."* — **only your own sites and written opt-in volunteers**. Recruit from Lovable/Bolt Discords, r/vibecoding, indie friends; publish methodology; anonymize unless they want credit; archive consent; offer free re-tests. One unsolicited load test on a third-party site can become the top comment on your Show HN and violates the product's own ethics.

---

## 2. Naming

Availability was checked on **2026-12-18** via npm registry, GitHub org/user + repo search, and RDAP (.com/.dev/.io). **These are not trademark clearances; nothing was purchased.** Re-check and do a USPTO/EUIPO + common-law search before registering.

| Candidate | npm | GH org | .com | .dev | .io | Verdict |
|---|---|---|---|---|---|---|
| **loadparty** | free | free | **free** | free | free | **Top pick.** Fun, pronounceable, "a party of visitors"; verb-able ("loadparty your site") |
| **visitstorm** | free | free | **free** | free | free | **Runner-up.** More descriptive/serious; "visitors as a storm" |
| launchrush | free | free | taken | free | free | Strong launch association; .com gone |
| loadling | free | free | taken | free | free | Cute; minor repo squatter; .com gone |
| gueststorm | free | free | taken | free | free | "Guests" metaphor; .com gone |
| herdtest | free | free | taken | free | free | Herd = crowd; small existing repo; .com gone |
| spikecheck | free | free | taken | free | free | Traffic-spike framing; generic; .com gone |
| rushcheck | free | free | taken | free | free | Rush-hour framing; existing repo; .com gone |
| vibeload | free | taken | taken | free | free | Perfect resonance, but org + .com taken; only `.dev` viable |
| crowdprobe | free | taken | taken | free | free | Org taken; "probe" is engineer-coded |
| crowdcheck | free | taken | taken | taken | taken | **Drop** |
| swarmlet | free | taken | taken | taken | free | **Drop** — 815★ archived PaaS collision |

**Recommendation:**
- **`loadparty`** if you want a brand with personality — fits the friendly report, launch-party framing, social posts, and merch/stickers. Use tagline #1 or #5.
- **`visitstorm`** if you want instant descriptiveness and a more serious infra brand.
- **`Crowdload`** (the placeholder used in this design) is descriptive and npm/GitHub-org free, but its **.com is registered** (spot-checked 2026-12-18). Use it only as a placeholder or with a modifier; `loadparty`/`visitstorm` are cleaner.

**Before registering:** trademark search (USPTO/EUIPO + web), say it aloud on a call, check X/GitHub/Discord handles, verify `.com`/`.dev` and npm scope, and confirm the name doesn't box you in if you expand beyond launch testing. Avoid "vibe" in the product name if you want longevity; use "vibe-coders" in copy.

---

## 3. Repo & launch assets

### 3.1 README order (first screen wins)

1. **Hero:** name + one-line pitch + **15s demo GIF above the fold** + badges (CI, license, npm/Docker version, stars).
2. **Try it in 30 seconds:** hosted demo link with **first test requiring no signup** (critical for HN), `npx loadparty https://your.site`, `docker run` one-liner.
3. **Sample report screenshot** — verdict card is the money shot.
4. **What you get:** p50/p95/p99, plain-English error breakdown, CWV under load vs single-visitor baseline, failure timeline, prioritized fixes + copy-paste AI prompts.
5. **Why this exists:** the vibe-coder story + free-tier limits (Supabase 60 connections, Netlify 300 credits) + "40 strangers ≈ your launch spike."
6. **How it works:** one architecture diagram (browser runners, IP diversity, scheduler, report).
7. **Honest comparison:** k6 / Locust / Artillery / loader.io / Lighthouse / WebPageTest — say what they do better.
8. **GitHub Action** 5-line YAML + PR-comment screenshot.
9. **Self-hosting** (bring your own cloud/IPs) + limits.
10. **Ethics & safety:** own/authorized sites only; verification; caps; what "40 unique IPs" does and doesn't prove.
11. Roadmap, Contributing, Code of Conduct, License, Sponsors, Discussions, star-history footer.

### 3.2 Repo hygiene checklist

- [ ] Issue templates (bug: URL + report link + expected/actual; feature: problem-first), PR template, `CONTRIBUTING.md` (dev setup ≤3 commands), `CODE_OF_CONDUCT.md`, `SECURITY.md` (vulnerability + abuse reporting).
- [ ] 8–12 seeded issues; ≥5 labeled `good first issue` (report copy, error-explanation recipes, fix-prompt recipes, fixtures, docs, provider modules).
- [ ] GitHub Discussions on (Q&A + Show-and-tell of report cards). **Skip Discord at launch** — solo bandwidth; revisit at ~1k stars.
- [ ] CI: lint/types/unit + smoke load against a **local fixture** (never third-party); release automation (changesets/release-please); semver; npm + Docker images + GitHub Releases with human changelogs.
- [ ] **GitHub Action** in Marketplace: `uses: loadparty/action@v1`; inputs `url`, `visitors` (default 40), `profile`, `api-key`, budgets; posts/updates PR comment; hosted API only (not load from runners). Every adopting repo compounds distribution.
- [ ] **Social preview 1280×640:** verdict card + "40 visitors. 40 IPs. One honest report." Treat as ad creative — it unfurls on X/Slack/HN.
- [ ] **Landing page:** one page, interactive demo (first test no signup), 60s video, sample report, pricing teaser, OSS links. Report permalinks are SEO/LLM-citation surface.
- [ ] Docs: quickstart, CLI reference, self-host, Action, "reading your report" for non-engineers, IP modes, methodology, safety/allowlisting.
- [ ] **`llms.txt` + MCP server** so Cursor/Claude Code can discover and run the test ("make my site survive 40 visitors"); fix prompts in report.
- [ ] star-history chart, topics (`load-testing`, `core-web-vitals`, `vibe-coding`, `self-hosted`, `github-actions`), awesome-list PRs (`awesome-selfhosted`, awesome load-testing, vibe-coding lists).
- [ ] Analytics on landing/report; UTM-free clean links for HN/Reddit; report OG cards.

### 3.3 License & open-core boundary

**Recommended: Apache-2.0** for the core (explicit patent grant; enterprise-friendly; still permissive). MIT is a fine simpler alternative. Avoid AGPL for the core (adoption + contributor cost; k6 owns that lane) and avoid PolyForm/source-available (WebPageTest's cautionary tale: non-OSI license + community ossification).

**Publish the open-core boundary so contributors aren't bait-and-switched:**
- **OSS (Apache-2.0):** CLI, probe agent, browser + HTTP engine, report engine, GitHub Action, self-host orchestrator (BYO cloud/IPs/proxies), fixtures, docs.
- **Hosted/closed:** managed probe fleet + ephemeral Crowd IPv4 fleet, verification/abuse system, scheduling/history/alerts, team/billing, managed share infrastructure. 
- **Trust rule:** the OSS path must be genuinely useful (local single-machine crowd + full report + self-host probes). The paid path sells *managed IP diversity, scale, convenience, and recurring checks* — things a solo founder can't self-host cheaply.

---

## 4. Launch sequence

### 4.1 Channels and what matters

| Channel | Role | Rules that bite |
|---|---|---|
| **Show HN** | Primary launch. Tryable, no signup wall, founder voice, honest | No generated/AI-edited text in posts or comments; no vote solicitation; no landing-page-only posts; non-trivial project. Tue–Thu ~8–10am ET. |
| **X** | Launch thread + build-in-public; GIF + surprising stat; report cards | Don't spam-tag; founder voice; reply to comments |
| **r/SideProject** (~905k) | D+1; founder story + GIF + "roast my report" | Feedback-oriented; format `[Name] – [description]` |
| **r/indiehackers** (~202k) | D+1; launch story with numbers | **One self-promo post per product** |
| **dev.to / Hashnode** | D+1 anchor article: "Your AI-built site scores 95 on Lighthouse and dies at 40 users" | Canonical link; educational payload |
| **r/vibecoding** (~399k) | D+2; educational intro | **Dev tools need mod approval first** (join X community, post, wait for DM); one intro post; project posts must teach; link-drops removed. Start approval at D-14. |
| **r/ChatGPTCoding** (~412k) | D+2; workflow/lessons post | Read rules; no drive-by ads |
| **r/selfhosted** (~871k) | D+3; New Project Megathread | <3-month-old projects → megathread only; production-ready + docs; AI flair; standalone post at month 3+ |
| **TikTok / Shorts / Reels** | D+3; 60s "40 strangers" cut | Native upload, no watermarks, hook in 2s |
| **r/webdev** (~3.3M) | D+5/6 Saturday; technical deep-dive | **Showoff Saturday only**, technical not commercial |
| **Product Hunt** | Week 2, Tue–Thu 12:01am PT; asset + maker comment | Live product; no vote rings; editorial featuring; solo PH ~300–800 visitors (directional) |
| **Discord (Lovable 160k+, Bolt, Cursor, Replit, v0)** | Beta testers + opt-in benchmark sites | Showcase/promo channels only; help first |
| **LinkedIn** | Story carousel / data post | Founder story; own/opt-in data |
| **r/SaaS, r/startups, r/Entrepreneur** | Low priority; weekly threads only | r/SaaS ≤1 mention/60 days; r/startups weekly thread; r/Entrepreneur bars promo |
| **r/opensource** | Skip at launch (unverified claim of AI-project ban; check later) | — |

Reddit rules above are secondhand (Reddit blocked direct fetch); **re-read each sidebar on posting day**. Never copy-paste the same post across subs on the same day.

### 4.2 Timeline

**D-14 → D-7 (prep)**
- Repo polish, GIF, sample report, landing, Action, docs; seed issues; Discussions on.
- **Start r/vibecoding mod approval via X now** (slow path).
- Recruit 5–10 opt-in beta sites from Discords; warm up Reddit account with genuine participation (9:1).
- Ensure the hosted demo works **logged out**; test OG cards and report permalinks.
- Verify hosted safety controls (verification, caps, kill switch, SSRF) before any public traffic.

**D-3 (soft launch)**
- Beta testers + friendly Discord showcase channels; fix what they break; collect 2–3 quotes/report cards; record the demo on a fragile app you own.

**D-Day (Tue or Wed)**
- **Show HN ~8–10am ET:** `Show HN: LoadParty – Paste a URL, get 40 visitors from 40 IPs, see what breaks` (write it yourself, in your own words).
- Founder in comments all day; no AI-generated comments; answer technical questions with real numbers.
- +2h: X launch thread (GIF + verdict card + repo); same evening: LinkedIn story.

**D+1**
- r/SideProject post; r/indiehackers (the one allowed post); dev.to anchor article ("Lighthouse lied to you" data/story).
- Reply to every comment/issue <24h.

**D+2**
- r/vibecoding intro (if approved; educational, not a link drop); r/ChatGPTCoding workflow post.

**D+3**
- r/selfhosted New Project Megathread (+ AI flair); publish 60s cut to TikTok/Shorts/Reels.

**D+5/6 (Saturday)**
- r/webdev Showoff Saturday technical deep-dive: architecture + report anatomy + what the first 100 tests taught you.

**Week 2**
- Product Hunt (Tue–Thu, 12:01am PT): gallery, 60s video, maker first comment, reply to everything; second X wave with results.

**D+30**
- **"State of vibe-coded sites" data post** (own + opt-in sites; methodology published): second HN/Reddit wave; r/selfhosted standalone once ≥3 months; awesome-list PRs; Action Marketplace push.
- Ongoing: weekly changelog/build-in-public; monthly "site vs 40 strangers" episode with a volunteer.

### 4.3 Post titles / hooks (pick 3–5, tailor per platform)

1. **HN:** `Show HN: LoadParty – Open-source crowd load test: paste a URL, get 40 visitors from 40 IPs`
2. **X / TikTok:** "I sent 40 strangers to 10 AI-built websites. 7 fell over. Here's where they broke." *(own + opt-in sites)*
3. **r/SideProject:** "LoadParty – I built a dead-simple load test for people who ship sites with AI (open source, self-hostable)"
4. **dev.to / LinkedIn:** "Your AI-built site scores 95 on Lighthouse and dies at 40 users. Here's the data."
5. **r/webdev (Showoff Saturday):** "A load tester that speaks human: latency, Core Web Vitals under load, and 'what to fix' for non-SREs"
6. **Product Hunt tagline:** "Meet your first 40 visitors before launch day does."

### 4.4 Launch-week checklist

- [ ] Demo works logged out; report permalink + OG card render; no signup wall for first test.
- [ ] README GIF ≤5 MB; social preview 1280×640; star-history.
- [ ] Hosted verification + caps + kill switch live; abuse inbox monitored.
- [ ] Show HN title/post written by founder (no AI text); comments planned.
- [ ] X thread, LinkedIn, dev.to drafts; Reddit posts tailored per sub.
- [ ] r/vibecoding approval confirmed; megathread located; Showoff Saturday date confirmed.
- [ ] PH assets + maker comment ready.
- [ ] Analytics on landing/report; clean links; founder calendar blocked D-Day/D+1.
- [ ] Opt-in benchmark consents archived; methodology page live.
- [ ] Status page + incident contact; support email; pricing page (or "free during beta").

---

## 5. Monetization & sustainability

### 5.1 Comparable pricing (verified 2026-12-18; see research for flags)

| Tool | Free | Entry paid | Note |
|---|---|---|---|
| Loader.io | 10k clients/test, 1 host, 1-min | **$99.95/mo** | Raw HTTP, one US-East region, frozen UX |
| Artillery Cloud | 30 reports/mo | **$199/mo** | Distributed workers; enterprise add-ons |
| Grafana Cloud k6 | 500 VUh/mo | **$19/mo** + $0.15/VUh | 20+ zones; up to 1M VUs |
| Checkly | 1k browser runs/mo | **$24/mo** | Playwright monitoring, not load |
| WebPageTest | ~300 runs/mo (source conflict) | **~$18.75/mo** | Real browsers, no concurrency |
| Treo | limited CrUX | **$75/mo** | Monitoring only |

**Read:** engineer tools are $19–199/mo subscriptions; single-visitor browser tests are ~$15–19/mo; the simple URL load test sits at $99.95/mo with a dated product. **Nobody sells a one-off, launch-day-sized crowd test for impulse money.** That is the wedge.

### 5.2 Recommended model

| Tier | Price | Includes | Cost floor | Role |
|---|---|---|---|---|
| **OSS / local** | $0 | CLI, probe, report, self-host, BYO cloud/proxies | $0 | Adoption, trust, distribution |
| **Free hosted** | $0 | 3 Launch tests/mo (40 visitors, 2 regions, 2–3 min), 1 sandbox/domain, datacenter IPs (IPv6 `/64` where supported), public share opt-in, queue | ~$0.10–$0.30/user/mo | HN tryability + growth loop |
| **Launch Pack** | **$9–19 one-time** | One hero run: **40 unique IPv4s Crowd mode** (or 100–200 hybrid visitors), 5 min, private report, copy-paste AI fix prompts, one re-test after fixes, PDF/Markdown | ~$0.60–$1.20 (Crowd VMs + report) | Impulse buy before a PH/HN launch; undercuts loader.io $99.95 |
| **Founder** | **$19–29/mo** | Weekly/scheduled checks, 3–5 sites, history/trends, alerts (email/Slack/webhook), Launch Packs included, CI budgets | ~$2–5/mo used | Retention: "know before your users do" |
| **Later** | $49–79/mo | Teams, agency white-label, CI packs, extra regions | — | Only if pulled |
| **Sponsors** | tip jar | GitHub Sponsors, compute/proxy credits (disclosed) | — | Bonus, not the business |

**Crowd IPs in Launch Pack = our own ephemeral IPv4 fleet (clean, ToS-safe), not bundled residential proxies.** If you later add a residential/ISP option, use BYOP or a provider with **written approval** (e.g., Geonode's AUP explicitly requires own/control + advance approval); residential proxies cost ~$0.40–$1.60/test at 120–200 MB and carry AUP/ethics/detection risk. Don't make it the default.

**Never paywall the safety or the report basics.** Verification, caps, and "what this didn't prove" are free and non-negotiable. The free OSS path must stay genuinely useful.

### 5.3 Realistic solo path

- **Months 0–3:** OSS + free hosted tier; goal 1–2k stars, 50–100 hosted signups, 10 Launch Pack buyers. Revenue: tens of dollars. **The repo is the marketing.**
- **Months 3–6:** Launch Packs + Founder plan + Action Marketplace; goal $100–500/mo.
- **Months 6–12:** if the niche resonates, $500–2k/mo is plausible; teams/agency add-ons only if pulled. Don't quit the day job on this alone.
- **Sustainability rule:** every paid feature must also reduce support load (better reports, fix prompts, scheduled alerts). Compute is cheap; your time is the real cost.
- **What to measure:** activation (verify → first report), share rate, Launch Pack conversion, Pro retention, cost/run, queue time, support minutes per paying user.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| **Abuse / DDoS-as-a-service liability** | Own/authorized verification before every hosted run; preview sandbox; caps; auto-abort; SSRF guard; kill switch; audit logs; ToS; abuse inbox. This is a launch blocker, not polish. |
| **Unsolicited benchmark test** | Only own/opt-in sites with archived consent; publish methodology; anonymize; offer re-tests. |
| **Name/trademark** | RDAP/npm/GitHub checks ≠ trademark clearance; do a real search before registering. |
| **HN/Reddit AI fatigue** | Founder voice, no AI-generated posts/comments, disclose AI use, lead with craft + real data, never astroturf. |
| **Residential proxy ToS** | Own VMs / BYOP / written approval; don't bundle without permission. |
| **Incumbent move (k6/Gatling Studio, VegaLoad MCP)** | Differentiate on zero-config + IP provenance + plain-English fixes + audience + speed. Ship and iterate. |
| **Loader.io status ambiguity** | Verify it still runs before citing as a live alternative; focus on UX gap, not its status. |
| **Solo bandwidth** | Do HN + X + r/SideProject + r/vibecoding properly; everything else opportunistic. Skip Discord/teams/enterprise in year one. |
| **Platform rule drift** | Re-read sidebars and HN guidelines on posting day; rules in this doc are secondhand. |
| **"40 visitors" overpromise** | Be precise: 40 concurrent sessions, 3 regions, IP type shown; "not residential; analytics may filter." |

---

## 7. Next 7 days (if you start now)

1. **Pick a name** from the shortlist; run trademark + handle checks; register domain/npm/GitHub org; create the repo.
2. **Run spikes 1–3** (IPv6 `/64`, per-context proxy, 40 contexts on 16 GB) and one 40-VM Vultr crowd test (~$1). Write down real numbers; use them in the README.
3. **Build the fragile demo app you own** (e.g., Next.js + Supabase free, no pooler, 1.8 MB hero) and record the 60s demo; it doubles as test fixture + launch content.
4. **Register waitlist + publish sample report** (use `sample-report.html`); start build-in-public X posts.
5. **Start r/vibecoding mod approval** and line up 5–10 opt-in beta sites.
6. **Write the QA checklist**: only your own/opted-in sites; no unsolicited load tests; verification + caps before public launch.
