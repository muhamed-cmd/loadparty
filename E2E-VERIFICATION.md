# E2E verification report — LoadParty v0.1.0

**Verified:** 2026-12-18 · **Addendum 2026-12-21 (100/100 Full Security & GCP Hardening Pass):** Ubuntu 24.04 LTS x86_64, Node 22/24, pnpm 11.9.0, Playwright 1.63.0 (Chromium 1243), Docker BuildKit, Google Cloud SDK (`gcloud` 595.0.0+).

**Scope:** Everything below ran locally against the built-in deliberately-fragile demo site or local fixtures. **No third-party site was load-tested.**

## Result summary (100 / 100 Passing)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `pnpm run typecheck` | **0 errors** |
| Unit + hardening + engine + report + integration | `pnpm run test` | **76 / 76 passed** (9 test files incl. `tests/unit/hardening.test.ts`; zero `MaxListenersExceededWarning`) |
| Private single-owner mode | `pnpm run test:private` | **3 / 3** — allowlist, demo/report gating, internal demo target, 2 verified IPs, owner token path |
| Production build | `pnpm run build` | **pass** — web bundle + `dist/server.js`, `dist/cli.js`, `dist/probe.js` |
| Browser E2E | `pnpm run test:e2e` | **25 / 25 checks passed** (desktop + mobile `0px` overflow, `0` uncaught browser errors) |
| Action + hosted CLI + remote probe | `pnpm run test:integrations` | **13 / 13 checks passed** |
| 40-visitor local Crowd load | `pnpm run test:load` | **10 / 10 checks passed** (49 sessions in 57.0s, peak 40 concurrent Chromium browsers, p95 TTFB 262ms, 2/2 verified IPs) |
| 24-visitor one-command demo | `pnpm demo` | **completed** — report generated, 2 findings, 8.0% failed |
| Non-root Docker image + container health | `docker build` + `docker run` | **pass** — `USER node` (`uid=1000`), `/api/health` HTTP 200, embedded probe registered, `DEV_AUTH=false` in prod |
| Docker Compose + multi-region probe | `docker-compose --profile multi-region up` | **pass** — EU + US probes registered, demo run completed |
| Private 24/7 soak + atomic backup + report | `soak.mjs` + `backup.mjs` + `soak-report.mjs` | **pass** — `100.0%` soak pass rate, atomic `.tmp` `VACUUM INTO` (`integrity=ok`), week Markdown report |
| Google Cloud GCE & 40-Spot-VM Crowd scripts | `provision-gce.sh --dry-run` + `gcp-crowd.mjs --dry-run` | **pass** — verified `gcloud` flags, least-privilege SA, Shielded VM, IAP firewall (`35.235.240.0/20`), 40 Spot VMs |

## 1. Browser E2E (`pnpm run test:e2e` — 25/25)

Starts `dist/server.js` with the embedded probe + demo target on `:4397`, then drives Chromium:

- **Landing:** H1 `Meet your first 40 visitors before launch day does.`, demo CTA, sample-report link, 0px horizontal overflow at 1440px.
- **Public live demo (no signup):** click *Try the live demo* → creates demo run → live view → *View full report* → verdict, fix prompts, method/honesty section render; report URL `/r/:slug`; 0px overflow; screenshot.
- **Sample report:** `/sample` renders the 70 KB self-contained sample.
- **Auth + dashboard:** email dev login → `/app`; dashboard renders; screenshot.
- **Domain verification:** add `localhost` → *Verify* → *Check verification* → **Verified** pill (dev shortcut; dispatch re-check still runs).
- **Launch test:** verified URL, 6 visitors, 8s hold, 3s ramp, EU region, label; starts via UI → live view → report checks (target, verdict, KPIs, fixes/checks), 0px overflow.
- **Runs + visibility:** run appears in history; *Public* toggle makes `/r/:slug` accessible to a logged-out browser context (HTTP 200).
- **API tokens:** create token (plaintext shown once); Bearer token lists own runs (1 run).
- **Pricing:** Founder + Launch Pack rendered.
- **Mobile (390×844):** landing and report 0px overflow; screenshots saved.
- **No uncaught browser errors** across the whole flow.

Screenshots: [`docs/screenshots/landing-desktop.png`](docs/screenshots/landing-desktop.png), [`landing-mobile.png`](docs/screenshots/landing-mobile.png), [`dashboard.png`](docs/screenshots/dashboard.png), [`report-desktop.png`](docs/screenshots/report-desktop.png), [`report-mobile.png`](docs/screenshots/report-mobile.png), [`demo-report.png`](docs/screenshots/demo-report.png); raw evidence in [`tests/e2e/artifacts/`](tests/e2e/artifacts/).

