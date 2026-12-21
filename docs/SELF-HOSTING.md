# Self-hosting, probes & IP modes

LoadParty is designed to run on one small VPS for the control plane + embedded probe, and to grow by adding tiny remote probes in more regions or with more IPs. This guide covers the real deployment path (including 40 unique IPv4s) and the limits we recommend.

## 1. One-command Docker Compose

```bash
cp .env.example .env        # edit PUBLIC_URL, SESSION_SECRET, PROBE_JOIN_TOKEN, DEV_AUTH/GitHub
docker compose up -d --build
# open http://localhost:4310  (or your PUBLIC_URL)
```

What you get:
- **app**: Hono API + SQLite (`/data/loadparty.db`) + web UI + report renderer + an **embedded probe** (region from `PROBE_REGION`).
- **demo site** at `/demo-site/`: a deliberately fragile target (16 availability requests/10s, cold start, 800 KB hero) so you can try a test immediately without owning a domain. The demo is the only target that bypasses verification.
- Optional second region: `docker compose --profile multi-region up -d` starts `probe-us` as a remote probe.

The image includes Chromium + system dependencies, so probes work without a network install at boot. Resource guide:

| Worker | Suggested max browser contexts | Notes |
|---|---|---|
| 4 GB / 2 vCPU | 6–10 | light landing pages only |
| 8 GB / 4 vCPU | 15–20 | tight; validate |
| 16 GB / 8 vCPU | 30–40 | recommended for a 40-browser Launch test |
| 32 GB / 16 vCPU | 60–80 | or hybrid protocol load |

Set `PROBE_MAX_BROWSERS` to what the box can safely hold. The scheduler refuses runs that exceed total probe capacity rather than overloading a worker and producing noisy results.

## 2. Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `4310` / `::` | Listen address. `::` is dual-stack so IPv4 + IPv6 loopback/probes work. Keep `::` in Docker (the image default) if you use IPv6 egress sources like `::1` in local demos. |
| `PUBLIC_URL` | `http://localhost:$PORT` | Public origin used in share links, demo target, echo URL, OAuth callback. Set to `https://your.domain` in production. |
| `DATA_DIR` | `./data` | SQLite database + artifacts directory. Mount a persistent volume in Docker (`/data`). |
| `SESSION_SECRET` | generated & stored in DB | HMAC key for session cookies. Set explicitly in production. |
| `DEV_AUTH` | `true` | Email sign-in for self-host/dev. **Set `false` in public production** and configure GitHub OAuth. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | — | Enables "Continue with GitHub". Callback URL: `${PUBLIC_URL}/api/auth/github/callback`. |
| `PROBE_LOCAL` | `true` | Run the embedded probe inside the app process. Set `false` when using remote probes only. |
| `PROBE_REGION` / `PROBE_NAME` | `eu` / `embedded-local` | Region label and name reported in runs. |
| `PROBE_JOIN_TOKEN` | `dev-probe-join-token` | Shared secret remote probes use to register. **Change it** in production. |
| `PROBE_MAX_BROWSERS` | `40` | Embedded probe capacity. |
| `PROBE_IPV4` | — | Optional display IPv4 for the probe. |
| `PROBE_IPV6_PREFIX` | — | Routed IPv6 `/64` for source-address rotation (e.g. `2a01:4f9:abcd:1234::/64`). |
| `EGRESS_SOURCES` | dev: `127.0.0.1,::1` | Comma-separated source IPs for Crowd/egress-pool mode (owned `/27`/`/28`, or loopback in dev). |
| `ALLOW_PRIVATE_TARGETS` | `true` in dev, `false` in `NODE_ENV=production` | Allow private/localhost targets. **Keep `false` on public instances.** |
| `MAX_ACTIVE_TESTS` | `6` | Global simultaneous test cap. |
| `DEMO_ENABLED` / `DEMO_VISITORS` / `DEMO_HOLD_SECONDS` | `true` / `24` / `20` | Built-in demo target settings. |
| `DEMO_RATE_LIMIT_SECONDS` / `DEMO_MAX_CONCURRENT` | `60` / `1` | Demo abuse controls. Set rate limit to `0` for local E2E. |
| `TRUST_PROXY` | `false` | Set `true` (or `cloudflare` / `caddy`) **only** behind a trusted reverse proxy so `CF-Connecting-IP` / `X-Forwarded-For` cannot be spoofed directly. |
| `CROWD_PROVIDER` | `none` | `gcp` (`infra/gcp-crowd.mjs` for GCE Spot VMs) or `vultr` (`infra/vultr-crowd.mjs`). |

