# Methodology: what LoadParty measures and how the verdict is computed

LoadParty is a **synthetic, lab-style crowd test**. It is designed to answer "will my site survive a small launch spike, and what will visitors feel?" — not to produce statistically rigorous capacity certification. This document records exactly how numbers are produced so reports can be trusted and challenged.

## 1. What a "visitor" is

- **Browser visitor:** a real Playwright Chromium session in an isolated `BrowserContext` (fresh cookies, storage and cache). It loads the target URL and subresources, runs JavaScript, scrolls once, dwells ~8s (15s in Crowd profile), then closes. Each VU repeats sessions with 3–8s think time until the hold ends.
- **Protocol visitor:** an HTTP replay of a recorded asset/API graph, used in `scale` (hybrid) tests. Browser visitors supply Web Vitals; protocol visitors add concurrency and error/latency coverage.
- **Concurrent visitors:** sessions active at the same moment (the load target). **Sessions** counts all completed browser sessions; VUs loop, so 40 concurrent visitors can produce 100+ sessions over 2 minutes.
- **Unique source IPs:** addresses observed by LoadParty's echo endpoint (`/api/ip`) through the exact egress path each visitor used. Verified IPs are those where the echo matched the source. If no echo succeeds, sessions still record their bound source, marked unverified.

## 2. Run profile defaults

| Setting | Launch | Crowd | Scale (hybrid) |
|---|---|---|---|
| Visitors | 40 real browsers | 40 real browsers, Crowd IPs | 200 total (12 browsers + 188 protocol) |
| Ramp | 30s | 30s | 60s |
| Hold | 120s | 60s | 180s |
| Ramp-down | 15s | 15s | 30s |
| Device mix | 70% desktop / 30% mobile-emulated | same | same browsers |
| Cold cohort | first 5 browser sessions | first 5 | first 5 |
| Mobile profile | 390×844, DPR 2, Slow 4G (150ms RTT, 1.6 Mbps down / 750 kbps up), 4× CPU slowdown | same | same |
| Desktop | 1366×768, unthrottled | same | same |

- **Ramp:** VU `i` starts at `ramp × i / visitors`. Ramp-up avoids an artificial thundering herd and exposes the latency-vs-concurrency curve.
- **Cold vs warm:** the first `coldCohort` browser sessions in a run are tagged `cold`; the rest `warm`. The CDN is **not** purged — "cold" means first sessions of this run plus cache headers reported (`cf-cache-status`, `x-vercel-cache`, `x-nextjs-cache`, `x-cache`, `age`). It is not proof of a globally cold cache.
- **Mobile** is emulated via Chromium device emulation + CDP CPU throttling and network conditions. Datacenter RTT is additive to the 150ms. It is not a real phone.
- **Do not compare runs with different profiles** (mobile share, regions, visitors, cache state) without noting the difference.

## 3. Metrics

| Metric | Source | Definition / notes |
|---|---|---|
| TTFB | Navigation Timing | `responseStart - requestStart` for the main document (browser); protocol HTML request TTFB for protocol visitors. Headline p50/p95/p99 pools browser + protocol HTML TTFB. |
| FCP / LCP | Paint Timing / Largest Contentful Paint observers | Finalized at collection; LCP element tag/url/text/size recorded. p75 is reported for mobile and desktop separately (never blended for the mobile check). |
| CLS | Layout Shift observer | Sum of layout-shift entries without recent input (lab). Thresholds 0.10 / 0.25. |
| TBT / long tasks | Long Tasks observer | Sum of long-task durations over 50ms. Lab proxy for responsiveness; **not** field INP. |
| JS errors | `pageerror` | Uncaught exceptions. Not counted as failed HTTP requests. |
| Failed requests | Playwright responses + `requestfailed` | HTTP status ≥400 + network/timeout failures. 429/5xx/403/network broken out separately. |
| Requests/bytes | Resource Timing + response headers | Best-effort bytes; transfer vs decoded differences can occur. Third parties = domains other than target. |
| Endpoints | URL pathname (query stripped) | Requests/failures/status counts per endpoint for browser + protocol. |
| Cache | HTML response headers | Normalized HIT/MISS/DYNAMIC where recognizable. |
| Egress IPs | `/api/ip` through same egress path | Unique IP, family, verified flag, regions, role. No ASN/geo lookup is bundled. |
| Time series | Per-second buckets | Active visitors sampled once per second per probe; requests/errors counted; p95 TTFB per bucket. Multi-probe buckets are merged by elapsed second. Short runs have few buckets; read the curve as directional. |

