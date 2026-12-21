# Crowdload — Architecture & product design

**Status:** design draft, 2026-12-18. Working name `Crowdload`.  
**Companion docs:** [README](../README.md) · [COST-MODEL](COST-MODEL.md) · [MVP-ROADMAP](MVP-ROADMAP.md) · [LAUNCH-PLAYBOOK](LAUNCH-PLAYBOOK.md) · [research/](../research/)

---

## 1. Goals, non-goals, principles

### Goals

1. A founder/vibe-coder can answer **"Will my site survive launch day?"** in under 5 minutes, without writing a script.
2. Simulate **30–40 concurrent visitors with real browsers**, extendable to 100–500 visitors for capacity tests.
3. Measure both **did it hold** (latency, errors, throughput) and **did it feel good** (Core Web Vitals, per region/device).
4. Test from **multiple networks and IPs**, and be explicit about what that does and does not prove.
5. Run cheaply: **$0–15/month** to validate, **$40–100/month** for a reliable hosted beta, **<$0.10 marginal** per normal test, **~$0.30–$1.10 (typical ~$0.56)** per guaranteed 40-IPv4 crowd run.
6. Be a credible open-source project: Apache-2.0 core, one-command self-host, clean contributor path, no AGPL landmine in the core.

### Non-goals (MVP)

- Not a DDoS/stresser, not an "unlimited VUs" service, not a WAF-evasion tool.
- Not a full RUM/analytics platform, not a synthetic monitoring suite (that is a later paid tier).
- Not a general-purpose k6 replacement: no arbitrary JS scripting language in v1; profiles + optional recorded journeys.
- Not a residential-proxy reseller. Residential/real-device IPs come later through BYOP or community probes.
- Not testing authenticated checkout/payment flows in v1 (GET + safe interactions only; recorded POST journeys later, opt-in).

### Design principles

1. **Honest measurement beats impressive numbers.** Report provenance (regions, IP types, browser counts, cold/warm, throttling) next to every metric. Label single-run numbers as "indicative".
2. **Separate concerns:** performance vs IP identity; browser realism vs HTTP scale; measurement vs diagnosis.
3. **Own infrastructure for load.** Cloud VMs and probes we control; not proxy pools, not GitHub runners, not serverless functions.
4. **Safety by construction.** Verification + caps + abort + SSRF guard are required for any hosted or shared-probe test.
5. **The report is the product.** If the founder cannot understand what to fix in 60 seconds, the test failed.

---

## 2. Definitions: what "40 visitors" means

| Term | Definition |
|---|---|
| **Visitor session** | One isolated browser context (fresh cookies/cache) navigating to the target, dwelling, optionally scrolling/interacting, then closing; or one HTTP VU replaying a recorded visitor session. |
| **Concurrent visitors** | Visitor sessions active at the same moment (the load target). 40 concurrent visitors is the launch-day promise. |
| **Total sessions** | How many visitor sessions ran during the test. Browser VUs loop for the test duration, so 40 concurrent VUs × 2 min ≈ 100–300 sessions. |
| **Unique source IPs** | Distinct egress addresses observed by an IP echo endpoint through the same path the target saw. Reported separately from visitor count. |
| **Real browser visitor** | Playwright Chromium context. Loads HTML, CSS, JS, images, fonts, API calls, runs JS, renders, measures Web Vitals. |
| **Protocol visitor** | HTTP engine session replaying the recorded asset/API graph. Counts requests, bytes, TTFB, status errors; does not render or run Web Vitals. |
| **Crowd run** | Test where each visitor (or a fixed cohort) gets its own IPv4 from an ephemeral VM fleet (or owned IP block). |

**Three product modes:**

| Mode | Composition | Best for | Typical use |
|---|---|---|---|
| **Launch (default)** | 40 real browsers (70% desktop, 30% mobile-emulated) from 2–4 regions; cold + warm cohorts | "Will it survive launch day and feel fast?" | Pre-launch, launch day |
| **Crowd** | 40 real browsers, 40 unique IPv4s (ephemeral VM fleet or owned block) across regions | "40 visitors from 40 IPs" — per-IP limits, geo, app logs, shareable proof | Launch-day hero run, paid add-on |
| **Scale** | 10 real browsers + 100–500 protocol visitors (record/replay); optional 500+ HTTP-only | "Where does it break as traffic grows?" | After launch, paid tier, CI |

All modes can be run **locally/CLI** (no hosted account), **hosted**, or **via GitHub Action** (hosted API only — see §7).

---

## 3. System overview

```mermaid
flowchart TB
  subgraph Client["Clients"]
    WEB["Web app"]
    CLI["CLI (npx crowdload)"]
    GHA["GitHub Action"]
  end

  subgraph CP["Control plane (single VPS or Cloudflare)"]
    API["API: auth, verify, quota, SSRF guard"]
    Q["Job queue + scheduler"]
    DB[("SQLite / D1")]
    REP["Report builder + OG image"]
    R2[("R2/S3 artifacts: JSON, screenshots")]
  end

  subgraph Probes["Probe pool (regional VMs)"]
    PA["Probe agent\nPlaywright + HTTP engine"]
    PB["Probe agent"]
    FLEET["Crowd fleet\n40 ephemeral VMs (1 IPv4 each)"]
  end

  T["Target site (CDN → origin)"]
  E["IP echo endpoint\n(control plane)"]

  WEB --> API
  CLI --> API
  GHA --> API
  API --> DB
  API --> Q
  Q -->|"signed job (JWT)"| PA
  Q --> PB
  Q --> FLEET
  PA -->|"per-visitor egress IP"| T
  PB --> T
  FLEET --> T
  PA --> E
  PB --> E
  FLEET --> E
  PA -->|"progress + artifacts"| API
  PB --> API
  FLEET --> API
  API --> REP --> R2
```

