# Load-Testing Engines & Measurement Methodology — Research

**Prepared:** 2026-12-18 · **Scope:** open-source engines + methodology for a browser-based load-testing tool aimed at vibe-coders/founders. Target: 30–40 concurrent *real* browser visitors, extendable to 100–500 HTTP VUs, with Core Web Vitals, multi-region/IP egress, and a friendly shareable report.

> **Fact vs estimate convention:** every claim is tagged **[FACT]** (cited to a primary/secondary source) or **[EST]** (our engineering estimate, reasoning given). Sources and access dates are listed in §9.

---

## 1. Executive summary

- The **only two viable open-source "real browser under load" engines** in 2026 are **Grafana k6's browser module** (AGPL-3.0) and **Artillery + Playwright** (MPL-2.0). Both drive real Chromium; both are intentionally aimed at *small* browser-VU counts because headless Chromium is memory/CPU-hungry.
- **Playwright (Apache-2.0)** is the highest-leverage raw building block: it gives per-context proxies (the mechanism for per-visitor source IPs), CDP access to navigation timing + `Performance.getMetrics`, and is permissively licensed for a hosted product.
- For the **HTTP load tier (100–500 VUs)**, **k6's Go engine** is the reference: one instance handles 30k–40k HTTP VUs, but k6 is **AGPL-3.0**, which constrains a hosted service (§5, §8).
- **No single existing tool** combines: real-browser load *plus* CWV *plus* multi-region *plus* multi-source-IP *plus* a non-expert-friendly report. That is the product gap.

---

## 2. Tool comparison table

Legend — License: OSS = fully open; Source-available = visible code, restricted use; Commercial = paid SaaS. CWV = measures Core Web Vitals (lab). Regions = multi-region egress built in.

| Tool | License **[FACT]** | Browser-load support | Web Vitals | Multi-region | Pricing **[FACT]** | Notable gaps for non-experts |
|---|---|---|---|---|---|---|
| **k6 (Grafana)** | AGPL-3.0 | Chromium via `k6 browser`; small VU counts; Cloud caps **1,000 browser VUs/test** (paid) | Partial (timing via browser metrics) | No (self-host generators; Cloud has regions) | OSS free; Grafana Cloud pay-per-exec | Browser tier tiny; JS scripting; no auto "report card"; AGPL for hosting |
| **Artillery** | MPL-2.0 (Azure modules BSL) | **Playwright** real-browser | No native CWV | Cloud only | CLI free; Cloud Free/$199/$499/mo | YAML scripting; browser load still CPU-heavy; CWV DIY |
| **Locust** | MIT | None practical | No | No | Free OSS | HTTP-only in practice; Python; no report |
| **autocannon** | MIT | None | No | No | Free OSS | **HTTP/1.1 only**, single Node process; no VU model |
| **Playwright (raw)** | Apache-2.0 | Full Chromium/Firefox/WebKit | Yes (CDP + `Performance.getMetrics`) | No (you add proxies/regions) | Free OSS | Library, not a tool; you build orchestration/report |
| **Lighthouse / LHCI** | Apache-2.0 | Single page, not load | **Yes (best-in-class lab CWV)** | No | Free OSS | Not a load tool; single-run; CI-oriented |
| **WebPageTest** | Polyform Shield (source-available); prior BSD/Apache branch exists | Single page per test, not concurrent load | Yes (rich waterfall/CWV) | Public hosts global agents; self-host = hard | Free public; self-host = your infra | Self-host is a large multi-component PHP+agent install |
| **sitespeed.io** | MIT (Browsertime Apache-2.0) | Browser runs, scriptable, not high-concurrency | Yes (timing + coach) | No (you deploy agents) | Free OSS | Self-host; no built-in multi-region; no friendly report |
| **Unlighthouse** | MIT | Batch Lighthouse across site, not load | Yes (via Lighthouse) | No | Free OSS | Scan tool, not load; no concurrency model |
| **Checkly** | Commercial (OSS parts) | Playwright synthetic checks | Yes (CWV tracking) | Yes (regions) | Hobby free (1k browser runs/mo); ~$4–6.50/1k runs | Per-run metering gets expensive at load; monitoring, not load |
| **Grafana Synthetic Monitoring** | Commercial (k6 engine) | Chromium checks | Yes | Yes | Free 100k API + 10k browser/mo; ~$50/10k browser | Monitoring cadence, not sustained load; k6 scripting |
| **BlazeMeter** | Commercial | Yes (JMeter + browser) | Partial | Yes | From ~$99/mo | Enterprise; JMeter-era UX |
| **Loader.io** | Commercial | No (HTTP) | No | Limited | Free tier; from ~$99.95/mo | HTTP-only; no browser/CWV |
| **SpeedCurve** | Commercial | Synthetic (RUM+synthetic) | Yes | Yes | Starter ~$90/mo; PAYG $15/1k checks | Pricey per check; no self-host |
| **DebugBear** | Commercial | Synthetic (RUM+synthetic) | Yes | Yes | ~$99/mo | SaaS only |
| **Treo** | Commercial | RUM + synthetic | Yes | Partial | ~$75/mo (annual) | RUM-centric; no load |

