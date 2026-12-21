# LoadParty

**Meet your first 40 visitors before launch day does.**

[![CI](https://github.com/muhamed-cmd/loadparty/actions/workflows/ci.yml/badge.svg)](https://github.com/muhamed-cmd/loadparty/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-6254f5.svg)](LICENSE)
[![Node 22.5+](https://img.shields.io/badge/node-%E2%89%A522.5-0d1526.svg)](package.json)

LoadParty is an **open-source crowd load test** for sites built with AI tools. Paste a URL, and 40 real Chromium visitors from different IPs and regions hit your site at once. You get a plain-English launch report: did it hold, where did it bend, and what to fix before you post it.

It is built for founders and vibe-coders who deploy on Vercel, Netlify, Cloudflare, Lovable, Bolt or a small VPS — and who would never write a k6 script. It is **not** a DDoS tool, not a stresser, and not a residential-proxy reseller.

![LoadParty sample launch report](public/preview-report.png)

**Try it:** `pnpm demo` · **Read a sample report:** [`/sample`](public/sample-report.html) · **See the E2E verification:** [E2E-VERIFICATION.md](E2E-VERIFICATION.md)

![LoadParty landing page](docs/screenshots/landing-desktop.png)

More screenshots: [landing mobile](docs/screenshots/landing-mobile.png) · [dashboard](docs/screenshots/dashboard.png) · [live report](docs/screenshots/report-desktop.png) · [report mobile](docs/screenshots/report-mobile.png) · [24-visitor demo report](docs/screenshots/demo-report.png).

---

## What it does

- **40 real browser visitors** (Playwright Chromium, one isolated context per visitor) from 2–4 regions; extendable with **hybrid 100–500 visitors** (a few real browsers + recorded asset/API replay).
- **Real Core Web Vitals under load:** TTFB, FCP, LCP (+ element), CLS, long tasks/TBT, JS errors, failed requests, third-party breakdown, cache headers, slowest resources, screenshots.
- **Different source IPs, honestly labelled:** probe IPs, IPv6 `/64` rotation (where the target supports IPv6), an owned IPv4 pool (`EGRESS_SOURCES`), ephemeral Crowd VMs (`infra/vultr-crowd.mjs`), or BYOP proxies in the CLI. The report shows the actual unique IPs, families and verification status — and what they do and don't prove.
- **A report a founder can act on:** verdict, load curve, region/device/cold splits, error translation ("429 = rate limited", "5xx under load = pool/concurrency"), prioritized fixes with expected impact and **copy-paste prompts for Cursor / Claude Code**.
- **One-command CLI, hosted dashboard, API, GitHub Action, self-host.** No scripts, no YAML, no SRE required.
- **Safety by construction:** ownership verification re-checked at dispatch, preview-host sandbox, caps, ramp-up, auto-abort, SSRF guard, identifiable bot UA, no WAF evasion.

### Why this exists

A site can score **95 on Lighthouse and die at 40 users**. Lighthouse measures one visitor; LoadParty measures 40 at once, from different networks, and shows the moment it bends. Free tiers break right around here — Supabase's free Postgres allows 60 direct connections, Netlify Free caps at 300 credits/month, and AI-generated code often opens a DB connection per request without pooling. 40 concurrent visitors is a conservative, honest simulation of a small launch spike.

---

## Quickstart

Requirements: **Node 22.5+** (24 recommended), **pnpm 11+**, Chromium for Playwright.

### 1. One-command local demo (no account)

```bash
pnpm install
pnpm exec playwright install chromium
pnpm demo
```

This starts LoadParty against its built-in **deliberately fragile demo site**, runs a 24-visitor Crowd test from local egress sources, and writes `demo-report/report.html` + `report.json`. It demonstrates the whole flow (real browsers, concurrency curve, failing availability endpoint, heavy mobile hero, fix prompts) without touching any third-party site.

### 2. Run the app (hosted-style)

```bash
cp .env.example .env
pnpm run dev        # API + embedded probe on :4310, web UI on http://localhost:5173
```

- Open **http://localhost:5173** → **Try the live demo** (no signup, runs against the built-in demo site), or sign in with email (dev mode) and run a test against your own verified URL.
- Production-style single process: `pnpm run build && pnpm start` → http://localhost:4310.
- Docker: `docker compose up -d --build` (see [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)).

### 3. CLI

```bash
# local run — runs on your machine, no account, your own IP(s)
loadparty test https://your.site --visitors 40 --i-own-this-site
# or through pnpm during development:
pnpm cli test http://localhost:4310/demo-site/ --visitors 8 --hold 12 --i-own-this-site

# local Crowd-style run using loopback / an owned IP pool
EGRESS_SOURCES=127.0.0.1,::1 pnpm cli test http://localhost:4310/demo-site/ --profile crowd --visitors 24 --hold 20 --i-own-this-site

# hosted run (domain must be verified in the dashboard)
loadparty test https://your.site --profile launch --api-url https://your.loadparty.host --api-key $LOADPARTY_API_KEY
```

Reports are written to `loadparty-report-<id>/report.html` and `report.json`. Use `--budget-p95-ttfb 1500 --budget-lcp-mobile 2500 --budget-error-rate 2` for CI-style exit codes, `--json` for machine output, `--open` to open the report.

> **Only test sites you own or are explicitly authorized to test.** Local mode requires `--i-own-this-site` (or an interactive confirmation). Hosted runs require domain verification.

### 4. GitHub Action

```yaml
- uses: loadparty/action@v1
  with:
    api_url: https://your.loadparty.host
    api_key: ${{ secrets.LOADPARTY_API_KEY }}
    url: ${{ steps.deploy.outputs.url }}
    profile: launch
    visitors: 40
    budget_p95_ttfb: 1500
    budget_lcp_mobile: 2500
    budget_error_rate: 2
```

The Action triggers a hosted/self-hosted test (it never generates load from GitHub-hosted runners), writes a job summary with metrics and top fixes, sets outputs, and fails the job when budgets are missed. See [`action/action.yml`](action/action.yml).

---

## How it works

```mermaid
flowchart LR
  U["Founder"] -->|"web / CLI / Action"| API
  subgraph CP["Control plane (Hono + SQLite + R2-less local storage)"]
    API["API · auth · verification · quotas"] --> Q["Job queue + scheduler"]
    API --> DB[("SQLite")]
    API --> RPT["Report renderer + share pages"]
  end
  Q -->|"signed job spec"| P1["Probe · EU\nPlaywright + HTTP replay"]
  Q --> P2["Probe · US"]
  Q --> P3["Crowd probes / owned IP pool\n1 visitor per IPv4"]
  P1 -->|"per-visitor egress IP"| T["Target site"]
  P2 --> T
  P3 --> T
  P1 -->|"progress + RawRunData"| API
  P2 --> API
  P3 --> API
```

1. **Verify:** add your domain (`DNS TXT _loadparty.<host>`, `<meta name="loadparty-site-verification">`, or `/.well-known/loadparty.txt`). Verification is re-checked immediately before every run. Unverified preview hosts get a 5-visitor, 1-region, 30s, private sandbox.
2. **Schedule:** the scheduler chooses online probes in the requested regions, distributes browser/protocol visitors, enforces plan caps and capacity, and creates job specs.
3. **Run:** each probe runs real browser visitors (isolated context per session, cold/warm cohorts, 70/30 desktop/mobile-emulated with Slow 4G + 4× CPU throttle) and/or HTTP record/replay visitors. Each visitor egresses through its allocated source IP. Progress streams to the control plane.
4. **Diagnose:** `src/core/report.ts` aggregates raw sessions into percentiles, curves, regions, devices, cohorts, endpoints, errors, resources and provenance; `src/core/diagnoses.ts` computes checks, findings, verdict and fix prompts deterministically.
5. **Share:** `/r/:slug` is a self-contained server-rendered report (print/PDF-friendly, OG meta). Public only when you toggle it; demo runs are public.

### Source IP binding (the key engineering bit)

Chromium has no per-context source-IP flag, but Playwright supports a **proxy per browser context**. Each probe runs tiny local HTTP/CONNECT forward proxies; each proxy binds its outbound socket to one allocated source address (`localAddress`), and each browser context uses its own proxy. HTTP protocol visitors bind `localAddress` directly. The spike [`docs/design/spikes/egress-proxy-demo.mjs`](docs/design/spikes/egress-proxy-demo.mjs) validated this locally; this repo's engine implements it for IPv4/IPv6 pools and BYOP proxies.

**The three honest caveats** (all shown in reports):
- **Vercel custom domains are IPv4-only** (as of Dec 2026), so IPv6 `/64` rotation cannot give you 40 unique IPs on Vercel. Use Crowd IPv4 mode (owned pool or VM fleet) there.
- **Cloudflare-style rate limiters treat an IPv6 `/64` as one client.** IPv6 rotation tests app-level per-IP logic, not edge per-IP rate limits.
- **Unique IP ≠ residential IP.** Datacenter IPs are not a real-audience sample; analytics may filter them; WAFs may challenge them. The report says so and never promises to "count 40 visitors in your analytics".

---

## What you get in a report

- **Verdict:** PASS / PASS WITH CAVEATS / FAIL / INCONCLUSIVE, with the breaking point and confidence (one run = indicative).
- **Headline metrics:** page availability, p95 TTFB, mobile/desktop LCP p75, CLS p75, failed requests, unique source IPs.
- **Load curve:** active visitors + p95 TTFB over time, error-onset annotation, low-vs-peak concurrency and cold-vs-warm comparisons.
- **What broke:** error breakdown (429/5xx/network/JS), worst endpoints with failure rates, per-region table.
- **What to fix first:** prioritized findings with evidence, concrete fix, expected impact, effort, owner and a copy-paste AI prompt.
- **Byte & rendering detail:** LCP element, page-weight breakdown, third parties, slowest resources, cache status, real viewport screenshots.
- **Method & honesty:** what was tested, what it does not prove, IP provenance, throttling, cache note, warnings.
- **Shareable:** public `/r/:slug`, print/PDF, JSON export via API/CLI.

Thresholds and rules are documented in [docs/METHODOLOGY.md](docs/METHODOLOGY.md). This is a lab/synthetic test: mobile is emulated, cache is not purged, and one run is indicative.

---

## IP modes & cost

| Mode | How | Cost | Best for |
|---|---|---|---|
| Probe IPs / auto | Probe's own IPv4 (+ IPv6 `/64` if target has AAAA) | Included in probe (~$6–40/mo) | Default Launch tests, CI |
| IPv6 `/64` | Up to 40 addresses from one routed `/64` | ~$0 marginal | Cloudflare/Lovable/Netlify-DNS/IPv6 targets — **not Vercel** |
| Owned IPv4 pool | `/27`/`/28` routed to one probe (`EGRESS_SOURCES`) | ~€24–48/mo block + probe | High-volume Crowd runs (~100+/mo) |
| Ephemeral Crowd VMs | 40 × GCE Spot VMs (`infra/gcp-crowd.mjs`) or Vultr VMs, 1 visitor each | **~$0.44–$0.56/hr** | Hero "40 visitors / 40 IPs" runs, launch day |
| BYOP (CLI) | Your own sticky proxies | User-paid | Real residential/ISP with provider permission |

Reference setup: **Google Compute Engine `e2-standard-4` (4 vCPU / 16 GB, ~$23/week prorated)** for a single-VM 24/7 1-week soak test ([docs/GCP-HOSTING.md](docs/GCP-HOSTING.md)), or multi-region probes + control VM ≈ **$52–94/mo**. Full math and sources: [docs/design/docs/COST-MODEL.md](docs/design/docs/COST-MODEL.md). Real cloud prices/stock change — re-check before committing.

---

## Safety & responsible use

LoadParty must never become DDoS-as-a-service. Built-in controls:

- **Ownership verification** (DNS TXT / meta / `.well-known`, re-checked at dispatch) for every hosted run; preview hosts get a capped sandbox; the built-in demo site is the only unverified target and is owned by the instance.
- **Caps & ramp:** plan visitor limits, global concurrency cap, one active test per domain, default ramp-up, probe capacity checks.
- **Auto-abort:** rolling error rate (>15%) or p95 TTFB (>10s) stops the run; user abort; probe deadlines/watchdog.
- **SSRF guard:** only public http(s), ports 80/443 in production, private/loopback/link-local/metadata/ULA ranges blocked (including `metadata.google.internal`, `metadata.goog`, and IPv4-mapped IPv6, unless `ALLOW_PRIVATE_TARGETS=true` for local dev), redirect-chain validation, DNS-rebinding-safe socket lookup.
- **Identifiable traffic:** `LoadPartyBot/1.0` UA and `X-LoadParty-Run` header; no WAF evasion; blocked targets are reported as blocked, not as app failures.
- **Data:** no response bodies or form contents; screenshots private by default; delete runs/domains/tokens; no third-party telemetry.
- **Abuse:** see [SECURITY.md](SECURITY.md); report abuse to `abuse@loadparty.dev` (placeholder for your deployment).

Do **not** remove verification and caps on a public instance. Do **not** test sites you do not own or have written permission to test. Proxy users must verify their provider's AUP allows load testing.

---

## Self-hosting & Google Cloud deployment

- **Google Cloud Compute Engine (recommended 24/7 1-week soak + 40-Spot-VM Crowd fleet):** see [docs/GCP-HOSTING.md](docs/GCP-HOSTING.md) — `deploy/gcp/provision-gce.sh` provisions a Shielded Ubuntu 24.04 GCE VM (`e2-standard-4`, 16 GB RAM) behind private Identity-Aware Proxy (IAP) TCP tunneling (or automatic Let's Encrypt HTTPS via Caddy), runs the 7-day 24/7 soak harness + daily SQLite backups, and `infra/gcp-crowd.mjs` launches 40 Spot VMs across US/EU/APAC for 40 unique IPv4 runs.
- **Hosting architecture comparison:** see [docs/HOSTING.md](docs/HOSTING.md) for why serverless platforms like Netlify cannot host the probe/SQLite runtime and how GCE / VPS deployments compare.
- **Generic VPS + Tailscale private stack:** see [docs/PRIVATE-24X7.md](docs/PRIVATE-24X7.md).
- **Full self-hosting reference:** see [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) — configuration variables, remote probes, IPv6 `/64`, owned IPv4 pools, Crowd fleets, backups, and troubleshooting.

**What is real in this build vs. what needs your cloud/config:**

| Capability | Status |
|---|---|
| Local CLI + real Chromium visitors + egress IP allocation/echo + report | ✅ Implemented; 40 real browsers at peak concurrency verified end-to-end |
| Hosted app: auth (dev email + GitHub OAuth code), verification, quotas, queue, embedded + remote probes, live progress, report, share, API tokens, GitHub Action, demo | ✅ E2E-verified: browser checks, Action/CLI/remote-probe checks, unit/engine/report/integration suites |
| Google Cloud Compute Engine 24/7 1-week soak stack (`deploy/gcp/`) | ✅ `provision-gce.sh`, `startup.sh`, `docker-compose.gcp.yml` (IAP tunnel + optional Caddy HTTPS, least-privilege SA, Shielded VM, 7-day soak + atomic backups); see [docs/GCP-HOSTING.md](docs/GCP-HOSTING.md) |
| Private single-owner mode + 24/7 soak stack | ✅ `OWNER_EMAIL` + `DEV_AUTH_CODE` allowlist, private demo/reports/runs, internal demo target + demo-only loopback egress, 7-day soak harness, online backup + restore |
| Docker image + Compose + multi-region probe container | ✅ Non-root `USER node` image built and verified end-to-end |
| Local multi-IP egress | ✅ Validated with `127.0.0.1` + `::1` (2 unique IPs, honestly reported); arbitrary IPv6 `/64`, owned IPv4 pools and BYOP are implemented |
| 40-VM Crowd fleet (Google Cloud Spot VMs & Vultr) | ✅ `infra/gcp-crowd.mjs` (40 GCE Spot VMs across US/EU/APAC) & `infra/vultr-crowd.mjs` implemented + dry-run verified |
| DeepSeek/LLM-generated report prose | ❌ Deterministic diagnostics + copy-paste fix prompts only (no LLM dependency) |
| Billing / Launch Pack checkout | ❌ Pricing page and plans/quotas implemented; payment provider is a TODO |
| MCP server / community probes / scheduled alerts | ❌ Roadmap |

See [E2E-VERIFICATION.md](E2E-VERIFICATION.md) for exact evidence, commands, screenshots, and known limitations.

---

## CLI reference

```
loadparty test <url> [options]
  --profile launch|scale|crowd   default: launch
  --visitors <n>                 default: 40 (launch/crowd), 200 (scale)
  --hold <seconds>               default: 120 launch, 60 crowd, 180 scale
  --ramp <seconds>               default: 30 launch/crowd, 60 scale
  --mobile-share <0–1>           default: 0.3
  --ip-mode auto|probe|ipv6|crowd|byop
  --egress-sources <csv>         local: owned pool / loopback sources
  --proxy <url>                  local BYOP (repeatable)
  --regions <csv>                hosted: eu,us
  --local                        force local mode
  --api-url <url> / --api-key <key>
  --out <dir>                    write report.html + report.json
  --json                         machine-readable output
  --open                         open the report
  --i-own-this-site              confirm authorization (required locally)
  --no-wait                      hosted: queue and exit
  --abort-error-rate <0–1>       local: override auto-abort error threshold
  --abort-p95 <ms>               local: override auto-abort p95 TTFB threshold
  --budget-p95-ttfb <ms>
  --budget-lcp-mobile <ms>
  --budget-error-rate <pct>
  --fail-on-caveats
loadparty report <runId>         download hosted report
loadparty probe                  run a remote probe
loadparty serve                  start control plane + embedded probe
```

API reference: [docs/API.md](docs/API.md).

---

## Development & tests

```bash
pnpm install
pnpm exec playwright install chromium
pnpm run typecheck
pnpm run test                # 67 unit + engine + report + integration tests (local targets only)
pnpm run test:private        # private single-owner mode: allowlist, demo/report gating, 2-IP internal demo
pnpm run build
pnpm run test:e2e            # 25 browser E2E checks: landing, demo, login, verify, live run, report, tokens, pricing
pnpm run test:integrations   # 13 checks: remote probe + GitHub Action pass/fail + hosted CLI
pnpm run test:load           # 40 real browsers locally (needs a 16 GB box for representative timings)
pnpm demo                    # 24-visitor demo report against the built-in fragile site
```

- Unit: profiles/limits, percentiles, report aggregation/verdict/findings, SSRF guard, domain verification, sessions/API tokens/OAuth URL.
- Integration: public demo -> report; auth + domain verification -> launch test; quota + plan switch; fake remote probe protocol (complete/abort/fail); API token auth; visibility/delete.
- Private 24/7 stack: [docs/PRIVATE-24X7.md](docs/PRIVATE-24X7.md) (`deploy/private/` — Tailscale-only access, single-owner mode, 7-day soak harness, backups).
- Browser E2E: Playwright against the built app (desktop + mobile, screenshots saved under `tests/e2e/artifacts/` and `docs/screenshots/`).
- Integrations: separate remote-probe process + GitHub Action (pass and budget-failure paths) + hosted CLI.
- CI runs typecheck, tests, build, E2E, and a Docker build. Full results and known gaps: [E2E-VERIFICATION.md](E2E-VERIFICATION.md).

**No third-party sites are load-tested in tests or demos.** Everything runs against the built-in demo site or local fixtures. The 40-visitor local smoke test is opt-in (`pnpm test:load`).

---

## Repository layout

```
src/core/      types, profiles/plans, stats, report aggregation, diagnoses/verdicts, formatting
src/engine/    Playwright visitor runner, egress proxy/IP allocation, HTTP record/replay, abort logic
src/probe/     probe agent client + one-shot worker
src/server/    Hono API, SQLite, auth, verification, SSRF guard, scheduler, demo target
src/report/    server-rendered report HTML + SVG chart (shared by hosted + CLI)
src/cli/       loadparty CLI (local + hosted)
web/           React + Vite landing, dashboard, live run, pricing
public/demo/   built-in deliberately fragile demo site
action/        GitHub Action
infra/         Vultr Crowd fleet helper, deployment notes
tests/         unit, integration, engine, report, e2e (browser + 40-visitor smoke)
docs/          API, self-hosting, methodology, screenshots
```

Design blueprint & research (the thinking behind the product, cost model, launch playbook): [`docs/design/`](docs/design/README.md).

## Roadmap

- Billing: Launch Pack one-time Crowd run + Founder subscription (Stripe/Polar).
- MCP server so Cursor/Claude Code can run a test and read the report.
- More regions + guided Cloudflare/Vercel/Netlify onboarding; OAuth deployment verification for preview URLs.
- Scheduled checks, history/trends, alerts, before/after comparisons, CI budgets.
- Owned IPv4 pool + integrated ephemeral Crowd fleet provisioning.
- Community/BYOP probes for real residential networks (with target verification + operator veto).

## License

[Apache-2.0](LICENSE). Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Security & abuse: [SECURITY.md](SECURITY.md).