### Run sequence (hosted Launch test)

1. **Submit:** user pastes URL + picks profile. API normalizes URL, runs SSRF/DNS checks, checks quota and domain verification.
2. **Verify:** cached verification is re-checked (DNS TXT / meta / file) immediately before dispatch; mismatches reject the run.
3. **Plan:** scheduler computes visitors per region/probe, IP allocation, cohorts (cold/warm/desktop/mobile), and a synchronized `start_at` time.
4. **Dispatch:** signed, short-lived job tokens go to probes over a persistent WebSocket (or poll). Each job names one target, one profile, egress addresses/CIDR, and hard limits. No arbitrary URLs or headers from probes.
5. **Warm-up/health:** probes confirm memory/CPU headroom, target reachability (one probe request), IPv6 path if requested, and egress IPs. A failed health check aborts cleanly before load starts.
6. **Run:** probes start at `start_at`, ramp visitors; stream per-second aggregates (active visitors, RPS, p50/p95 TTFB, error counts) to the API. Auto-abort rules run on both probe and control plane.
7. **Collect:** each session emits a compact JSON record (timings, vitals, errors, resource/third-party summary, cache headers, egress IP). Aggregate raw results upload to R2 via presigned URL; no response bodies stored.
8. **Report:** control plane merges across probes, computes percentiles/verdict/diagnostics, renders report + OG image; shareable link; CLI/Action exits with budget status.
9. **Cleanup:** ephemeral fleet VMs destroyed; probe returns to pool after cooldown; artifacts retained per plan (default 30 days for free, 1 year paid).

---

## 4. Probe agent & engines

### 4.1 Probe packaging

- **Docker image** (`crowdload/probe`) based on Node 22/24 + Playwright Chromium + small local proxy + HTTP engine; pre-baked; run via systemd/docker on VMs. ~1–1.5 GB.
- **Requirements:** 1 public IPv4, routed IPv6 `/64` where available, outbound 443 only; no inbound ports needed (agent dials out via WebSocket). Cgroup memory/CPU limits; `--disable-dev-shm-usage --disable-gpu`.
- **Registration:** one-time join token → probe ID + mTLS or bearer secret; heartbeat with version, region, ASN, IPv4, IPv6 prefix, capacity, current job.
- **One test at a time per probe** (perf isolation). Scheduler reserves slots and never oversubscribes.
- **Capacity model:** reserve `max_browser_contexts` per probe. Conservative starting points (validate in spike):
  - 4 GB / 2 vCPU: ~6–10 light contexts (or HTTP-only). **Not** for 40 browsers.
  - 8 GB / 4 vCPU: ~15–20 contexts (tight for heavy pages).
  - 16 GB / 8 vCPU: ~30–40 contexts (safe default for 40-all-browser).
  - 32 GB / 16 vCPU: 60–80+ or hybrid scale.
  - Assumptions: medium page ~2–3 MB, 120–250 MB RAM/context, CPU under 80%. Validate against real targets; heavy SPAs use more.
- **Crowd fleet:** pre-baked snapshot; 1 visitor per VM (1 IPv4 each). 2 GB/1 vCPU is the safe minimum for one full Chromium page; 1 GB only for very light pages and should be validated. Boot 30–90 s; fleet ready barrier before `start_at`.

### 4.2 Browser visitor lifecycle

1. **Allocate egress:** `auto` picks IPv6 address from probe `/64` (if target has AAAA and IPv6 egress verified), else probe IPv4; `crowd` uses the VM's IPv4; `byop` assigns the user's sticky proxy. Bind via local egress proxy (§4.4).
2. **Create context:** fresh browser context per session (no cookies/cache/storage), viewport 1366×768 desktop or Pixel-ish mobile; timezone/locale matching region; realistic Chrome UA (not "HeadlessChrome" for performance tests; we do not attempt WAF evasion). Set `acceptDownloads: false`, block/limit oversized downloads, per-session byte cap (e.g., 25 MB).
3. **Instrument before navigation:** inject `PerformanceObserver` via `addInitScript` for paint, LCP, layout-shift, longtask, event timing; collect `PerformanceResourceTiming`; attach `pageerror`, console, `requestfailed`, response listeners; CDP for CPU/network throttle (mobile) and metrics.
4. **Warm/cold cohort:** cold cohort = first 3–5 sessions with fresh context and no prior page hits (still subject to CDN/WAF cache state; report cache headers); warm cohort = subsequent sessions. Optionally run a separate "cold cache" pass after idle. We never claim true cold CDN state if we cannot purge it; we report `x-vercel-cache`/`cf-cache-status`/`age` so readers can see.
5. **Navigate:** `page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30s })`; measure navigation timing; wait for LCP + network quiet or max 15 s; collect LCP element info. Do not wait forever on analytics beacons; define "settled" as load event + 2 s quiet or 15 s cap.
6. **Interaction (safe):** scroll to bottom in 2–3 steps (lazy images/content, CLS); optionally click a user-provided selector (journey) or a benign in-page anchor. No forms, no POSTs, no logout/delete/payment actions by default. For journeys, interactions are explicit and listed in config.
7. **Dwell:** hold the page open 3–10 s (configurable; default ~8 s) to simulate a visitor reading; collect late errors, CLS, long tasks; capture viewport screenshot (WebP) + optional LCP element bounding box.
8. **Collect/finalize:** evaluate metrics; close page/context. If `waitUntil`/timeouts fail, record timeout/error and continue. Every session record includes run ID, visitor ID, region, egress IP, device class, cohort, timing breakdown, vitals, errors, resource summary, third-party summary, cache headers, server-timing, bytes, protocol, redirect count.