## 3. Remote probes (regions + capacity)

A probe is a stateless worker that registers with the control plane, claims jobs, runs the browser/protocol engine, streams progress and uploads `RawRunData`. No inbound ports are needed.

```bash
# On any small VM (Docker image), or in the compose multi-region profile:
docker run -d --restart unless-stopped \
  -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -e PROBE_JOIN_TOKEN='your-join-token' \
  loadparty/loadparty:local \
  node dist/probe.js --server https://your.domain --token 'your-join-token' \
    --region us --name us-east-1 --max-browsers 20
```

- Register probes in the regions you want offered in the UI (`GET /api/meta` lists online regions).
- A probe runs **one job at a time**; the scheduler distributes visitors across all online probes in the selected regions (round-robin) and never exceeds a probe's `max-browsers`.
- The embedded probe is fine for a single-region beta. For honest multi-region tests, run probes on VMs in those regions and set `PROBE_LOCAL=false`.
- Probe liveness: probes heartbeat every ~8s; probes silent for `PROBE_STALE_MS` (20s) stop receiving jobs.
- Restarting a probe is safe: in-flight jobs time out and the run is marked failed; jobs are not silently retried.

### Regions in this build
The UI offers whatever regions online probes declare (`eu`, `us`, `apac`, etc.). Region labels are probe-declared. For a real geo test, deploy the probe in that region on a provider with a local network presence (Hetzner EU; Vultr US/APAC/EU; Oracle home region). Do not label a single-host probe as three regions.

## 4. IP modes (the honest version)

| Mode | What it does | Works on Vercel? | Cost / caveats |
|---|---|---|---|
| **Auto / Probe** (`ipMode=auto`) | Uses the probe's own IPv4; if the probe has a routed `PROBE_IPV6_PREFIX` and the target has AAAA, allocates unique IPv6 sources from the `/64`. | Yes via IPv4 | Free. 1 IP per probe for IPv4 targets. |
| **IPv6 `/64`** (`ipMode=ipv6`) | Generates one source address per visitor from the probe's `/64`; each browser context uses a local egress proxy bound to its address. | **No** — Vercel custom domains are IPv4-only (Dec 2026 docs). Works on Cloudflare-proxied sites, Cloudflare Pages, Netlify DNS, Lovable with AAAA, IPv6-enabled VPSs. | ~$0 marginal. Cloudflare-style rate limiters treat `/64` as one client; addresses share ASN/geo; analytics may filter datacenter ranges. |
| **Crowd (owned egress pool)** (`--profile crowd` or `ipMode=crowd`, `EGRESS_SOURCES=...`) | Allocates distinct source IPv4s from a block routed to the probe (e.g. OVH `/27` = 32 IPs, `/28` = 16) or from a multi-probe fleet. 40 sources → 40 unique IPv4s from one probe. | **Yes** | ~€24–48/mo for an OVH `/27`/`/28` block (verify current pricing/justification) + probe. Best when you run >100 Crowd tests/month. |
| **Crowd (ephemeral VMs)** | One probe per tiny VM; each VM has its own IPv4. 40 VMs → 40 unique IPv4s across regions. | **Yes** | ~$0.56/hour for 40 × Vultr 2 GB (1 visitor/VM). Use `infra/vultr-crowd.mjs` (below). |
| **BYOP** (`--ip-mode byop --proxy <url>`) | CLI only: one sticky proxy per visitor. | Yes | User-supplied proxies; **you** must ensure your provider permits load testing (many AUPs prohibit stress/load testing without written consent). Hosted BYOP is not offered yet. |

**What "40 unique IPs" does and doesn't prove.** LoadParty reports the actual unique IPs observed via its own echo endpoint, their families and regions, and whether they were verified. Datacenter IPs are **not residential visitors**: analytics tools may filter them, some WAFs may challenge them, and all IPv6s in a `/64` share ASN/geo. The report says this explicitly. Never sell it as "40 real users in your analytics".

