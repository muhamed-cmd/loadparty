# Private 24/7 LoadParty for one person, for one week

**Goal:** a LoadParty instance only **you** can reach, running continuously for **7 days**, exercising its own full pipeline 24/7 (browser → probe → report) while you also test manually. No public signup, no public surface, no business features.

> **Running on Google Cloud?** Use **[GCP-HOSTING.md](GCP-HOSTING.md)** (`deploy/gcp/provision-gce.sh`) instead of Hetzner + Tailscale: it provisions a Shielded Ubuntu 24.04 GCE VM (`e2-standard-4`, 16 GB RAM) behind **Google Cloud Identity-Aware Proxy (IAP)** TCP forwarding (zero public web ports, no Tailscale account needed), reuses the exact same `PRIVATE_MODE=true` single-owner gating, 7-day `soak.mjs` harness, and atomic `backup.mjs` snapshots, and supports `infra/gcp-crowd.mjs` for 40 Spot VMs.

**Chosen generic-VPS design:** one **16 GB / 8 vCPU Linux VM** (e.g. GCE `e2-standard-4` or Hetzner CAX31) running **Docker Compose** (app + embedded probe + soak + backup profile), reachable **privately** (via GCP IAP tunnel or Tailscale `tailscale serve`), with app-level single-owner gating (`OWNER_EMAIL` + `DEV_AUTH_CODE`), a 7-day soak harness, daily SQLite backups, and restart/health/log rotation.