**Metrics definitions**

| Metric | Definition / source | Notes |
|---|---|---|
| TTFB | `responseStart - requestStart` from Navigation Timing | Report p50/p95/p99; also include request/response bytes |
| FCP | First Contentful Paint | PerformanceObserver `paint` |
| LCP | Largest Contentful Paint + element selector/URL/size | Finalize on hide/first input; report at session end |
| CLS | Cumulative Layout Shift, session-window scoring | Exclude shifts within 500 ms of input |
| INP (lab) | Event Timing entries for scripted interactions; fallback TBT/long tasks | **Field metric**; label "lab responsiveness", not field INP. Without interactions, report TBT/long tasks only. |
| TBT / long tasks | Sum of long-task blocking time | Main-thread proxy |
| JS errors | `pageerror` + unhandled rejections | Deduplicate by message; group by origin |
| Failed requests | HTTP ≥ 400, `requestfailed`, timeouts | Separate 429, 403, 5xx, network |
| Bytes & requests | `PerformanceResourceTiming.transferSize`/`encodedBodySize` | Group by type and third-party domain |
| Cache/CDN | `cf-cache-status`, `x-vercel-cache`, `age`, `x-cache`, `server-timing` | Report HIT/MISS/UNKNOWN |
| Protocol | HTTP/2 vs HTTP/3, TLS time, redirect count, DNS time | From resource timing / CDP |
| Availability | Session success = initial HTML < 400 and no fatal error | Don't hide partial failures |

**Mobile emulation:** 30% of browser visitors by default (configurable). Use mobile viewport (e.g., 390×844, DPR 3, touch, mobile UA), CDP `Emulation.setCPUThrottlingRate` 4×, and Lighthouse's Slow 4G profile (150 ms RTT, 1.6 Mbps down, 750 kbps up) applied before navigation. Datacenter RTT is additive; this is conservative. Report desktop and mobile separately; never blend LCP across them without labeling.

**Screenshots:** one viewport screenshot per cohort per region (not every session) to keep artifacts small; optional full-page on one session. Private by default; opt-in public sharing.

### 4.3 HTTP engine & record/replay (scale mode)

**Record (once per target/profile):** a single real browser visit captures the request graph:
- URL, method (GET by default; POST/PUT only if `allow_mutations: true`), resource type, start offset, headers subset (no Authorization/Cookie stored), request body for safe JSON API calls (redacted), response status/size, redirects, and cookies *within* the session (never exported).
- Store as a compact `scenario.json` (not a raw HAR by default; HAR export optional for self-host debugging). Cap ~300 requests / ~20 MB per session; flag outliers.

**Replay:** for each protocol visitor:
- Fetch initial HTML (and redirects) with realistic browser headers; fetch static assets and recorded GET/XHR requests with per-host concurrency caps (6 per origin, browser-like), order/dependency approximating the recorded timeline; think time drawn from 3–8 s; optional repeated session; fresh cookie jar; cache behavior configurable (cold for all, or warm after first iteration).
- Report TTFB, request status/errors, bytes, per-resource timings, redirect chains. Do not compute LCP/CLS from replay.
- **Fidelity check:** compare replayed request count/bytes and HTML TTFB against the recording; if >20% divergence, mark replay as "approximate". SPAs with dynamic data/tokens may need a custom journey or browser-only mode; be honest in the report.

**Hybrid mode:** default for scale tiers: `browser_vus` (e.g., 10) + `protocol_vus` (e.g., 90–490). Browser VUs supply Web Vitals and JS errors; protocol VUs supply concurrency and error/latency distribution. Report wording: "10 real-browser visitors + 90 protocol visitors." A 40-visitor Launch test uses 40 real browsers; a 40-visitor "Lite" tier may use 10 browsers + 30 protocol visitors (clearly labeled).

**Engine choice:** implement HTTP engine in Go (single binary) or Node/undici; start with Go for reliable source binding (`net.Dialer.LocalAddr`), low memory, high VUs. Do not make k6 a dependency: k6 is AGPL-3.0 and would complicate a hosted product. An optional `--engine k6` adapter (unmodified CLI, user-invoked) can be added later for power users. `--local-ips` in k6 is the reference for protocol-level IP binding.

### 4.4 Source-IP binding: the key technical trick