### 4.1 IPv6 `/64` on a probe

Most providers route a `/64` to the VM (Hetzner, Vultr, Oracle, Scaleway; DigitalOcean only `/124` = 16 addresses, too small). On the probe VM:

```bash
# Linux: allow binding any address in the routed prefix
sudo sysctl -w net.ipv6.ip_nonlocal_bind=1
sudo ip -6 route add local 2a01:4f9:abcd:1234::/64 dev lo
# verify from the host:
curl -6 --interface 2a01:4f9:abcd:1234::2 https://api64.ipify.org
```
Then start the probe with `--ipv6-prefix 2a01:4f9:abcd:1234::/64` (or `PROBE_IPV6_PREFIX=...`). LoadParty validates bindability before use, allocates one address per visitor, verifies each via the echo endpoint, and falls back to the probe IPv4 with a warning if binding fails or the target has no AAAA. The target must serve IPv6. Put the route setup in the probe's cloud-init/systemd unit so it survives reboots.

### 4.2 Owned IPv4 pool (`EGRESS_SOURCES`)

Rent a small IPv4 block routed to one probe VM (for example OVHcloud additional IPv4: single ~€1.50/IP/mo, `/28` (16) and `/27` (32) blocks; confirm current price and be prepared to justify the IPs). Configure the block on the VM (provider docs), then:

```bash
EGRESS_SOURCES=203.0.113.16,203.0.113.17,...,203.0.113.47
```

LoadParty's egress proxy binds each browser context to its assigned address; HTTP protocol visitors bind `localAddress` directly. Crowd mode allocates round-robin across sources, so 40 visitors with 40 sources = 40 unique IPv4s from a single probe, with no VM boot time. This works for IPv4-only targets including Vercel.

Check the probe is correctly advertising its sources:

```bash
curl -s https://your.domain/api/meta   # region + probe count
# run a 4-visitor Crowd test and inspect report.provenance.ips
```

### 4.3 Ephemeral 40-VM Crowd fleet (Vultr)

For launch-day hero runs without owning an IP block, launch one tiny VM per visitor. `infra/vultr-crowd.mjs` creates/destroys tagged instances and starts a one-visitor-per-probe agent from a snapshot.

**Snapshot recipe (one time):**
1. Create a Vultr Ubuntu 24.04 VM (2 GB / 1 vCPU) and install Docker + the LoadParty image:
   ```bash
   # on the snapshot VM, from a checkout of this repo:
   docker build -t loadparty/loadparty:latest .
   # ensure the image runs headless Chromium:
   docker run --rm loadparty/loadparty:latest node -e "const {chromium}=require('playwright'); chromium.launch().then(b=>b.close()).then(()=>console.log('ok'))"
   ```
2. Snapshot that VM in the Vultr console/API; save the snapshot ID as `VULTR_SNAPSHOT_ID`.
3. Launch the fleet (dry-run first; `up` without `--yes` never creates anything):
   ```bash
   export VULTR_API_KEY=... VULTR_SNAPSHOT_ID=... VULTR_REGIONS=ewr,sjc,sgp \
          LOADPARTY_SERVER=https://your.domain PROBE_JOIN_TOKEN=...
   node infra/vultr-crowd.mjs up --count 40 --dry-run
   node infra/vultr-crowd.mjs up --count 40 --yes
   ```
4. Wait until `GET /api/meta` shows 40 probes across the regions (1–3 min). Run a **Crowd** test with ≤40 visitors; the scheduler assigns ~1 visitor per probe → 40 unique IPv4s.
5. Destroy immediately after: `node infra/vultr-crowd.mjs down --yes` (also verify in the Vultr console). Cost: ~$0.56/hour at list price for 40 × 2 GB; check your account pricing and limits.

The helper does not auto-destroy on test completion; set a reminder or wrap it in your own script. Always tag/check `loadparty-crowd` instances.

### 4.4 BYOP (CLI)

```bash
loadparty test https://your.site --ip-mode byop \
  --proxy http://user:pass@proxy-a.example:8080 \
  --proxy http://user:pass@proxy-b.example:8080 \
  --i-own-this-site
```