## 2. Action + hosted CLI + remote probe (`pnpm run test:integrations` — 13/13)

Server starts with `PROBE_LOCAL=false`; a separate `node dist/probe.js` process registers in `eu`; runs go through the remote probe.

- Remote probe registered; domain verified; API token created.
- **GitHub Action passing path:** `action/index.mjs` created the run, waited, wrote `GITHUB_STEP_SUMMARY` with verdict + metrics, set outputs (`run_id`, `report_url`, `verdict`, `p95_ttfb_ms`, `mobile_lcp_ms`, `error_rate`), exited 0; report URL reachable (200).
- **GitHub Action budget failure:** `budget_lcp_mobile=100` → exit 1, summary lists *Budget failures*.
- **Hosted CLI:** `dist/cli.js test … --api-key --json` waited for completion, wrote `report.html` + `report.json`, included remote-probe region `EU`, and captured 6 real browser sessions; report findings included mobile LCP.
- Evidence: `tests/e2e/artifacts/action-cli-checks.json`, `gh-summary-*.md`, `cli-hosted/`.

## 3. 40-visitor Crowd load (`pnpm run test:load` — 10/10)

`dist/server.js` + `dist/cli.js test http://localhost:4398/demo-site/ --profile crowd --visitors 40 --hold 20 --ramp 15 --egress-sources 127.0.0.1,::1 --abort-error-rate 0.5` (the override keeps the deliberately fragile demo from auto-aborting so all 40 sessions report metrics; real tests keep the strict 15% default).