**Reading the table for our product:** the *browser load* capability we need is matched only by k6-browser and Artillery+Playwright; the *CWV fidelity* we need is matched only by Lighthouse/WebPageTest/sitespeed.io (which can't load). We bridge the gap ourselves on Playwright.

---

## 3. Recommended engine architecture (and license notes)

### 3.1 Proposed stack **[recommendation]**

```
┌─ Control plane (TypeScript) ──────────────────────────────┐
│  schedule → ramp profile → orchestrate workers → aggregate │
│  → compute p50/p95/p99 + CWV → render shareable report     │
└──────────────┬───────────────────────────┬────────────────┘
               │                           │
   ┌───────────▼───────────┐   ┌───────────▼───────────────┐
   │ Browser tier (30–40)   │   │ HTTP tier (100–500 VUs)    │
   │ Playwright Chromium    │   │ Go engine (undici-style)   │
   │ 1 context per visitor  │   │ or self-hosted k6 (AGPL)   │
   │ proxy/egress-IP per ctx│   │ protocol-level load        │
   └───────────┬───────────┘   └───────────┬────────────────┘
               │        per-context forward proxy           │
               └──────────────┬────────────────────────────┘
                              │
                 Egress IP pool / regions (VPS, proxies)
```

- **Browser tier — Playwright (Chromium).** One shared browser process, **one `BrowserContext` per visitor** (isolated cookies/cache/storage), each context optionally assigned its own `proxy` (→ its own egress IP). **[FACT]** Playwright supports `browser.newContext({ proxy: { server, username, password } })`; proxy is **per-context, not per-page** (pages inside a context share the exit IP).
- **HTTP tier — k6 for 100–500 VUs if license permits; otherwise a Go/undici engine.** **[FACT]** k6's Go runtime uses goroutine-style VUs and one instance sustains 30,000–40,000 HTTP VUs; a 2 vCPU/4 GB container handles ~2,000–5,000 simple HTTP VUs. **[EST]** 100–500 VUs is trivial for any reasonable Go/Node engine.
- **CWV measurement — Lighthouse-style in-page collection via CDP**, not separate Lighthouse runs. Collect Navigation Timing, LCP/CLS/INP via PerformanceObserver + `Performance.getMetrics` **[FACT]**.

### 3.2 License notes for a hosted product

- **k6 = AGPL-3.0.** Using the k6 *binary/engine* inside a hosted SaaS requires complying with AGPL (offer corresponding source) **or** a commercial Grafana license. **[FACT]** This is the single biggest licensing risk. Mitigation: (a) run k6 only as an unmodified CLI the user invokes themselves, (b) buy a Grafana license, or (c) **replace the HTTP tier with your own Go engine** and keep k6 out entirely. Recommended default for a commercial product: **own Go engine for HTTP + Playwright for browser**, both permissive (Apache-2.0 / MIT).
- **Artillery = MPL-2.0** for core (copyleft only on *modified Artillery files*, not your whole app); **BSL for Azure-specific modules** (commercial license required for production Azure use). **[FACT]** Safer than AGPL for a SaaS, but you'd still be embedding their runtime.
- **Playwright = Apache-2.0, Lighthouse/LHCI = Apache-2.0, Locust = MIT, autocannon = MIT, sitespeed.io = MIT, Unlighthouse = MIT.** All permissive and embeddable. **[FACT]**
- **WebPageTest = Polyform Shield (source-available), NOT OSI open source.** Prior BSD/Apache branch exists but is frozen. Don't embed; treat as inspiration for report UX. **[FACT]**

---

## 4. Default test profile (40-visitor) **[recommendation + EST]**

| Parameter | Default | Rationale / label |
|---|---|---|
| **Mode** | Hybrid: 40 real-browser VUs + optional 100–500 HTTP VUs | k6's own guidance: ~10% browser, ~90% protocol **[FACT]** |
| **Browser VUs** | **40 concurrent** contexts | Matches "30–40 visitors" target |
| **Ramp** | 0→40 over **30 s**, hold **2 min**, ramp down 15 s | ~1.3 visitors/s; realistic human ramp **[EST]** |
| **Per-visitor session** | 1 nav to target URL + 1–2 in-page actions (scroll/click), then think 3–10 s | Realistic, exercises INP **[EST]** |
| **Warm-up** | 1 "cold" run (empty cache) + "warm" repeat | First vs repeat view — WebPageTest/Lighthouse pattern **[FACT]** |
| **CDN warming** | Optional: prime target URLs once before timed run | Distinguishes origin vs CDN **[EST]** |
| **Throttling** | Optional "mobile" profile: ~4× CPU slowdown + ~1.6 Mbps/150 ms RTT | Lighthouse simulated mobile preset **[FACT]** |
| **Metrics** | TTFB, FCP, LCP, CLS, INP, JS errors, failed requests, bytes, per-third-party | §5 |
| **Reporting** | p50/p95/p99 + min/max + error rate + CWV pass/fail | §5 |
| **Egress** | One source IP per context (or per N contexts) | §6 |

> Rationale for ramp: **[EST]** a 0→40 over 30 s ramp avoids an artificial thundering herd and exposes the *concurrency curve* (how TTFB/latency scales with load). Hold ≥2 min so a 40-VU test at ~5 page-loads/min produces **hundreds of samples per metric** — enough for stable p50/p95.

---

## 5. Measurement methodology

### 5.1 What to measure and how

- **Navigation timing / TTFB** — `performance.getEntriesByType('navigation')` → `responseStart − requestStart` (TTFB), plus `domContentLoadedEventEnd`, `loadEventEnd`. **[FACT]**
- **FCP / LCP** — `PerformanceObserver` on `paint` and `largest-contentful-paint`. **LCP element** is read from the entry's `element` (often an `<img>`), enabling "hero image" diagnosis. **[FACT]**
- **CLS** — `layout-shift` entries summed (without recent-input buffering in lab). **[FACT]**
- **INP (lab approximation)** — INP replaced FID in March 2024; it's a *field* metric. In lab, approximate via **long tasks / total blocking time** and by scripting a click + measuring `event` → next paint via `Performance.getMetrics` and long-task attribution. **[FACT]** Label it "lab responsiveness" rather than claiming a field INP.
- **Resource sizes / third-party breakdown** — `PerformanceResourceTiming` grouped by `initiatorType` and by domain (`script`, `img`, `font`, `xhr`), with `transferSize`/`encodedBodySize` and DNS/TLS/TTFB per request. **[FACT]**
- **JS errors / failed requests** — `page.on('pageerror')` + `requestfailed`/`response` status ≥400; count 429/403/5xx separately. **[FACT]**
- **Cold vs warm cache** — fresh context (cold) vs reload/reuse context (warm). **[FACT]**
- **CDN cache warming** — hit target URL once, then run timed pass; compare `x-vercel-cache`/`cf-cache-status` = HIT vs MISS. **[EST]**
- **CPU/network throttling** — Lighthouse mobile preset = Simulated Slow 4G (150 ms RTT, 1638.4 Kbps) + 4× CPU slowdown. **[FACT]** Apply CPU throttle via CDP `Emulation.setCPUThrottlingRate` and network via CDP `Network.emulateNetworkConditions` (or proxy). **[FACT]**

### 5.2 Run design, percentiles, confidence

- **Percentiles** — report **p50/p95/p99** (plus min/max, error rate). IETF benchmarking guidance: ~100 samples for p50, **~1,000 for p95**, ~10,000 for p99.9. **[FACT]** For a 40-visitor, 2-minute test, warn when sample count is too low for p99; prefer showing the full distribution/histogram. **[EST]**
- **Noise control** — run **≥3 identical passes** and report the **median** run; discard warm-up. **[EST]** (WebPageTest reports median of N runs **[FACT]**.)
- **Attribution (origin vs CDN vs front-end)** — TTFB rising with concurrency → origin/DB; TTFB flat but LCP slow → front-end/CDN; use `server-timing` and cache headers; compare cold vs warm. **[EST]**

### 5.3 False positives / negatives to guard against

**[FACT where noted, else EST]** bot protection (Cloudflare/Incapsula challenge), rate limiting (429), serverless **cold starts** (first requests slow), **local dev server** (single-threaded `next dev`/`vite dev` → wildly pessimistic results), autoscaling lag, IPv6-only vs IPv4, caching layers, DNS propagation, and shared egress IPs getting throttled by the CDN. Mitigations: allowlist the tester's IPs, run against a **production build**, warm cold starts, and cross-check with a known-good baseline URL.

---

## 6. Resource sizing (real-browser load) — **all EST, assumptions labeled**

**Assumptions:** modern headless Chromium, medium-complexity marketing/docs page (~2–3 MB, one hero image), 40 concurrent contexts, 2-minute steady state, modest per-page JS.

| Metric | Estimate per page/context | 40 contexts total |
|---|---|---|
| **RAM** | 120–250 MB (blank context ~40 MB; medium page 120–180 MB) | **5–10 GB** |
| **CPU** | 0.25–0.75 vCPU at moderate activity | **8–16 vCPU** to stay under ~80% util |
| **Sizing verdict** | — | 4 GB VM: no. 8 GB: tight. **16 GB: comfortable** |

**Supporting facts/estimates:**
- **[FACT]** Chromium reports: blank context ≈40 MB; a medium page ≈120–180 MB; 30 rendered pages drove one process from ~680 MiB to ~2.7 GiB.
- **[FACT]** Must pass `--disable-dev-shm-usage` (container `/dev/shm` defaults to 64 MB) and `--disable-gpu` in containers.
- **[FACT]** k6 browser docs: each runner starts its own browser process; keep CPU/mem under ~80% during steady state.
- **[EST]** 40 contexts ≈ 40 × ~200 MB ≈ 8 GB working set → a **16 GB / 8 vCPU** worker is the safe default; run 2 workers of 20 contexts on 8 GB boxes if needed.

### 6.1 Can Chromium bind a source IP? Per-context proxy?

- **Chromium/Playwright have no native per-context source-IP bind.** **[FACT]**
- The standard mechanism is **proxy per context**: `browser.newContext({ proxy })`. **[FACT]**
- **Local forward-proxy trick:** run a tiny forward proxy on the worker that binds its *outgoing* connection to a specific local IP (Linux: `bind()` before `connect()`, or `ip rule`/fwmark + policy routing per process). Point each context's `proxy` at a different local port → each context egresses from a different source IP. **[EST, well-established pattern]** Tools that implement egress-IP rotation: 3proxy (`parent … extip`), HAProxy (`source`/`usesrc`), stargate (SOCKS5 multi-egress).
- **k6 `--local-ips`** assigns source IPs to VUs, but that's for the **protocol-level** engine, not the browser module. **[FACT]**
- **IPv6 source binding** works with the same bind/route approach; ensure the host actually owns routed IPv6 addresses (no NAT). **[EST]**

---

## 7. Actionable diagnosis catalogue (for vibe-coders)

Turn measurements into plain-language heuristics. **[EST heuristics; header facts cited]**

| Signal | Heuristic → likely cause |
|---|---|
| **TTFB rises with concurrency** | Origin/DB saturated; queueing; connection pool exhaustion. "Your server gets slower as more people arrive." |
| **TTFB flat, LCP slow** | Front-end or CDN, not origin. Check LCP element. |
| **LCP element is an `<img>`** | Hero image optimization: lazy-load, preload, size/format (AVIF/WebP), CDN. |
| **HTML small but JS huge** | Client-rendered app; bundle-splitting, code-splitting, defer. |
| **429/403 under load** | Rate limiting / bot protection (false positive) — or a real limit. Whitelist tester IPs and re-run. |
| **`x-vercel-cache`/`cf-cache-status` = MISS** | CDN not caching; origin hit each time. Warm cache, re-test. |
| **`server-timing` / DB spans dominate** | Server-side render/DB is the bottleneck. |
| **CLS high** | Layout shift: images/ads/fonts without reserved size. |
| **Long tasks / high TBT** | Main-thread JS blocking interactivity (lab INP proxy). |
| **Third-party domain slow** | Tag/analytics/chat widget — recommend deferring/lazy-loading. |

### Report sections that matter (and what existing tools do badly)

**Must-have:** (1) headline scorecard (p50/p95/p99 latency, error %, CWV pass/fail), (2) concurrency curve (latency vs VUs), (3) worst offenders (slowest requests/elements), (4) third-party breakdown, (5) plain-language "what to fix" list, (6) shareable link/PDF.

**Existing tools' weaknesses:** k6/Artillery/JMeter report raw dashboards, not *diagnosis*; Lighthouse is single-page and jargon-heavy; WebPageTest has great waterfalls but a dated, expert-oriented UX; commercial synthetics meter per-run and are priced for monitoring, not load.

---

## 8. Build feasibility & pitfalls

**Recommended stack:** TypeScript monorepo → **Playwright** (browser tier) + **Go or Node `undici`** engine (HTTP tier) + **React** report + **Postgres** for run history. **[recommendation]**

| Pitfall | Severity | Notes |
|---|---|---|
| **k6 AGPL for a hosted service** | **High** | Don't embed k6 engine in SaaS without license; use own Go/undici engine or run k6 as user-invoked CLI. **[FACT]** |
| **Browser scaling cost** | High | 40 browsers ≈ 8–16 GB/8 vCPU; budget worker fleet; consider hybrid (10% browser / 90% HTTP). **[EST]** |
| **Per-context source IP** | Medium | Requires proxy-per-context + egress-IP pool; no native bind. **[FACT]** |
| **IPv6 binding** | Medium | Works via bind/route; no NAT for IPv6. **[EST]** |
| **Deterministic runs** | Medium | Warm cold starts, pin regions, median-of-N, stable throttle settings. **[EST]** |
| **CI budget** | Medium | Browser tests are slow/expensive in CI; sample URLs rather than full site. **[EST]** |
| **Artifact size** | Low–Med | Waterfalls/traces are large; store JSON summaries, purge traces. **[EST]** |

---

## 9. Sources (access date: **2026-12-18**)

**Engines & licenses**
- k6 AGPL-3.0 — pkg.go.dev `go.k6.io/k6/v2` / `github.com/shiqinzhi/k6` ([FACT])
- k6 large tests (30–40k VUs) — <https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/> ([FACT])
- k6 browser hybrid (~10% browser VUs) — <https://github.com/grafana/k6-docs/blob/main/docs/sources/k6/next/using-k6-browser/recommended-practices/hybrid-approach-to-performance.md> ([FACT])
- k6 browser runner model / sizing — <https://github.com/grafana/k6-docs/blob/main/docs/sources/k6/v2.1.x/set-up/set-up-distributed-k6/browser-tests.md> ([FACT])
- k6 `--local-ips` — <https://grafana.org.cn/docs/k6/latest/using-k6/k6-options/reference/> ([FACT])
- k6 vs JMeter / Loadster comparisons (license, 1,000 browser-VU cap) — <https://loadster.com/compare/k6-vs-jmeter/> , <https://loadster.com/compare/loadster-vs-k6/> ([FACT])
- Artillery license (MPL-2.0 + BSL Azure) & Playwright — <https://github.com/artilleryio/artillery> ([FACT])
- Artillery Cloud pricing — <https://loadster.com/compare/loadster-vs-artillery/> ([FACT])
- Locust (MIT; browser impractical) — <https://loadster.com/compare/locust-vs-k6/> ([FACT])
- autocannon (MIT; HTTP/1.1) — <https://checkops.com/tools/autocannon> , <https://jspm-packages.deno.dev/package/autocannon@7.1.0> ([FACT])
- Playwright (Apache-2.0; CDP `Performance.getMetrics`) — <https://www.browserstack.com/guide/playwright-performance-testing> ([FACT])
- Playwright proxy per-context — <https://github.com/oss-invisible/playwright/blob/main/docs/playwright-proxy-per-context.md> ([FACT])
- Lighthouse CI (Apache-2.0) — <https://checkops.com/tools/lighthouse-ci> , <https://repos.ecosyste.ms/hosts/GitHub/repositories/GoogleChrome%2Flighthouse-ci> ([FACT])
- WebPageTest licensing (Polyform Shield; prior BSD/Apache) — <https://github.com/catchpoint/webpagetest/blob/main/LICENSE_FAQ.md> ([FACT])
- WebPageTest self-host requirements — <https://docs.webpagetest.org/private-instances/> ([FACT])
- sitespeed.io MIT / Browsertime Apache-2.0 — <https://korben.info/sitespeed-outil-open-source-revolutionner-votre.html> , <https://github.com/sitespeedio/browsertime> ([FACT])
- Unlighthouse MIT — <https://unlighthouse.dev/> ([FACT])
- Checkly pricing — <https://devhelm.io/blog/checkly-vs-grafana-cloud> , <https://www.checklyhq.com/new-relic-alternative/> ([FACT])
- Grafana Synthetic Monitoring pricing — <https://grafana.com/products/cloud/synthetic-monitoring/> ([FACT])
- BlazeMeter / Loader.io pricing — <https://rottenwifi.com/best/performance-testing-software/> ([FACT])
- SpeedCurve / DebugBear pricing — <https://toolgpa.com/tools/speedcurve/pricing> ([FACT])
- Treo pricing — <https://screpy.com/de/awesome-seo-tools/> ([FACT])

**Browser resource use (estimates)**
- Chromium RAM: blank ctx ~40 MB; medium page 120–180 MB — <https://bbs.huaweicloud.com/blogs/538485> ([FACT])
- 30 pages → 680 MiB–2.7 GiB — <https://bbs.huaweicloud.com/blogs/553911> ([FACT])
- `--disable-dev-shm-usage`, `--disable-gpu` — <https://bbs.huaweicloud.com/blogs/527957> ([FACT])
- Egress-IP rotation: 3proxy `extip` — <https://github.com/3proxy/3proxy/wiki/High%20Load> ; stargate SOCKS5 — <https://pkg.go.dev/github.com/lanrat/stargate> ; HAProxy `source`/`usesrc` — <https://docs.haproxy.org/2.9/configuration.html> ([FACT])

**Methodology**
- INP superseded FID (March 2024) — <https://web.dev/articles/inp> , <https://developers.google.com/search/blog/2023/05/introducing-inp> ([FACT])
- Lighthouse throttling (Slow 4G 150 ms/1638.4 kbps, 4× CPU) — <https://github.com/googlechrome/lighthouse/blob/main/docs/throttling.md> ([FACT])
- WebPageTest first vs repeat view — <https://moz.com/blog/the-seo-experts-guide-to-web-performance-using-webpagetest> ([FACT])
- Percentile sample sizes (IETF) — <https://redhat-et.github.io/vllm-cpu-perf-eval/docs/methodology/metrics/> ([FACT])
- Cache header diagnosis (`x-vercel-cache`, `cf-cache-status`) — <https://aipay.alipay.com/article/108698> , <https://pkg.go.dev/github.com/cerberauth/cache-detective> ([FACT])
- Ramp heuristic (VU ÷ 10 seconds) — <https://www.volcengine.com/article/137401> ([FACT])