Each visitor gets one sticky proxy. LoadParty verifies each egress IP via its echo endpoint and fails gracefully if a proxy is unreachable. **Do not** use proxy pools whose AUP prohibits load/stress testing without written consent; we don't bundle residential proxies for this reason.

## 5. Reverse proxy, HTTPS & Cloudflare

- Terminate TLS at Cloudflare/Caddy/Nginx and set `PUBLIC_URL=https://your.domain`.
- Keep `TRUST_PROXY=true` behind Cloudflare so `/api/ip`, demo rate limits and auth see `CF-Connecting-IP`; otherwise set `false`.
- The probe's echo URL defaults to `${PUBLIC_URL}/api/ip`; for remote probes behind Cloudflare, `/api/ip` honors `CF-Connecting-IP`. If you run without a proxy, it uses the socket address.
- Report pages at `/r/:slug` are server-rendered; public runs are cacheable for 60s; private runs are `no-store`.
- Do not expose the probe join token. Rotate `PROBE_JOIN_TOKEN` if leaked. Probes only need outbound HTTPS; no inbound ports.
- Set `DEV_AUTH=false` and configure GitHub OAuth for public production.

## 6. Production checklist

- [ ] `PUBLIC_URL=https://…`, `SESSION_SECRET` set, `DEV_AUTH=false`, GitHub OAuth configured.
- [ ] `ALLOW_PRIVATE_TARGETS=false`, `PROBE_JOIN_TOKEN` random, `TRUST_PROXY=true` behind CF/proxy.
- [ ] Persistent `/data` volume + off-box SQLite backups (`sqlite3 loadparty.db ".backup ..."`).
- [ ] At least 2 probes in the regions you advertise; 16 GB worker for 40-browser tests.
- [ ] Verify real custom domain via your own DNS TXT / meta tag / `.well-known` file.
- [ ] Test the abort button, the demo, and one unverified-domain rejection.
- [ ] Monitor disk (reports/screenshots), error logs, queue time, and probe liveness.
- [ ] Publish an abuse contact and respond to reports; keep logs for at least 30 days.
- [ ] Only test sites you own or have written permission to test.

## 7. Backups & data

- Everything persistent is in `$DATA_DIR` (`loadparty.db`, SQLite WAL files). Screenshots are embedded in report JSON; there is no separate artifact store in v0.1.
- Backup: `sqlite3 data/loadparty.db ".backup '/backups/loadparty-$(date +%F).db'"` (stop the app or use the SQLite backup API; WAL-safe).
- Delete a run in the dashboard or via `DELETE /api/runs/:id`; report/screenshot data is removed with the row. Account/domain/token deletes cascade.
- LoadParty does not store response bodies or form contents. Screenshots are viewport captures and can contain page content; reports are private by default, public only when you opt in (sandbox runs are always private).

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| "No probes are online" | Is the embedded probe running (`PROBE_LOCAL=true`)? For remote: join token, server URL, outbound connectivity, probe logs (`--verbose`). |
| "Available probes can handle about N visitors" | Lower visitors, add probes, or raise `PROBE_MAX_BROWSERS` only if the VM has RAM/CPU headroom (16 GB for 40). |
| Report shows "Target blocked the test" | Your WAF challenged datacenter/automated traffic. Allowlist `LoadPartyBot` UA and `X-LoadParty-Run` header at the edge, or run from an allowed network. LoadParty does not evade WAFs. |
| 403 `DOMAIN_UNVERIFIED` | Add the domain in Domains and publish the DNS TXT, meta tag, or `/.well-known/loadparty.txt`. Verification is re-checked at dispatch. |
| Local run on macOS only shows 1–2 unique IPs | macOS loopback has `127.0.0.1` + `::1` only; Linux supports `127.0.0.0/8` and routed `/64`/IP blocks. Use cloud probes or an owned egress pool for real Crowd runs. |
| Demo button says busy/rate limited | `DEMO_MAX_CONCURRENT` / `DEMO_RATE_LIMIT_SECONDS`; demo resets when a run starts. |
| Docker container OOMs at 40 | Give the container ≥16 GB memory and set `PROBE_MAX_BROWSERS` accordingly. Use remote probes for large tests. |
| Self-signed / internal target | `ALLOW_PRIVATE_TARGETS=true` only for local/self-hosted dev; never on public instances. |