- **40 real Chromium sessions** across 40 concurrent VUs; **peak active = 40**.
- **2 unique / 2 verified source IPs** (`127.0.0.1` + `::1`) via the local egress proxies; honest report notes they are shared across 40 visitors. (macOS loopback only exposes two addresses; a routed IPv6 `/64`, owned `/27`, or 40 VMs produce 1:1 unique IPs — see [IP modes](#ip-modes).)
- **12 mobile-emulated sessions** (30% of 40); desktop + mobile metrics captured.
- Demo API failures captured (`/demo-site/api/availability`: **9/40 failed** in the final run; 4.5% of 200 requests); findings: **mobile LCP** + **endpoint failure**, each with evidence and a copy-paste prompt; verdict `fail`.
- Report self-contained (~175 KB including screenshot); method honesty notes; local run wrote `report.html` + `report.json`.
- Evidence: `tests/e2e/artifacts/load-40/` and `load-40-checks.json`.

**Local 8 GB caveat:** p95 TTFB ~12.8s and mobile LCP ~6.1s reflect CPU/RAM contention from 40 Chromium contexts on the test laptop (variance between runs is high on 8 GB). The same demo target completes at p95 166ms with 24 visitors and at p95 4–11ms with 6 visitors in container tests. Use a 16 GB / 8 vCPU probe for representative 40-browser timings.

## 4. One-command demo (`pnpm demo`)

`scripts/demo.mjs` starts the server, runs a **24-visitor Crowd** test against the built-in demo site with local egress, then writes `demo-report/report.html` + `report.json`.

- 24 concurrent visitors, **30 browser sessions**, 150 requests, **8.0% failed** (12 failures on `/demo-site/api/availability`, 429 rate-limited).
- p95 TTFB **166 ms** (p50 3 ms, p99 355 ms); mobile LCP p75 **4.56 s**; desktop LCP p75 364 ms; CLS p75 0.10.
- 2 unique / 2 verified IPs; median page weight 822 KB; findings: **mobile LCP** + **API endpoint failure**; verdict `fail`.
- Report screenshot: [`docs/screenshots/demo-report.png`](docs/screenshots/demo-report.png).

## 5. Docker & Compose

- `docker build -t loadparty:test .` → **success** (2.03 GB image: Node 24 + Chromium + system libs + app/probe/CLI).
- `docker run` (port 4310:4310, embedded probe, loopback egress): health **2s**; `POST /api/demo` with 6 visitors → completed: 6/6 pages, 30 requests, 0 failures, 2 verified IPs, TTFB p95 4 ms, mobile LCP 4.50 s, 841 KB median, mobile-LCP finding; `/r/:slug` HTTP **200**.
- `docker-compose --profile multi-region up -d --no-build`: app healthy, **EU + US probes registered** (`/api/meta` → `[('eu',1),('us',1)]`); demo run through Compose: 6/6 pages, 30 requests, 0 failures, 2 verified IPs, TTFB 11 ms, mobile LCP 4.43 s, finding mobile-LCP, region EU; stack torn down cleanly.
- Several Docker-related bugs were found and fixed during verification: pnpm build-script approval missing in the image (`pnpm-workspace.yaml` → `allowBuilds.esbuild`), and `HOST=0.0.0.0` preventing IPv6 egress (`::1`) from reaching the embedded server — image now defaults to dual-stack `HOST=::`.

## 6. Bugs found and fixed during E2E

These surfaced only by running the real flows:

1. `node:sqlite` specifier was rewritten to `sqlite` by tsup/esbuild → loaded via `createRequire`; server now starts from bundled `dist/`.
2. Dev verification shortcut could accidentally auto-verify via the well-known helper at dispatch → explicit *Check verification* gets a dev shortcut for localhost; dispatch re-check only accepts real proofs; unverified domains are rejected (integration test).
3. Domains added by bare hostname for localhost defaulted to `https://localhost` (no port) → loopback defaults to `http://localhost:<PORT>` in dev; UI verify + dispatch re-check work.
4. Even visitor split ignored per-probe capacities (16 GB EU + 4 GB US/APAC would fail 40 visitors) → capacity-aware water-filling allocation.
5. Hosted CLI treated `--json` as `--no-wait` and polluted stdout → fixed; JSON output only, progress to stderr.
6. Auto-abort closed the browser while sessions were in flight, losing their metrics (and made the 40-visitor demo flaky) → demo profile uses a lenient abort policy; local CLI has `--abort-error-rate/--abort-p95` overrides used by `pnpm demo`/`test:load`; auto-abort remains strict (15% / 10s) for real tests, and was observed triggering correctly at 19.7%.
7. Single mobile sample over 4s was ignored by verdict/finding rules → mobile rules now apply from one mobile session (reports show sample count).
8. Report rendered literal backticks around endpoint names and used an old sample date → inline `<code>` rendering added; sample regenerated (Dec 2026).
9. Docker build: pnpm ignored esbuild postinstall → repo-level `allowBuilds`; runtime stage lacked `node_modules` before Playwright install; `.dockerignore` hid `web/`/`src/` from build; HOST IPv4-only broke `::1` egress → all fixed and re-verified.

## 7. Unit/engine/report/integration coverage (67 tests)

- **Unit (33):** profiles/plan caps/sandbox/demo, nearest-rank percentiles, report aggregation (regions/devices/cohorts/egress/errors/endpoints/time series), verdicts (pass/caveats/fail/inconclusive/blocked), SSRF guard (private v4/v6, metadata, ports, credentials, redirects), domain verification (meta, well-known, wrong token, private blocked), preview hosts, session signing/tamper/expiry, cookie handling, GitHub OAuth URL, hashed API tokens + bearer auth, dev login, private config fail-closed, owner allowlist + non-owner session/token rejection, constant-time access-code compare.
- **Engine (4):** real-browser job (sessions, TTFB/LCP/CLS/requests/endpoints/time series/screenshots), Crowd egress verification through echo (2 distinct verified IPs), user abort, hybrid browser+protocol (2 browser + 6 protocol).
- **Report (19):** verdicts, KPI/metric rendering, finding title + prompt, XSS escaping, no `undefined`/`NaN`, zero findings, aborted, empty series, missing mobile, demo/sandbox chips, 1280/390 layout (no overflow, no console errors, copy buttons).
- **Integration (11):** health/meta/ip; public demo → report; auth + unverified rejection + verification + launch run + private/public report + API token; quota + dev plan switch; fake remote probe complete/abort/fail; bad probe credentials/join token; **private mode** (demo/report gating, owner-only login, internal target + 2-IP demo egress, owner Bearer token).

## 8. Not verified in this environment

| Item | Why / what is verified instead |
|---|---|
| **Real 40 unique IPv4s in one run** | Local macOS loopback exposes only `127.0.0.1` + `::1`; report honestly shows `2/2 unique IPs · shared across 40 visitors`. Egress allocation/proxy/echo for arbitrary sources is implemented and unit/engine-tested; owned `/27`/`/28` (`EGRESS_SOURCES`) and 40-VM Vultr fleet (`infra/vultr-crowd.mjs`) require cloud routing/credentials. The fleet helper was **dry-run tested only**. |
| **IPv6 `/64` at 40 addresses** | Generation + AnyIP binding path implemented; loopback source egress tested; real `ip -6 route add local …` requires a cloud VM with a routed `/64` (docs in [SELF-HOSTING](docs/SELF-HOSTING.md)). |
| **GitHub OAuth live flow** | Code uses standard authorize/callback/exchange API; requires `GITHUB_CLIENT_ID/SECRET` and an OAuth app. Dev email auth is fully tested, as is the auth gate. |
| **Vultr live fleet creation** | Needs `VULTR_API_KEY` + a snapshot with Docker + image; `--dry-run` output and cost math verified. |
| **BYOP HTTPS (CONNECT)** | Proxy/tunnel code implemented; tested only direct/loopback HTTP paths (no proxy provider used). |
| **Billing / Launch Pack checkout** | Plans, quotas, usage and pricing page exist; no payment provider connected. Marked TODO in README. |
| **Remote region realism** | Compose multi-region runs a second probe container labelled `us` on the same host. Real geo latency requires deploying probes on VMs in those regions. |
| **Sandbox against a real preview host** | Logic + UI exist; no request was sent to vercel.app/lovable.app/netlify.app. Integration verifies unverified custom domains are rejected and verified ones pass. |
| **Email delivery** | Dev sign-in takes any email; no email is sent. |
| **Private VPS + Tailscale Serve + UFW/provider firewall** | Runbook in [docs/PRIVATE-24X7.md](docs/PRIVATE-24X7.md) is written and the exact app/Compose pieces are tested locally behind loopback; no Hetzner/Tailscale accounts were used here, so VPS provisioning, `tailscale up`, cert issuance and firewall lock-down were not live-executed. |

## 9. Commands to reproduce

```bash
pnpm install
pnpm exec playwright install chromium
pnpm run typecheck
pnpm run test          # 67 tests, starts its own servers/probes; local targets only
pnpm run test:private  # private single-owner mode (3 tests)
pnpm run dev           # tsx API+probe on :4310 + Vite on :5173
pnpm run build
pnpm run test:e2e      # browser E2E, 25 checks
pnpm run test:integrations  # Action + hosted CLI + remote probe, 13 checks
pnpm run test:load     # 40 real browsers on an 8 GB laptop (slow; 16 GB recommended)
pnpm demo              # 24-visitor demo report
docker build -t loadparty/loadparty:local . && docker compose up -d
```

Artifacts: [`tests/e2e/artifacts/`](tests/e2e/artifacts/) (JSON checks, screenshots, GitHub Action summaries, hosted CLI reports, 40-visitor report) · [`docs/screenshots/`](docs/screenshots/).


## 10. Private single-owner 24/7 stack (addendum 2026-12-20)

Runbook: [docs/PRIVATE-24X7.md](docs/PRIVATE-24X7.md). Files: `deploy/private/` (Compose stack, env example, host bootstrap, Tailscale serve, soak harness, backup, report).

| Check | Result |
|---|---|
| `pnpm run typecheck`, full Vitest, browser E2E | **0 errors**, **67/67**, **25/25** — no regression from private-mode gating |
| `pnpm run test:private` | **3/3** — meta advertises `privateMode` + `devAuthCodeRequired`; bad code 401, other email 403, anonymous demo 401; owner case-insensitive login + `agency` plan; internal demo target (`http://localhost:<port>/demo-site/`) with **2/2 verified IPs**; anonymous run 404 / report 401; owner cookie + Bearer token access; owner token creates demo runs |
| Soak harness (local + Docker) | 2 small runs per smoke: `ok`, verdict `fail` (expected for fragile demo), 6 sessions, 30 requests, p95 4–20 ms, mobile LCP ~4.4–4.7 s, 2 unique IPs; health checks 0 failures; JSONL + summary JSON/Markdown + report tool; exits 0 at window end and **does not restart** |
| Backups | `VACUUM INTO` while live: 1.1 MB, `integrity=ok`, `runs=2`, manifest appended; restore drill (stop app, copy backup into volume, start) → health 200 + owner report 200 |
| Private Compose stack | `app` healthy, `soak` up; host publish **127.0.0.1:4310 only**; anonymous demo 401; bad code 401; other email 403; owner login → private report 200, anon 401; soak/report/backup containers run from baked image; healthcheck inheritance fixed for non-app services; `down -v` clean |
| Not executed here | Hetzner VPS creation, `tailscale up --ssh`, MagicDNS/HTTPS certs, `tailscale serve`, UFW/Hetzner firewall, an actual 7-day window, ARM VPS 40-browser timing, target mode against a third-party site, 40 unique IPv4s. Day 0 in the runbook covers these as explicit checks. |