### Statistics
- Percentiles are nearest-rank (`ceil(q·n)-1`) on the pooled sample; p75 for LCP/CLS/TBT; p50/p95/p99 for TTFB and latency.
- A 40-visitor run yields a few hundred HTML samples at most; p95 is conversational, p99 is unstable with small samples. Reports label runs "Indicative · 1 run". Use repeated runs or a 3-run median for confident before/after claims.
- Cold vs warm, desktop vs mobile, and regions are separate cohorts. Do not pool without showing the groups.

## 4. Verdict rules (deterministic)

**Inconclusive** if:
- the target blocked the test (≥20% of browser page loads returned 403/429 or a challenge, with ≥5 sessions), or
- the user aborted the run, or
- no usable data was collected.

**Fail** if any of:
- page availability < 95% (main HTML failed), or
- request failure rate > 5% (all requests), or
- p95 TTFB > 2500ms, or
- mobile LCP p75 > 4000ms (with ≥2 mobile sessions), or
- the worst endpoint has ≥80% failure rate with ≥10 requests and ≥5 failures, or
- the run auto-aborted and failure rate > 5%.

**Pass with caveats** if any of:
- request failure rate > 1%, or
- p95 TTFB > 1200ms, or
- mobile LCP p75 > 2500ms, desktop LCP p75 > 2000ms, or
- CLS p75 > 0.10, or
- worst endpoint failure rate ≥25% (≥10 requests), or
- p95 TTFB at peak concurrency ≥2.5× low-concurrency p95, or
- cold p95 TTFB > max(900ms, 1.5× warm), or
- ≥3 JS errors, or
- the run was aborted.

**Pass** otherwise.

Checks in the report use the same thresholds (pass / warn / fail). All raw values are shown; the verdict is a summary, not a replacement for reading the numbers.

## 5. Findings (heuristics)

Findings are deterministic and evidence-backed:

1. **Blocked** — WAF/bot protection (403/429/challenge). Verdict inconclusive; fixes are allowlist instructions, not app changes.
2. **Endpoint failures** — the endpoint with the most failures (≥3 failures and ≥20% failure rate): 429s → cache/queue/raise limit; 5xx → DB pool/function concurrency/upstream; mixed. Includes first-failure concurrency where derivable.
3. **Page failures** — <95% HTML success (when no single blocked endpoint explains it).
4. **Mobile LCP** — mobile p75 > 2.5s; if the LCP element is a large image, recommends AVIF/WebP + srcset + preload; high severity if >3s or ≥500KB.
5. **Cold start** — cold p95 > max(800ms, 1.4× warm) with ≥2 cold and ≥5 warm sessions; recommends edge HTML cache / keep-warm.
6. **TTFB scaling** — peak p95 ≥2.2× low-concurrency p95 and peak >400ms; recommends pooling/caching/off-critical-path work.
7. **JS errors** — ≥3 uncaught errors.
8. **CLS** — p75 >0.10; reserve space for media/embeds/fonts.
9. **Third-party/TBT** — third-party share >20% (≥100KB) or mobile TBT p75 >300ms; defer widgets/fonts.
10. **Region gap** — slowest region p95 > max(800ms, 2× fastest) with ≥2 regions.

Findings are sorted by severity and capped at 6. Each has: title, body, evidence lines, fix, a copy-paste prompt for an AI coding agent, expected outcome, effort and owner. Prompts are templates based on measured facts; **review them before applying**.

## 6. Auto-abort & limits

- Probe auto-aborts when the rolling window (`abortPolicy.windowSeconds`, 10s) shows error rate >15% (≥20 requests) or p95 HTML TTFB >10s (≥10 samples); the user can abort at any time. Aborted runs keep partial results and build a report; abort reason is shown.
- Plan caps: Free 3 tests/month, 40 visitors, 2 regions, 180s hold; Founder 500 visitors, 4 regions, 600s; Agency 1000/6/900. Global cap 1000 visitors. Sandbox: 5 visitors, 1 region, 30s, private. One active test per free user / per domain; global active cap.
- The scheduler refuses a run if selected probes cannot hold the requested browser count (`max-browsers`). It never silently drops visitors.

## 7. Known limitations (read before quoting numbers)

- Datacenter IPs and automated browsers are not real users; analytics may filter them and WAFs may challenge them. A blocked run is not a performance measurement.
- Mobile is emulated; TBT/long tasks are lab proxies for INP, not field INP.
- CDN cache state is not purged; cold/warm is relative to the run.
- A single run is indicative; network weather and host cold-start state vary.
- Protocol replay (Scale) does not render or run JS; it measures request/latency/error load only. It is labelled as protocol visitors.
- Screenshots are viewport captures; full-page / video capture is not implemented.
- IPv6 `/64` addresses share ASN/geo and are one client to edge rate limiters; owned IPv4 pools are still datacenter IPs.
- LoadParty does not attempt WAF/bot-detection evasion and does not run authenticated/form flows by default.
- No LLM is called: diagnostics and prompts are deterministic templates.