> **What was verified locally vs. what needs your cloud account:** the private mode, internal demo target, 2-IP demo egress, Docker image, compose stack, soak harness, backup and restore are verified (see [§10](#10-what-was-verified-locally)). Provisioning the cloud VM needs your Google Cloud (see [GCP-HOSTING.md](GCP-HOSTING.md)) or VPS + Tailscale account.

---

## 1. Technical analysis — why this shape

Requirements: (1) only you can access it; (2) runs unattended 24/7 for a week; (3) needs long-running Node + SQLite + real Chromium; (4) you also want to test it interactively; (5) low cost, low ops burden, minimal moving parts.

| Option | Verdict for this job | Why |
|---|---|---|
| **Netlify / Vercel / Cloudflare Pages** | ❌ | Static only. Functions cap at 60 s sync / 15 min background, no persistent disk, no Chromium, shared egress, AUP issues. Fine for a marketing page later. |
| **Your Mac (8 GB, laptop)** | ❌ | Sleeps/roams; 8 GB cannot run 40-browser tests reliably; no reliable public/private HTTPS; a week unattended is not realistic. |
| **Managed container PaaS (Fly/Railway/Render)** | ⚠️ not first choice | Control plane works, but a 16 GB managed browser probe costs ~$100–264/mo and egress IPs are shared; SQLite wants one pinned machine. Good later for a control plane if you hate Linux. |
| **One 16 GB VPS + Tailscale + Docker Compose** | ✅ **chosen** | Cheapest (≈€5–7/week), every feature works, no public ports, reproducible, trivially destroyed after the week. |
| **Split control plane + probe VMs + Crowd fleet** | later | Best for a real public launch / 3 regions / 40 unique IPv4s, ~$52–94/mo. For a solo 7-day test it adds cost and moving parts without changing what you validate. |

Key trade-off accepted: a single box gives **one probe IP** for real targets and **two loopback IPs** (`127.0.0.1` + `::1`) for the built-in demo; the mock demo shows 2/2 verified IPs. **40 unique IPv4s requires the Vultr 40-VM fleet** (~$0.56/hr, snapshot needed) or an owned `/27` routed to the VPS — not needed to validate the tool for a week. Real 40-browser tests from this box still run 40 concurrent real Chromium visitors.

### Architecture

```
 your laptop / phone                    Hetzner CAX31 (16 GB / 8 vCPU, Ubuntu 24.04)
 ┌────────────────────┐                ┌────────────────────────────────────────────────────────┐
 │ Tailscale client   │  WireGuard     │ tailscaled + tailscale serve (HTTPS, tailnet only)    │
 │ https://loadparty. │◄──────────────►│      │  :443  → http://127.0.0.1:4310                  │
 │ <tailnet>.ts.net   │  (no public    │      ▼                                                 │
 └────────────────────┘   ports)       │ docker compose (deploy/private/docker-compose.private.yml)
                                       │  ┌──────────────────────────┐   ┌────────────────────┐  │
                                       │  │ app  (127.0.0.1:4310)    │◄──│ soak (7-day harness│  │
                                       │  │ Hono + SQLite + embedded │   │ health + small/med/│  │
                                       │  │ probe + Chromium         │   │ heavy demo runs)   │  │
                                       │  └───────────┬──────────────┘   └─────────┬──────────┘  │
                                       │              │ /data (SQLite WAL)         │ soak-data/  │
                                       │  ┌───────────▼──────────────┐             │ JSONL+md    │
                                       │  │ backup profile (cron)    │             │             │
                                       │  │ VACUUM INTO → backups/   │             │             │
                                       │  └──────────────────────────┘             │             │
                                       │  demo target: http://localhost:4310/demo-site/ (loopback)│
                                       │  UFW: default deny inbound; allow tailscale0 + UDP 41641 │
                                       └────────────────────────────────────────────────────────┘
```

Only **127.0.0.1:4310** is published on the host; Tailscale Serve terminates TLS and publishes it to your tailnet only. There is **no public TCP port** (no 22/80/443/4310). The soak container lives on the private Docker network and reaches `http://app:4310` internally.

### Why a week of soak runs looks like this

- **Health check every 60 s** (HTTP `/api/health`) + optional heartbeat to healthchecks.io (detects a dead box).
- **Small run every 20 min** — 6 browsers, 8 s hold, 2 s ramp → 504 runs/week. Validates the full pipeline many times a day.
- **Medium run every 4 h** — 24 browsers, 12 s hold, 6 s ramp → 42 runs/week.
- **Heavy run every 24 h** — 40 browsers, 20 s hold, 10 s ramp → 7 runs/week.
- Total ≈ **553 runs / ≈ 4,300 browser sessions / ≈ 10,000 health checks** per week, all against the built-in demo target by default. Demo runs don't consume your monthly quota.
- **"OK" = the run completed and produced a valid report** with ≥75% of requested sessions and >0 requests. The built-in demo is *designed to fail its verdict* (mobile LCP + rate-limited API); a `fail` verdict is expected and recorded, not a soak failure. Harness/API/timeout/missing-report errors alert and count as failures.
- **Target mode:** set `SOAK_MODE=target` + `SOAK_TARGET_URL=https://your-site` to run the same schedule against your own domain (must be added + verified first). Heavy 40-browser runs once a day are real traffic — start with `SOAK_HEAVY_ENABLED=false` or a longer interval if your site is production. Quota is set by `OWNER_PLAN=agency` (1000 tests/mo) and is enough for the schedule.

---

## 2. What "only me" means here (defence in depth)

| Layer | Control |
|---|---|
| **Network perimeter** | No public TCP ports. Docker binds `127.0.0.1:4310` only. UFW default deny inbound + allow `tailscale0` + UDP 41641. Provider firewall: no inbound rules (UDP 41641 optional for direct WireGuard). SSH only via Tailscale (`tailscale up --ssh`); no public port 22. **Never** run `tailscale funnel` (that is public); `tailscale serve` is tailnet-only. |
| **Identity** | Tailscale tailnet: only your devices (keep the tailnet personal; if it has other members, restrict via ACL/tag). |
| **App accounts** | `PRIVATE_MODE=true` + `OWNER_EMAIL`: only that email can sign in. Dev login also requires `DEV_AUTH_CODE` (required when private + dev auth; server refuses to boot without it). Login is case-insensitive on email; non-owner → 403; wrong/missing code → 401. GitHub OAuth (optional) only accepts a verified email equal to `OWNER_EMAIL`. |
| **Existing data** | `resolveAuth` rejects non-owner sessions **and** API tokens even if a DB from a public instance is reused. |
| **Private data** | Demo route requires the owner (`POST /api/demo` → 401 `PRIVATE_INSTANCE` anonymous). `/api/runs/:id`, `/api/runs/:id/report` and `/r/:slug` require the owner for **all** runs (even demo/public ones) when private. Reports send `Cache-Control: no-store`. |
| **Public-but-harmless on the tailnet** | `/api/health`, `/api/meta`, `/api/ip`, `/api/auth/*`, `/api/probes/*` (join token/credentials required), `/demo-site/*`, `/sample`, static landing assets. These are reachable only from your tailnet. |
| **Secrets** | `DEV_AUTH_CODE`, `PROBE_JOIN_TOKEN`, `SESSION_SECRET` random (`openssl rand -hex 24`); `.env` is gitignored, mode `600`; cookies are `HttpOnly; Secure; SameSite=Lax` (HTTPS via Tailscale); `ALLOW_PRIVATE_TARGETS=false` for real targets; `TRUST_PROXY=false` (no X-Forwarded-For spoofing); dev demo uses a separate `DEMO_EGRESS_SOURCES` override so loopback IPs never leak into real-target runs. |
| **Host** | Ubuntu security updates; key-only SSH via Tailscale; no password auth; 4 GB swap; Docker log rotation; 4 GB swap; unattended upgrades (no auto-reboot). |

**Not covered:** someone with access to your Tailscale account, your Hetzner console, or the VPS root can get in — protect those with 2FA. `DEV_AUTH_CODE` is a shared secret, not a per-user password; keep it long and rotate if leaked. If your tailnet has other members, add an ACL so only your user can reach `tag:loadparty` (or use a dedicated personal tailnet). `/sample` is the static sample report and contains fictional data only.

---

## 3. Cost for the week (list prices checked Dec 2026)

| Item | Choice | Cost |
|---|---|---|
| VPS | Hetzner **CAX31** (8 vCPU / 16 GB / 160 GB NVMe, arm64, EU) | **€21.49/mo** cap, billed hourly; delete after 7 days ≈ **€5.4** |
| VPS x86 fallback | Hetzner **CPX42** (8 vCPU / 16 GB / 320 GB, x86) | ≈ €25.49/mo → ≈ **€6.4**/week |
| VPS provider backups (optional) | Hetzner backup +20% | ≈ **€1**/week |
| Domain | Not needed — Tailscale MagicDNS HTTPS URL | €0 |
| TLS | Tailscale Serve certificate | €0 |
| Alerts/heartbeat (optional) | ntfy.sh + healthchecks.io free tiers | €0 |
| 40 unique IPv4s (optional, launch day only) | Vultr 40 × 2 GB fleet (`infra/vultr-crowd.mjs`) | ≈ **$0.56/hr** |
| **Total for a solo week** | | **≈ €6–8** (≈ €22–27 if you keep the month) |

Cheaper 8 GB CAX21 (~€10.99/mo) works for demo/medium runs and a 40-browser run only if you accept OOM risk; **16 GB / 8 vCPU is the recommendation** and what the heavy daily 40-browser run assumes. Stock varies by region: if CAX31 is unavailable, take CPX42 (x86) — the Dockerfile builds on the box for either arch. No GPU, no bare metal.

Region note: this is an **EU probe**. Demo runs and tool validation don't care. If your site's users are in the US, results are "from our EU probe"; add a US probe later (`docs/SELF-HOSTING.md`) or use a US VPS (~$20+/week) for the week.

---

## 4. Day 0 — provision and deploy (~30–45 min)

### 4.1 Create the VPS

1. Hetzner Cloud → new server: **CAX31 (8 vCPU / 16 GB, arm64)**, location **Falkenstein** or **Helsinki**, image **Ubuntu 24.04**, add your SSH key, hostname `loadparty`.
2. Firewall: keep **TCP 22 open only for the bootstrap** (or use the Hetzner web console). Do **not** open 80/443/4310. You will close 22 once Tailscale SSH works (§4.4). Optional: enable Hetzner backups (+20%).
3. Note the public IPv4 for initial SSH only.

### 4.2 Bootstrap the host

From your laptop, copy the repo (exclude local state):

```bash
cd /path/to/loadparty
rsync -az --exclude node_modules --exclude dist --exclude .git \
  --exclude 'deploy/private/.env' --exclude 'deploy/private/soak-data' --exclude 'deploy/private/backups' \
  ./ root@<PUBLIC_IP>:/opt/loadparty/
```

On the server (initial SSH over public IP; key-only):

```bash
cd /opt/loadparty
sudo bash deploy/private/setup-host.sh
```

This installs Docker, Tailscale, UFW, unattended security updates, 4 GB swap, sysctl tweaks and `/opt/loadparty/{deploy/private/soak-data,deploy/private/backups}`.

### 4.3 Join Tailscale and publish privately

On the server:

```bash
sudo tailscale up --ssh --hostname=loadparty
```

Open the printed login URL in your browser and approve. In the Tailscale admin console → **DNS**: enable **MagicDNS** and **HTTPS Certificates** (Serve needs both).

From your laptop (Tailscale installed), verify private SSH:

```bash
tailscale ssh root@loadparty      # should open a shell; no public port 22 needed
```

On the server, find the private URL and put it in `.env`:

```bash
cd /opt/loadparty
cp deploy/private/.env.private.example deploy/private/.env
chmod 600 deploy/private/.env
openssl rand -hex 24   # run twice: DEV_AUTH_CODE and PROBE_JOIN_TOKEN; optionally SESSION_SECRET
# get the exact URL for PUBLIC_URL:
tailscale status --json | python3 -c 'import sys,json; print("https://"+json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'
```

Edit `deploy/private/.env`:

| Variable | Value |
|---|---|
| `OWNER_EMAIL` | **your email** — the only account allowed |
| `DEV_AUTH_CODE` | long random secret you will type on the login page |
| `PROBE_JOIN_TOKEN` | long random secret (probes only; not used by you) |
| `PUBLIC_URL` | `https://loadparty.<your-tailnet>.ts.net` from the command above |
| `SOAK_*` | defaults are fine (demo, 7 days, 6/24/40 schedule); optionally set `SOAK_ALERT_URL`, `SOAK_HEARTBEAT_URL` |
| `GITHUB_CLIENT_ID/SECRET` | optional; if used, callback is `${PUBLIC_URL}/api/auth/github/callback` and the GitHub account's verified email must equal `OWNER_EMAIL` |

Start the stack:

```bash
cd /opt/loadparty
docker compose -f deploy/private/docker-compose.private.yml up -d --build
```

First build compiles the app and installs Chromium (~3–6 min). Then publish to your tailnet:

```bash
sudo bash deploy/private/tailscale-serve.sh
```

Open the printed `https://loadparty.<tailnet>.ts.net` on your laptop/phone **with Tailscale connected**. You should see the landing page; **Try the live demo** becomes **Sign in for the live demo**; sign in with `OWNER_EMAIL` + `DEV_AUTH_CODE`. In `/app` you should be on the **Agency** plan (owner plan), one EU probe online.

### 4.4 Lock the firewall (after Tailscale SSH is confirmed)

Connect over **Tailscale SSH** (`tailscale ssh root@loadparty`) — not the public IP — for this step: enabling UFW will drop public SSH by design. Keep a second Tailscale SSH session open until you have verified access.

On the server:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow in on tailscale0
sudo ufw allow 41641/udp        # optional: direct WireGuard; DERP relay works without it
sudo ufw --force enable
sudo ufw status verbose
```

Then remove public SSH from the Hetzner cloud firewall (add/attach a firewall with **no inbound rules**; UDP 41641 optional for direct WireGuard) and verify from a **non-tailnet** network:

```bash
curl -m 5 http://<PUBLIC_IP>:4310/api/health   # must time out
nc -vz -w 3 <PUBLIC_IP> 22                     # must fail; 80/443 must not be open either
```

If you lock yourself out, use the Hetzner console to attach/recover; you can always re-open port 22 temporarily via the cloud firewall. Keep your current Tailscale SSH session open until the new one works.

> **Fallback without Tailscale:** keep port 22 key-only, use `ssh -N -L 4310:127.0.0.1:4310 root@<ip>`, set `PUBLIC_URL=http://localhost:4310`, and bind the Docker port to `127.0.0.1`. You lose phone access and share links; Tailscale is strongly recommended.

### 4.5 Backups + alerts

Daily backups (cron at 04:15 server time; backup files land in `deploy/private/backups/`, last 14 kept):

```bash
(crontab -l 2>/dev/null; echo "15 4 * * * cd /opt/loadparty && docker compose -f deploy/private/docker-compose.private.yml run --rm backup >> /var/log/loadparty-backup.log 2>&1") | sudo crontab -
```

Test one now:

```bash
cd /opt/loadparty
docker compose -f deploy/private/docker-compose.private.yml run --rm backup
ls -lh deploy/private/backups/
```

Optional external monitoring (recommended so a dead VPS can still page you):
- **Alerts:** create a private ntfy topic (`https://ntfy.sh/<random-topic>`), install the ntfy app, set `SOAK_ALERT_URL` in `.env`, restart soak (`docker compose ... up -d soak`). Generic/Slack webhooks accepting `{"text": ...}` also work.
- **Dead-man's switch:** create a healthchecks.io check (5-minute period), set `SOAK_HEARTBEAT_URL` to its ping URL. The soak pings it at most every 5 minutes while healthy.
- Offsite copy: periodically `rsync` `deploy/private/backups/` and `deploy/private/soak-data/` to your laptop (same-host backups do not survive losing the VPS). Hetzner provider backups are another option.

---

## 5. The week, day by day

The soak container starts automatically with the stack and runs for **7 days from first start**, then exits `0` (the app keeps running). `.soak-start` makes it resume the same 7-day window after a crash/reboot; `soak-data/soak.jsonl` appends across restarts. To restart the week fresh, remove `deploy/private/soak-data/*` and `up -d soak`.

| When | What to do / look at |
|---|---|
| **Day 0 (deploy)** | Confirm login (owner + code), wrong-code 401, other-email 403, anonymous `/api/demo` 401 (see §10 commands). Run one manual demo (sign in → landing → Try the live demo). The soak harness fires its first **40-browser** heavy demo run ~20 min after start; for a 40-visitor test against **your own** site, verify the domain first, then Dashboard → New test → 40 visitors. Confirm a report opens and that `/r/:slug` is private (sign out → 401/404). Run a backup + restore drill (§7). Copy `soak-summary.json` as your baseline. |
| **Day 1** | `docker compose ps`, check health, `RestartCount`, `soak-summary.md`; confirm first 24-browser run (at +5 min) and first 40-browser run (at +20 min) completed. If testing your own site: Domains → add + verify (DNS TXT `_loadparty.<host>`, meta tag, or `/.well-known/loadparty.txt`), then run a manual 6-visitor launch test; optionally switch soak to target mode. |
| **Day 2–3** | Review failures/alerts; confirm memory and DB/disk trends; check backup log; run a manual 40-browser test against demo or your site. Do **not** test sites you don't own. |
| **Day 4 (mid-week)** | Read `soak-summary.md` + `soak-report.mjs`; check `docker inspect --format '{{.RestartCount}}' loadparty-private-app-1` = 0; check `docker stats --no-stream`; copy backups + soak data off-box. Optional: controlled `docker compose restart app` to prove recovery (soak retries). |
| **Day 5–6** | Manual exploration: abort a run, test quota/plan UI, share/private toggle (still gated to owner in private mode), API token + hosted CLI (`dist/cli.js test ... --api-url https://... --api-key lp_...` from a tailnet device; the cookie/token path works over HTTPS). |
| **Day 7 (wrap)** | Soak exits at the 7-day mark (check `docker compose ps -a`). Generate the week report (§6), run a final backup, copy `soak-data/`, `backups/` and the report to your laptop. Review acceptance criteria (§8). Then either keep the VPS or `docker compose down -v` + delete the Hetzner server (cost stops). |

---

## 6. Operating commands

```bash
cd /opt/loadparty
DC="docker compose -f deploy/private/docker-compose.private.yml"

$DC ps                                   # app healthy, soak running/exited
$DC logs -f app                          # app logs (JSON, rotated 4×10 MB)
$DC logs -f soak                         # soak line per run + alerts
$DC restart app                          # restart app only
$DC up -d                                # reconcile after editing .env
$DC down                                 # stop stack (keeps data volume + bind dirs)
$DC down -v                              # stop AND delete SQLite volume (soak-data/backups stay)

# Week report (Markdown to stdout; works after soak exited):
$DC run --rm --no-deps --entrypoint node soak \
  /opt/loadparty/private/soak-report.mjs /var/lib/loadparty-soak/soak.jsonl > soak-report.md

# Live state:
cat deploy/private/soak-data/soak-summary.md
docker inspect --format '{{.RestartCount}} {{.State.Health.Status}}' loadparty-private-app-1
```

**Change cadence:** edit `SOAK_*` in `.env` → `$DC up -d soak` (restart recreates the container; the existing 7-day window resumes from `.soak-start`). To change the week length, set `SOAK_DAYS` and remove `soak-data/.soak-start` + `soak.jsonl` for a fresh window.

**Target mode (your own site):**
1. Sign in → **Domains** → add `https://your-site.example` → publish the DNS TXT record `_loadparty.<host>` (or the meta tag / `/.well-known/loadparty.txt`) → **Check verification**.
2. Run one manual 6-visitor test to confirm the target is reachable from the VPS (`ALLOW_PRIVATE_TARGETS=false`; only public http(s), ports 80/443).
3. In `.env`: `SOAK_MODE=target`, `SOAK_TARGET_URL=https://your-site.example`, optionally `SOAK_HEAVY_ENABLED=false` for the first day and `SOAK_DELETE_TARGET_RUNS=true` to keep the DB small → `$DC up -d soak`.
4. Keep the schedule modest; you are sending real browser traffic to a site you own. Demo mode remains available by switching back.

---

## 7. Backup and restore (tested)

Backups use SQLite `VACUUM INTO` while the app is live → consistent snapshot; the script verifies `PRAGMA integrity_check`, records runs count, prunes files older than `BACKUP_KEEP_DAYS` (default 14), and appends to `deploy/private/backups/backups.jsonl`.

**Restore drill** (run once on Day 0; stop soak first if it is running):

```bash
cd /opt/loadparty
DC="docker compose -f deploy/private/docker-compose.private.yml"
BAK=$(ls -t deploy/private/backups/loadparty-*.db | head -1); echo "restoring $BAK"
$DC stop soak app
docker run --rm --entrypoint sh \
  -v loadparty-private_loadparty-data:/data \
  -v "$PWD/deploy/private/backups:/backups:ro" \
  loadparty/loadparty:local -c "rm -f /data/loadparty.db-wal /data/loadparty.db-shm && cp /backups/$(basename "$BAK") /data/loadparty.db"
$DC start app soak
curl -fsS http://127.0.0.1:4310/api/health && echo "  restore OK"
```

Log in again and confirm your old runs/reports are present. Save a pre-restore copy first if you want to keep the current DB (`docker compose cp` / another backup).

**What a backup covers:** SQLite (`users`, `domains`, `runs` reports + raw data, tokens, probes). **Not covered:** `.env` secrets (keep a password-manager copy), `soak-data/` JSONL (bind mount, copy separately), Docker image (rebuildable).

---

## 8. Acceptance criteria for the week

- **Uptime:** 7 days; health checks ≈ 10,000 with 0 (or fully explained) failures; app `RestartCount` 0; soak container exited `0` at the end.
- **Pipeline:** ≥ 99% of the ~553 scheduled runs `ok` (completed + valid report + enough sessions); all failures explained (e.g., manual test conflict after retries, OOM during heavy run).
- **Stability:** no memory leak (available memory trend flat over days); `RestartCount` 0; DB growth roughly linear (≈0.5–1.5 GB for the week; 160 GB disk); backup runs daily with `integrity=ok`; at least one restore verified.
- **Private:** public IP has no reachable TCP ports; only your Tailscale devices can reach the URL; wrong code 401, other email 403, anonymous demo/run/report 401/404; owner can sign in and open reports.
- **Manual:** at least one 40-browser run completed on the VPS with a readable report; one own-site test (if used) verified + completed; abort works; API token + hosted CLI works over Tailscale.
- **Alerts:** test one alert path (e.g., temporarily stop app for >1 min on Day 0 → health alert; restart). Confirm heartbeat is received if configured.

If the heavy 40-browser run causes OOM: disable daily heavy (`SOAK_HEAVY_ENABLED=false`), keep medium/small, and inspect `docker stats`/`dmesg -T | grep -i oom`; confirm the VPS actually has 16 GB (`free -h`) and swap is on.

---

## 9. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Login page says "private instance", owner email + code rejected | Wrong `DEV_AUTH_CODE` (401) or email not equal to `OWNER_EMAIL` (403); check `.env`, `$DC up -d app`; code is whitespace-trimmed; email case-insensitive. |
| `https://…ts.net` unreachable / cert error | Tailscale not connected on device; MagicDNS or HTTPS Certificates not enabled in admin console DNS page; run `sudo tailscale serve status`; re-run `tailscale-serve.sh`. |
| 502 from Tailscale Serve | App not healthy: `$DC ps`, `$DC logs app`; port mapping must stay `127.0.0.1:4310:4310`; `PUBLIC_URL` must use https. |
| Soak logs "cannot authenticate" | `OWNER_EMAIL`/`DEV_AUTH_CODE` mismatch or app DB reset; fix `.env`, `$DC up -d soak`. It exits 1 and `restart: on-failure` retries. |
| Soak run failed with `DEMO_BUSY`/`ACTIVE_RUN` | Manual test overlapped; harness retries 4× with 15 s backoff, then alerts. `DEMO_MAX_CONCURRENT=1` is intentional. |
| Demo button says "wait 60s" | The soak harness (or your last manual demo) ran recently; `DEMO_RATE_LIMIT_SECONDS=60`. Wait, or lower it in `.env` and `$DC up -d app`. |
| Heavy run aborts / container OOM | `SOAK_HEAVY_ENABLED=false`; verify 16 GB RAM + 4 GB swap; don't run heavy + manual 40 at once; inspect `dmesg`. |
| Reports missing after a run | Check `$DC logs app` for browser/Chromium launch errors; ensure `shm_size: 1gb`, `pids_limit`, container memory; `/data` writable; disk free. |
| Tailscale SSH fails | Default tailnet ACL allows member→own-device SSH ("check" mode) — approve the check prompt; if you use tags/custom ACL, allow `ssh` from your user to the server; fall back to Hetzner console. |
| Locked out by UFW | Hetzner console; or cloud firewall temporarily allow TCP 22; fix UFW then re-lock. |
| Can't reach app from a non-tailnet network | Expected — that's the design. Use Tailscale or an SSH tunnel fallback. |
| `docker compose` says image/builder permission issues (local dev only) | On a normal VPS run as root; on this Mac dev box we used a writable `DOCKER_CONFIG`; not relevant on Ubuntu. |
| Disk filling | Check `du -sh deploy/private/soak-data deploy/private/backups`; lower `BACKUP_KEEP_DAYS`, smaller `SOAK_SMALL_EVERY_MIN` frequency, or switch to target mode with `SOAK_DELETE_TARGET_RUNS=true`. |

---

## 10. What was verified locally

Verified on 2026-12-20 (macOS arm64, Docker 29.10.1, Node 24 for build; VPS/Tailscale not available here):

| Check | Result |
|---|---|
| `pnpm run typecheck` / full tests / E2E | **67/67** unit+engine+report+integration tests, **25/25** browser E2E — after private-mode changes |
| Private integration test (`pnpm run test:private`) | 3/3: metadata advertises private mode; wrong code 401, other email 403, anonymous demo 401; owner login + `agency` plan; internal demo target (`http://localhost:<port>/demo-site/`) with **2 verified IPs**; anonymous run/report 404/401; owner cookie + Bearer token access; owner token can create demo runs (soak path) |
| Soak harness smoke | 2 small runs completed (`ok`, verdict fail expected), 6 sessions/30 requests/20 ms p95/2 verified IPs each; health checks 0 failures; summary JSON + Markdown + JSONL written; exit 0 at window end and **not restarted** (`Exited (0)`) |
| Backup script | `VACUUM INTO` while app live: 1.1 MB, `integrity=ok`, `runs=2`; manifest written |
| Restore drill | Stopped app, replaced DB in volume from backup, restarted: health 200, owner report 200 |
| Private Compose stack | `app` healthy; `soak` up; host port **127.0.0.1:4310 only**; anonymous demo 401; bad code 401; other email 403; owner login → report 200, anonymous report 401; soak report tool output; `down -v` clean |
| Soak healthcheck fix | Compose now disables the inherited image healthcheck for `soak`/`backup` (otherwise they showed `unhealthy` because they don't serve :4310) — verified `soak` shows plain `Up` |
| **Not verified here** | Provisioning the Hetzner VPS; `tailscale up`/`tailscale serve`/MagicDNS cert issuance; UFW + Hetzner cloud firewall; actual 7-day duration; Hetzner ARM performance at 40 browsers; GitHub OAuth live; target mode against a real third-party site; 40 unique IPv4s. The first three are standard commands in this runbook; treat Day 0 as a smoke test and confirm each. |

Local reproduction of the private stack (without Tailscale):

```bash
cd loadparty
cp deploy/private/.env.private.example deploy/private/.env
# edit: OWNER_EMAIL, DEV_AUTH_CODE, PROBE_JOIN_TOKEN, PUBLIC_URL=http://localhost:4310,
#       DEV_AUTH=true, PRIVATE_MODE=true, ALLOW_PRIVATE_TARGETS=false, TRUST_PROXY=false
docker compose -f deploy/private/docker-compose.private.yml up -d --build
curl -s http://localhost:4310/api/meta | jq .auth        # privateMode true
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:4310/api/demo -H 'content-type: application/json' -d '{}'   # 401
```

---

## 11. Alternatives if you don't want a VPS admin

- **Fly.io control plane + one Hetzner probe** (≈$9–15/mo + ~€22/mo; 16 GB Fly probe is expensive so keep Chromium on the VPS) — use if you want Git-push deploys and managed TLS; you still need the probe VPS for 40 browsers.
- **SSH tunnel only** — same VPS, skip Tailscale: `ssh -N -L 4310:127.0.0.1:4310 root@<ip>`, `PUBLIC_URL=http://localhost:4310`; no phone/share access, public SSH port must stay open (key-only).
- **Cloudflare Tunnel + Access** — your domain + email one-time PIN in front of the loopback app; more setup, and remote probes/CLI need Access service tokens; Tailscale is simpler for a solo week.

Related docs: [HOSTING.md](HOSTING.md) (Netlify verdict + top 3 options), [SELF-HOSTING.md](SELF-HOSTING.md) (full config reference, remote probes, IPv6, fleet), [../E2E-VERIFICATION.md](../E2E-VERIFICATION.md) (product test evidence).