Chromium/Playwright has **no** source-IP flag. Playwright does support a **proxy per browser context** ([docs](https://playwright.dev/docs/network#http-proxy)). So each probe runs a tiny local forward proxy:

```
visitor #k
  → Playwright context (proxy: http://127.0.0.1:<port_k>)
  → local egress proxy #k
  → outbound socket bind(localAddress = allocated IPv6 or IPv4)
  → target
```

Implementation notes:
- One local CONNECT/HTTP proxy listener per source address (or one multi-tenant proxy keyed by port/username); use Node `net.connect({ localAddress })` or Go `net.Dialer{LocalAddr: ...}`. Support HTTP CONNECT (HTTPS) and absolute-form HTTP; WebSockets tunnel through CONNECT.
- **IPv6 `/64` allocation:** Hetzner, Vultr, Oracle, Scaleway route a `/64` to the instance. Enable binding with `net.ipv6.ip_nonlocal_bind=1` and either `ip -6 route add local <prefix>/64 dev lo` ("AnyIP") or add individual addresses. Test each address with an IP echo endpoint before the run. Avoid DigitalOcean for this (its `/124` = 16 addresses; insufficient for 40).
- **Target must have AAAA:** detect via DNS. If no AAAA, IPv6 mode cannot work; fall back to probe IPv4 (multi-region), Crowd IPv4, or BYOP. **Vercel custom domains are IPv4-only** ([Vercel docs, Dec 2026](https://vercel.com/docs/domains/troubleshooting#ipv6-support)) — this is a common target, so plan for IPv4.
- **IPv4 crowd:** ephemeral VMs, one visitor per VM; no binder needed for source IP (the VM's IPv4 is the egress IP). If an owned `/28` or `/27` is routed to one probe later, reuse the same local proxy binder with IPv4 `localAddress`.
- **BYOP:** user supplies N sticky proxy URLs or a template (e.g., `http://user-session-{id}:pass@host:port`). Assign one per visitor; test each through the actual proxy with the IP echo endpoint; never log credentials; warn that provider AUP must permit the use.
- **Verification & provenance:** each unique egress IP is checked once through the same proxy path against our own `ip` endpoint; we record IP, family, ASN/org (local GeoLite/ipinfo DB), region label, and whether it matched the allocation. Report: `40 unique IPs: 40 IPv6, 1 ASN (Hetzner), 3 regions` or `40 IPv4, 5 ASNs, 3 regions`. If echo fails, mark the session's IP as unverified rather than guessing.
- **Batch verification:** 40 requests to the echo endpoint is negligible; do it before `start_at` in parallel, through the exact same per-visitor proxy.

**Auto strategy selection**
1. If `ip_mode = crowd` and fleet available → IPv4 fleet (one visitor per VM).
2. Else if BYOP specified → proxies.
3. Else if `ip_mode = ipv6` (default "auto") and target has AAAA and probe IPv6 verified → allocate IPv6 from each probe's `/64` (up to 40).
4. Else → probe IPv4s (2–4 distinct IPs). Report clearly: "40 visitors from 3 IPv4s; target is IPv4-only."

### 4.5 Scheduling, ramp, abort, capacity

- **Scheduler:** selects probes by requested regions and available browser slots; reserves capacity; chooses cohorts; computes `start_at = now + 10s` so all probes start together (NTP-synced; acceptable skew <100 ms; record skew).
- **Load profile (Launch default):** 0→40 over 30 s, hold 120 s, ramp-down 15 s. Cold cohort = first 5 sessions; desktop/mobile split 70/30; each browser VU runs back-to-back sessions with 3–8 s think time. Total ~2.5–3 min.
- **Crowd profile:** 40 VMs, 1 visitor each; 0→40 over 30 s (or all at once for a launch-day spike variant); each session navigates + scrolls + dwells 20–45 s; run ends when all complete or at 2 min. Variant `spike` starts all 40 within 2 s to simulate a viral post; default ramp is gentler.
- **Scale profile:** 10 browser VUs + 100–500 protocol VUs; ramp 60 s, hold 3–5 min, ramp-down 30 s; step mode (25→50→100→250) to find the knee.
- **Capacity check:** before dispatch, probe reports free memory/CPU and rejects if under headroom; scheduler can split visitors across probes. If total capacity < requested, queue or suggest fewer visitors (never silently drop sessions; report actual).
- **Auto-abort:** per probe and control plane: abort if 10 s-window error rate > 15% (with ≥20 requests), or p95 TTFB > 10 s over 15 s, or target returns challenge/403/429 for >30% of sessions, or probe CPU/memory critical. On abort: stop new sessions, close pages, mark run `aborted`, preserve partial results + reason. User can configure thresholds; hard ceiling always applies.
- **Global caps (hosted):** max 40 visitors free; max 500 scale; max 2–3 concurrent tests per region; per-domain 1 active test; per-account daily quotas; global kill switch. RPS ceiling configurable (~300 RPS free) enforced at probe.

---

## 5. Control plane

### 5.1 Stack and hosting

- **MVP:** TypeScript; Hono or Fastify; SQLite (Drizzle) on a small VPS; static web app (React + Vite) served from the same app or Cloudflare Pages; artifacts in Cloudflare R2 (free egress); Cloudflare proxy in front. One Docker Compose for self-host.
- **Why not CF Workers first:** self-host parity and simpler long-lived job/SSE handling; a VPS is €5–7/mo. CF Workers + D1 + R2 + Queues is a great $0–5/mo later optimization, but D1/Durable Objects/Queues add coupling and local-dev complexity. Keep storage/artifacts on R2 either way.
- **Local CLI mode:** `crowdload test` can run an embedded probe locally with no control plane; writes JSON + static HTML report. Same engine/report packages as hosted. Local mode still requires explicit ownership confirmation and default caps.
- **Live updates:** SSE (or WebSocket) from API to browser; probes stream 1 Hz aggregates over WebSocket to API. If WebSocket is blocked, fall back to 5 s polling.

### 5.2 Data model (initial)

| Table | Key fields |
|---|---|
| `users` | id, github_id, email, plan, created_at, flags |
| `api_tokens` | id, user_id, hashed_token, scopes, last_used_at, expires_at |
| `domains` | id, user_id, hostname, verification_method, token, verified_at, last_checked_at, status |
| `tests` | id, user_id, url, profile_json, status, share_slug, visibility, created_at |
| `test_runs` | id, test_id, status, plan_json, started_at, ended_at, abort_reason, summary_json, report_key |
| `test_jobs` | id, run_id, probe_id, kind, config_json, lease_expires_at, status |
| `probes` | id, region, hostname, ipv4, ipv6_prefix, max_browsers, version, last_seen_at, status, labels |
| `artifacts` | id, run_id, key, type, bytes, expires_at |
| `events` | id, run_id, ts, type, payload_json (progress/abort/error) |
| `usage_ledger` | id, user_id, run_id, kind, quantity, cost_cents, created_at |
| `abuse_flags` | id, user_id, domain, reason, evidence_json, resolved_at |

### 5.3 API sketch

```
POST   /v1/tests                 create test (url, profile, regions, ip_mode, visitors, callback)
GET    /v1/tests/:id             status, progress, summary
GET    /v1/tests/:id/events      SSE live progress
GET    /v1/tests/:id/report      JSON report (or redirect to share URL)
POST   /v1/tests/:id/abort       user abort
POST   /v1/domains               add domain → verification instructions
POST   /v1/domains/:id/verify    trigger verification
GET    /v1/domains               list
POST   /v1/tokens                create API token (GitHub session required)
POST   /v1/probes/register       one-time join token → probe credentials
GET    /v1/probes/heartbeat      (WS preferred)
POST   /v1/probes/jobs/:id/...   claim/lease, progress, complete, upload URL
```

**Job token:** signed JWT containing run ID, target URL, profile, allowed egress IPs, start_at, hard caps, expiry ≤15 min, artifact upload URL. Probe validates signature + expiry + target allowlist. No user-supplied headers/cookies in hosted v1 (except an explicit `verification_header` for WAF allowlisting); BYOP/auth journeys later.

### 5.4 Domain verification & preview-URL sandbox

Hosted tests require **proof of control**, re-checked immediately before each run (Loader.io pattern):

1. **DNS TXT** `_crowdload.<hostname>` = `v=1; token=<token>` (preferred; works for apex/subdomain).
2. **HTML meta tag** `<meta name="crowdload-site-verification" content="<token>">` on the target page (fetch and parse; easy for AI builders).
3. **Well-known file** `https://<host>/.well-known/crowdload.txt` containing the token.
4. **Preview-host sandbox:** for `*.vercel.app`, `*.netlify.app`, `*.lovable.app`, `*.bolt.host`, etc., users often cannot add DNS/meta. Offer a **tiny unverified sandbox**: 5–10 visitors, 1 region, 30–60 s, no public sharing, GitHub account required, tight per-user quota. Full 40-visitor tests require verification. This keeps onboarding smooth without opening an abuse hole.
5. **OAuth integrations (later):** Vercel/Netlify/GitHub deployment verification to unlock full tests on preview URLs.

Tokens are per-user/per-domain, single-purpose, revocable; verification is cached (e.g., 24 h) but re-checked at dispatch. Public share pages never expose tokens.

### 5.5 CLI and GitHub Action

```
# Local, own machine/probes
npx crowdload test https://mysite.com --visitors 40 --profile launch --i-own-this-site

# Self-hosted probes
crowdload probe run --join-token ...        # on a VM
crowdload test https://mysite.com --probes eu,us --visitors 40

# Hosted / CI
crowdload login
crowdload test https://preview.example.com --visitors 40 --budget-p95 1200 --budget-lcp 2500 --wait
crowdload report <run-id> --json > report.json
```

- **GitHub Action:** triggers a **hosted** test (or a self-hosted probe endpoint); never generates load from GitHub-hosted runners, which violates GitHub's [Actions terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features) (no burden unrelated to building/testing the project; no disrupting services). The Action posts a PR comment/check with budget pass/fail and a report link; artifacts are JSON + summary. Self-hosted runners could run probes only if the user owns them and the target; still, prefer hosted API.
- **Exit codes:** 0 pass; 1 budget fail; 2 test/target error; 3 config/verification error. Budgets configurable in `crowdload.config.ts`/action inputs.
- **Config file:** `crowdload.config.ts` with profiles, budgets, regions, proxy config (CLI only), and journeys. Example in §9.

---

## 6. Report & diagnostics

Target: a founder understands the verdict in **10 seconds**, the cause in **60 seconds**, and the first fix in **2 minutes**. Sample UI: [sample-report.html](../sample-report.html).

### 6.1 Structure

1. **Verdict banner:** `PASS / PASS WITH CAVEATS / FAIL` + plain-language reason + confidence label (`Indicative — 1 run, 40 sessions` vs `Repeatable — 3 runs`).
2. **Scorecard:** visitors/sessions, unique IPs + provenance, success rate, p50/p95/p99 TTFB, LCP p75 (desktop/mobile), CLS, lab INP/TBT, total bytes, requests, errors.
3. **Concurrency curve:** active visitors vs time with p50/p95 TTFB and error rate; mark knee (e.g., "TTFB triples after 18 concurrent visitors") and abort point.
4. **Region & device split:** per-region TTFB/LCP/errors; desktop vs mobile; cold vs warm cohort.
5. **What failed:** grouped errors (status, JS exception, network) with affected requests; screenshots.
6. **Where time went:** waterfall summary (DNS/TLS/TTFB/download for HTML), top resources/third parties by bytes/time, cache status, LCP element, render-blocking assets.
7. **What to fix first:** 3–5 prioritized findings, each with evidence, impact, effort, a concrete guide link, and a copy-paste prompt for Cursor/Claude Code. Deterministic first; optional AI "explain like a founder" summary that only rephrases measured facts.
8. **Provenance & method:** regions, IP types/ASNs, browser vs protocol counts, throttling, cache state, run window, agent version, test profile. "What this tested / didn't test."
9. **Share/export:** signed public URL (opt-in), OG image with headline metric, JSON/CSV, Markdown summary, compare with previous run.

### 6.2 Verdict rules (defaults; configurable)

| Verdict | Criteria |
|---|---|
| **FAIL** | Error rate > 2% or any 5xx/timeout cluster; or p95 TTFB > 2.5 s; or mobile LCP p75 > 4.0 s; or sessions failing to load > 1% |
| **PASS WITH CAVEATS** | Error rate 1–2%; p95 TTFB 1.2–2.5 s; mobile LCP p75 2.5–4.0 s; CLS > 0.1; or one region/device failing while others pass; or blocked/challenged sessions |
| **PASS** | Error rate < 1%; p95 TTFB < 1.2 s; mobile LCP p75 < 2.5 s; desktop LCP p75 < 2.0 s; CLS < 0.1; no systemic region gaps |
| **INCONCLUSIVE** | Target blocked the test (403/challenge), verification failed, or >20% of sessions couldn't be attributed |

Always show raw numbers + thresholds; never rely on a single composite score alone. CWV thresholds follow Google's good/needs-improvement/poor boundaries (LCP 2.5/4.0 s, CLS 0.1/0.25, INP 200/500 ms; lab INP labeled as proxy).

### 6.3 Diagnostic heuristics (deterministic, evidence-backed)

| Signal | Likely cause | Suggested action |
|---|---|---|
| TTFB rises with active visitors; HTML slow, static assets still fast | Origin/DB/serverless concurrency; cold starts; connection pool exhaustion | Check DB pooler/connection limits, serverless concurrency, caching HTML; inspect `server-timing` |
| First 5 sessions slow, later fast | Cold starts / CDN cache miss | Warm-up, keep-warm, cache HTML, check `cf-cache-status`/`x-vercel-cache` MISS |
| TTFB flat but LCP slow; LCP element is a large `<img>`/background | Hero asset not optimized/preloaded | Responsive AVIF/WebP, preload, dimensions, CDN |
| HTML small, JS huge; high TBT/long tasks | Client-rendered JS; hydration; third-party scripts | Code-split, defer, remove/lazy-load tags, stream SSR |
| 429s at a concurrency threshold | Rate limit/quotas (Vercel, Supabase, API) | Raise limit or backoff/queue; distinguish per-IP vs global |
| 403/challenge pages | WAF/bot protection blocking datacenter/headless traffic | Allowlist test UA/header or test from allowed networks; this may be a false positive, not an app bug |
| 5xx only in one region | Regional origin/CDN issue | Check edge logs, DB region, provider status |
| CLS high | Images/ads/fonts without reserved space | Set width/height/aspect-ratio, `font-display`, reserve ad slots |
| Third-party domain dominates bytes/time | Analytics/chat/font/widget | Defer, lazy-load on interaction, self-host fonts |
| Error rate climbs after N minutes | Memory leak, connection leak, quota exhaustion | Check logs/heap; longer soak test |
| Replay mismatch vs browser recording | SPA/dynamic API; scenario stale | Use browser-only or recorded journey; refresh scenario |

AI layer (optional, Phase 2): pass structured report JSON to an LLM with strict instructions to only cite measured facts, output 3 fixes + founder-friendly explanation; label "AI summary". Never let it invent numbers; keep deterministic findings as source of truth.

### 6.4 Statistical honesty

- Report **p50/p95/p99** with sample counts; p95 needs ~1,000 samples for tight confidence, so a 40-session run is conversational, not precise. Prefer histograms/sparklines over false precision; label p99 as unstable when n < 300.
- **Cold vs warm**, **desktop vs mobile**, **regions** are separate cohorts; do not pool without showing groups.
- **Repeat runs:** default CI/scheduled mode runs 2–3 passes and reports median; launch test 1 run is "indicative"; paid "verified" mode can do 3.
- **Noise controls:** one test per probe; probe health check; baseline RTT via echo endpoint; record agent version; warn if probe CPU > 80% or memory > 85%; ignore/discount first 5 s of ramp where appropriate.
- **Limitations to state:** lab mobile throttling is simulated; datacenter network differs from home/mobile; cache state may be pre-warmed; shared CDN edge caching; headless rendering can differ from a real phone; analytics may filter the traffic.

---

## 7. Safety, legal, privacy, abuse prevention

### 7.1 Guardrails (hosted + shared probes)

| Control | Implementation |
|---|---|
| Authorization | DNS TXT / meta tag / `.well-known` per domain, re-checked at dispatch; preview-URL sandbox limited to 5–10 visitors, 1 region, 60 s, no share; GitHub auth; quotas |
| Target restrictions | Public HTTP(S) only; ports 80/443; reject private/loopback/link-local/ULA/metadata IPs, IP literals, credentials in URL; re-resolve and re-check on redirects; deny-list sensitive sectors (government, finance, healthcare, critical infra) and reported abuse targets |
| Load limits | Default 40 visitors; hard caps by plan; max RPS; ramp by default; one active test per domain; global concurrency cap |
| Auto-abort | Error rate > 15% / p95 > 10 s / challenge pages; probe resource limits; manual kill switch; admin global stop |
| Identity | Honest UA `CrowdloadBot/<version> (+https://…/bot)` + `X-Crowdload-Run` header for allowlisting; robots.txt checked and surfaced; no evasion/stealth features |
| Content | GET + safe interactions only; no form submissions, logins, or destructive endpoints by default; byte cap per session; downloads blocked |
| Audit & response | Log target, user, run ID, volumes, egress IPs, verification proof; abuse inbox; suspend accounts; preserve evidence; publish abuse policy |
| Legal | ToS + attestation; disclaimers referencing CFAA (US), Computer Misuse Act (UK), and local law; "own or authorized targets only"; no DDoS-as-a-service; not for stress-testing third parties |

### 7.2 Community probes (Phase 3; design now, ship later)

Only if real residential/device diversity becomes a priority:
- Opt-in probe operator installs Docker agent; sees job target before accepting or uses an allowlist; can veto.
- Jobs only from control plane, only for verified targets, low concurrency (e.g., 1–2 sessions per probe), signed + expiring; no arbitrary URLs/headers; container sandbox; open-source agent; operator credited.
- No "open relay" API; no anonymous use; no residential proxy resale.
- Operator AUP/ISP ToS warning; abuse = revoke probe + account; full audit logs.
- Alternative for real-user realism: a RUM snippet or "friends launch test" (participants open the site themselves) — separate features; do not conflate with synthetic crowd.

### 7.3 Privacy & data

- Do not store response bodies, form contents, or auth cookies. Store metrics, request metadata, cache headers, screenshots (private default), and run config.
- Redact Authorization/Cookie headers in recorded scenarios; never store user site credentials in plaintext; if auth journeys are added, encrypt at rest and use short-lived sessions.
- Retention: free 30 days; paid 1 year; user can delete a run; public share opt-in with revocable slug; screenshots may contain content → private by default.
- Egress IP list is visible in the report (that's the point); probe hostnames/IPs can be shared with users for allowlisting (publish CIDR/UA guide).
- Self-host sends nothing to Crowdload servers.

### 7.4 Legal notes (not legal advice)

- Unauthorized load testing can violate computer-misuse and fraud statutes and provider AUPs; ownership verification + caps + consent are the core defenses.
- Cloud providers: load testing your own/authorized target is generally fine; third-party targets are not. Hetzner's fair-use terms prohibit peak loads affecting other customers; AWS/GCP have stress-test policies. Ephemeral fleet must respect provider limits and notifications if applicable.
- Proxy providers: most AUPs (including Webshare) prohibit stress/load testing without written consent; do not bundle such proxies without written approval. BYOP shifts responsibility to the user with explicit warnings.
- GitHub Actions: do not generate load from hosted runners; use the Action only to trigger hosted/self-hosted probes.
- k6: AGPL-3.0; don't embed in a hosted core; optional user-invoked adapter only.

---

## 8. Open-source repository & self-hosting

### 8.1 Repo layout

```
crowdload/
  apps/
    web/              # React + Vite: marketing, dashboard, report, auth
    api/              # Hono/Fastify: REST, SSE, queue, verification, billing hooks
    docs/             # Astro/Starlight docs site (or /docs markdown)
  packages/
    core/             # zod schemas, profiles, budgets, verdict + diagnostics, types
    engine-browser/   # Playwright visitor runner, vitals instrumentation, egress proxy
    engine-http/      # Go binary: record/replay / load engine (built in CI)
    agent/            # probe daemon: register, claim, run, stream, upload
    mcp/              # stretch: MCP server so Cursor/Claude Code can run tests + read reports
    report/           # report JSON builder, HTML renderer, OG image, Markdown export
    ui/               # shared React components + charts
  action/             # GitHub Action (calls hosted API; posts comment/check)
  infra/
    docker/           # Dockerfile.probe, Dockerfile.app, compose.yml
    terraform/        # optional probe + crowd fleet modules (Hetzner/Vultr)
    systemd/          # probe service
  examples/           # sample configs, journeys, action workflows
  spikes/             # validation harnesses (not shipped)
  .github/            # CI, release, issue templates, security policy
```

### 8.2 Licensing & releases

- **License:** Apache-2.0 recommended (patent grant, enterprise-friendly, still permissive); MIT is a fine simpler alternative. No AGPL in core. Third-party: Playwright Apache-2.0, React MIT, Hono MIT, Go engine BSD/MIT, Tailwind MIT. k6 optional only. Publish the open-core boundary: OSS = CLI, probe, engines, report, Action, self-host; hosted = managed probe/Crowd fleet, verification/abuse, scheduling/history/alerts, teams/billing.
- **Releases:** semver; signed Docker images (`ghcr.io/crowdload/probe`, `crowdload/app`); GitHub Releases with changelog; `npx crowdload` published under `@crowdload/cli` (or `crowdload`); self-host compose pinned by tag.
- **CI:** lint/types/unit; integration test against a **local fixture site** (never third-party); build Docker images; smoke-test 10 browser contexts on a runner? Note: running a small load test against your own fixture in CI is legitimate; do not use Actions runners as hosted load generators. Release workflow signs images and publishes npm.
- **Contributing:** `good first issue` set (report heuristics, docs, provider modules, fixtures); local fixture app for development; architecture decision records (ADRs) for license, IP modes, storage; code of conduct; security policy (report vulnerabilities privately); transparent roadmap in Discussions.
- **Self-host:** `docker compose up` with app + SQLite volume + optional local probe; `.env.example`; Cloudflare/R2 optional; docs for adding a remote probe with a join token; no telemetry by default.

### 8.3 GitHub Action (hosted trigger)

```yaml
- uses: crowdload/action@v1
  with:
    url: ${{ steps.deploy.outputs.url }}
    visitors: 40
    profile: launch
    api-key: ${{ secrets.CROWDLOAD_API_KEY }}
    budget-p95-ttfb: 1200
    budget-lcp-mobile: 2500
```

Posts a check + PR comment (`Launch test: PASS WITH CAVEATS — p95 TTFB 1.28s, mobile LCP 4.1s; report link`) and fails if budgets are missed. Self-hosted action supports `endpoint:` pointing at the user's API. The Action never runs load itself from GitHub-hosted runners.

### 8.4 Sample config

```ts
// crowdload.config.ts
export default {
  profiles: {
    launch: {
      visitors: 40,
      mode: 'browser',            // 'browser' | 'hybrid' | 'scale' | 'crowd'
      regions: { eu: 20, us: 20 },// add apac: 10 as available
      rampSeconds: 30,
      holdSeconds: 120,
      desktopShare: 0.7,
      coldCohort: 5,
      ipMode: 'auto',             // 'auto' | 'probe' | 'ipv6' | 'crowd' | 'byop'
      dwellSeconds: 8,
    },
    scale: {
      visitors: 200,
      mode: 'hybrid',
      browserVus: 12,
      protocolVus: 188,
      regions: { eu: 100, us: 100 },
      rampSeconds: 60,
      holdSeconds: 240,
    },
  },
  budgets: { errorRate: 0.02, p95TtfbMs: 1200, lcpMobileMs: 2500, cls: 0.1 },
  journeys: [{ name: 'pricing', steps: [{ goto: '/pricing' }, { scroll: true }, { click: 'a[href="/signup"]' }] }],
  guards: { confirmOwnership: true, maxResponseMb: 25 },
};
```

---

## 9. Quality bar, validation, and known risks

### 9.1 Must-validate spikes (before/while building)

| # | Spike | Pass criteria | Fallback if fail |
|---|---|---|---|
| 1 | **IPv6 `/64` egress** on a Hetzner/Vultr/Oracle VM: bind 40 addresses, hit echo endpoint | 40/40 distinct IPs; target IPv6 reachable; no per-IP firewall issue | Use Crowd IPv4 fleet for unique IPs; keep IPv6 as bonus |
| 2 | **Per-context egress proxy + Playwright**: 40 contexts with distinct source IPs against local/fixture IPv6 target | All 40 requests show expected source IP; no TLS/WS failures; stable | One browser per netns/container; or one VM per IP |
| 3 | **Browser density**: 40 contexts on 8 GB vs 16 GB Linux VM; 10 contexts on 4 GB; measure RSS/CPU/latency | 40 on 16 GB stable (<80% mem/CPU); 20 on 8 GB stable; no OOM/timeouts | Split across 2–4 probes; lower browser count/hybrid |
| 4 | **IPv4 crowd fleet**: launch 40 VMs from snapshot, run 1 visitor each, destroy | Ready in <2 min; 40/40 unique IPv4s; cost measured; no orphan VMs | Owned `/27` block or fewer IPs + honest label |
| 5 | **Replay fidelity**: compare 1 browser recording vs 10 protocol replays on Next.js/Vite fixtures | Request count/bytes within ±20%; TTFB trend consistent | Browser-only for ≤40; journey scripts for SPAs |
| 6 | **Target matrix**: Vercel, Netlify, Cloudflare Pages, Lovable/Bolt demo, VPS | IPv6/auto fallback behaves; no false "app bug" on WAF blocks | Report WAF block as separate verdict; verification guidance |
| 7 | **Cost & quota checks**: Hetzner/Vultr account limits, snapshot boot, snapshot price, Oracle free capacity | Cost per run within model; quota request path clear | Multi-provider fleet; buy owned IP block |

A preliminary local Playwright harness (10/20 contexts) is in [`spikes/browser-memory.mjs`](../spikes/browser-memory.mjs); **memory numbers must come from Linux VMs** (macOS sandbox blocked process RSS measurement). [`spikes/egress-proxy-demo.mjs`](../spikes/egress-proxy-demo.mjs) locally **validates the per-context egress-proxy mechanism**: two contexts, two proxies, two distinct source addresses observed by the target (`::ffff:127.0.0.1` and `::1`). The cloud `/64` 40-address test remains the key spike.

### 9.2 Risks & mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Vercel/Netlify IPv4-only → IPv6 rotation doesn't give 40 unique IPs | High (product promise) | Crowd IPv4 fleet for hero runs; auto-detect AAAA; honest labels; never claim 40 unique IPv4s when only 3 |
| CDN/WAF blocks datacenter/headless traffic → false failures | High | Separate "blocked" verdict; allowlist UA/header; document; test with user-owned allowlist; don't build evasion |
| Browser memory/CPU overrun → unreliable timing or OOM | High | 16 GB for 40; capacity reservation; health checks; hybrid mode; split across probes; abort |
| Hetzner stock/price volatility; provider quotas | Medium | Provider-agnostic agent; Vultr/Oracle fallback; pre-baked snapshots; request quotas early |
| Proxy ToS / abuse complaints | High (legal) | No bundled proxy pools; BYOP with warnings; own VMs; verification + caps; abuse process |
| IPv6 `/64` seen as one client by rate limiters | Medium | Document; Crowd IPv4 mode; test both; report mechanism |
| Replay drift on SPAs | Medium | Fidelity check; browser-only default ≤40; journeys; label approximate |
| Solo-founder scope creep | High | MVP cut list; 2-week ship; launch before community probes/scheduling/AI |
| Cloud costs creep (idle VMs) | Medium | Hourly billing, on-demand APAC/crowd, kill idle ephemeral VMs, budget alerts; cap free tier |
| Open-source clones / hosted competition | Medium | Brand, hosted convenience, community, integrations; permissive license grows adoption |

---

## 10. Decisions for the founder

| Decision | Recommendation | Why |
|---|---|---|
| Name | `Crowdload` (or shortlist in [LAUNCH-PLAYBOOK](LAUNCH-PLAYBOOK.md)) | Descriptive, npm-free, easy to say |
| License | Apache-2.0 (MIT acceptable) | Patent grant + enterprise-friendly + still permissive; hosted fleet/UX is the moat |
| Control plane | One small VPS + SQLite + R2 (MVP); CF Workers later | Self-host parity, speed; $5–7/mo |
| Default mode | Launch = 40 real browsers; Scale = hybrid; Crowd = paid/BYO | Keeps the hook honest and the infra cheap |
| Free tier | 3 runs/month, 40 visitors, 2 regions, 2–3 min, private/opt-in share, queue | Enough to try and share; bounded cost; HN-friendly no-signup first run |
| Pricing | Launch Pack $9–19 one-time (40-IPv4 Crowd run or 100–200 visitors); Founder $19–29/mo (scheduled/history/alerts); free OSS/self-host | Cover ~$0.60–$1.20 crowd cost + infra + margin; impulse-priced vs loader.io $99.95/mo |
| Community probes | Phase 3, after traction | Real residential IPs without proxy ToS risk; high trust burden |
