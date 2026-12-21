# Hosting LoadParty — Netlify vs. a VPS, and the top 3 options

**Short answer:** **Netlify cannot host the full LoadParty app.** It can host the static landing page, sample report and docs, nothing more. Run LoadParty on a **normal Linux VPS with Docker** (no GPU, no bare metal needed). For a 40-browser test, give the probe **16 GB RAM / 8 vCPU**; the control plane alone is happy on **2 GB**.

Prices below are list prices checked **December 2026**; re-check before ordering. See [GCP-HOSTING.md](GCP-HOSTING.md) for the **Google Cloud Compute Engine** runbook, [SELF-HOSTING.md](SELF-HOSTING.md) for the generic Docker runbook, and [README.md](../README.md#ip-modes--cost) for IP/cost math.

**Deploying on Google Cloud for a 24/7 1-week test?** Use [GCP-HOSTING.md](GCP-HOSTING.md) (`deploy/gcp/provision-gce.sh`) — one Shielded Ubuntu 24.04 GCE VM (`e2-standard-4`, 4 vCPU / 16 GB RAM, ~$23/week prorated), private Google Cloud Identity-Aware Proxy (IAP) TCP tunneling with zero public web ports (or Caddy HTTPS), single-owner lock-down, 7-day soak harness, daily SQLite backups, and `infra/gcp-crowd.mjs` for 40-Spot-VM Crowd runs across US/EU/APAC. For a non-GCP VPS with Tailscale, see [PRIVATE-24X7.md](PRIVATE-24X7.md).

## Why not Netlify (for the app)?

LoadParty needs a long-running Node process, a persistent SQLite file, and a Chromium probe. Netlify's runtime does not fit any of those:

| Requirement | Netlify | LoadParty needs |
|---|---|---|
| Process lifetime | Functions: **60 s** sync, **30 s** scheduled, **15 min** background, none configurable ([docs](https://docs.netlify.com/build/functions/configuration/)) | Hours-long runs, polling, watchdog timers, probe daemon |
| Storage | Serverless functions are stateless; no persistent disk | SQLite DB, screenshots, reports on `DATA_DIR` |
| Browser | No Chromium/Playwright runtime; 2 GB image | Real Chromium contexts, 16 GB RAM for 40 (or remote probe VMs) |
| Network | Shared AWS egress; no source-IP control; serverless timeouts | Per-visitor egress IPs/proxies, 40 concurrent browsers |
| Policy | AUP bans operating open proxies/VPNs and abusive traffic ([AUP](https://www.netlify.com/legal/acceptable-use-policy/)) | Load-test traffic must come from owned probes/VMs |

**What Netlify *can* do:** host the static marketing page (`web/dist` after `pnpm run build:web`), `public/sample-report.html`, `public/preview-report.png`, docs, and a waitlist. To do that today the frontend must call the API on another origin: add `CORS`/`SameSite=None; Secure` cookie config (or Netlify redirects `/api/*` → backend) — not worth it for an MVP. Netlify's DNS can still manage the domain used by the app and domain verification. For the app's own `/sample` and landing, hosting them together on the VPS is simpler.

## Top 3 hosting options

### 1. One VPS + Docker Compose — **recommended to launch now**

Run the control plane, embedded probe, SQLite volume, Caddy/Cloudflare TLS and the demo site on one box.

- **Spec:** 16 GB RAM / 8 vCPU, 40–80 GB disk, Ubuntu 24.04 + Docker. **Hetzner CAX31** (8 vCPU/16 GB/160 GB, arm64) is **€21.49/mo** list price; x86 **CPX42** is roughly €25–30/mo. Vultr/DigitalOcean equivalents are ~$80–96/mo. Stock/price vary by region.
- **Cost:** **~€22–30/mo** + domain (~€10/yr) + optional backups. TLS via Cloudflare (free) or Caddy (free certs).
- **Deploy:** `docker compose up -d --build`; set `PUBLIC_URL=https://your.domain`, `ALLOW_PRIVATE_TARGETS=false`, `PROBE_JOIN_TOKEN=<random>`, `DEV_AUTH=false` + GitHub OAuth, `TRUST_PROXY=true` behind Cloudflare. (The image built in this repo is arm64; on an x86 VPS let Compose build it there, or use `docker buildx build --platform linux/amd64`.)
- **Good:** cheapest, one place to debug, every feature works, no vendor limits. For a solo private week, follow [PRIVATE-24X7.md](PRIVATE-24X7.md).
- **Limits:** single point of failure; probe and API share CPU (a 40-browser run can slow the dashboard); one region; hosting gives you **one probe IP** — not 40 unique IPv4s.

### 2. Two-tier: small control-plane VPS + dedicated probe VMs — **recommended for public beta / real launch**

Keep the app lightweight and put browser load on probes in the regions you advertise. This is the architecture the report's provenance and region labels assume.

- **Control plane:** 2 GB / 1–2 vCPU VPS (~€4–6/mo, e.g. Hetzner CX22/CPX11) + SQLite volume + Caddy/Cloudflare. Add GitHub OAuth.
- **Probes:** EU 16 GB/8 vCPU (~€21.49) + US 4 GB (~$20 on Vultr) + optional APAC 8 GB (~$40). Register with `loadparty probe --server https://your.domain --token <join-token> --region us` (or `docker compose --profile multi-region` on one host for testing). One probe per region; never label one host as three regions.
- **40 unique IPv4s:** use the **ephemeral Vultr Crowd fleet** (`infra/vultr-crowd.mjs`, 40 × 2 GB ≈ **$0.56/hour**, snapshot required) for launch-day hero runs, or route an **owned `/27`/`/28`** to the EU probe (`EGRESS_SOURCES`, ~€24–48/mo). **IPv6 `/64`** is ~free but is not IPv4 and Cloudflare-style limiters treat it as one client (and Vercel custom domains are IPv4-only).
- **Cost:** README reference setup ≈ **$52/mo** for 2 regions (EU 16 GB + US 4 GB + control), ≈ **$94/mo** for 3 regions; plus Crowd fleet only when used.
- **Good:** API stays responsive during tests; real regions; scale probes independently; honest geo/IP provenance.
- **Limits:** 2–4 VMs to patch/monitor; join tokens, TLS, backups; ~2–3× the cost of option 1.

### 3. Managed container control plane (Fly.io / Railway / Render) + probe VMs — **least server admin**

Deploy the control plane from the Docker image to a PaaS that supports long-running processes and persistent volumes; keep the heavy Chromium probes on cheap VPSs.

- **Fly.io:** Docker deploy, persistent volume for `/data`, managed TLS/anycast, multi-region machines. Control plane on `shared-cpu-4x · 1GB` ≈ **$8.78/mo** + ~1 GB volume ($0.15) + egress; **~$9–15/mo**. A 16 GB Fly probe is expensive (`performance-8x · 16GB` ≈ **$264/mo**; shared 16 GB ≈ ~$100/mo), so run probes on Hetzner/Vultr.
- **Railway:** Hobby **$5/mo** including $5 usage; memory **$10/GB-month**, CPU **$20/vCPU-month**, volumes **$0.15/GB-month** ([pricing](https://railway.com/pricing)). Control plane ~$5–15/mo. 16 GB → $160+/mo, so again: probes on VPS.
- **Render:** Docker + persistent disks on paid plans, comparable/slightly higher; limited region set.
- **Good:** Git/Docker push deploys, managed TLS and logs, no Linux patching; SQLite on a single volume works.
- **Limits:** you still need a VPS probe for 40-browser/unique-IP tests; SQLite wants the control plane pinned to one machine; add a `fly.toml`/volume setup (not yet in the repo); egress/shared IPs make PaaS poor for probes and Crowd IPs. Use **Netlify or Cloudflare Pages** for the static landing page in front if you want a custom marketing site.

## Sizing cheat-sheet

| Component | Minimum | Recommended | Notes |
|---|---|---|---|
| Control plane (API + SQLite + dashboard) | 1 GB / 1 vCPU | 2–4 GB / 2 vCPU | Docker image ~2 GB; SQLite small; 20 GB disk |
| Probe, public demo + small runs (≤12 visitors) | 4 GB | 8 GB / 4 vCPU | Demo at 24 visitors ran fine on 8 GB |
| Probe, 40-browser Launch/Crowd | 8 GB / 4 vCPU (tight) | **16 GB / 8 vCPU** | 40 Chromium contexts; 8 GB laptop inflated latency badly |
| Disk | 20 GB | 40–80 GB | Image, Chromium, SQLite, screenshots/reports |
| Bandwidth | 1 TB/mo | 2–4 TB/mo | 40 browsers × ~0.8 MB/page × sessions ≈ 100–300 MB/run |

No GPU. ARM64 is fine (Hetzner CAX is arm64 and matches the image built here); Playwright installs Chromium for the host arch.

## What I would do

1. **This week:** Hetzner CAX31 (or CPX42 if ARM is out of stock) + Docker Compose + Caddy/Cloudflare + domain + GitHub OAuth. Run `pnpm demo`, then a private 40-visitor test. Cost ~€22–30/mo.
2. **Launch day:** rent the 40-VM Vultr Crowd fleet for the one hero run (≈$0.56/hr) and tear it down; use regular probes for everything else.
3. **After first paying users:** move the app to a 2 GB control VM and keep the 16 GB box as an EU probe; add US/APAC probes; add backups and uptime checks. Point a static Netlify/Cloudflare Pages landing page at the app only if marketing needs it.

## Public-instance hardening checklist (before DNS goes live)

- [ ] `PUBLIC_URL=https://your.domain`, random `SESSION_SECRET`, random `PROBE_JOIN_TOKEN`
- [ ] `ALLOW_PRIVATE_TARGETS=false`; `TRUST_PROXY=true` only behind Cloudflare/Caddy
- [ ] `DEV_AUTH=false` **and** GitHub OAuth configured (otherwise nobody can sign in); or keep the instance invite-only
- [ ] Firewall: 22/80/443 only; app port 4310 never exposed directly; HTTPS enforced
- [ ] Backups of `DATA_DIR` (`loadparty.db`); test a restore
- [ ] Uptime check on `/api/health`; logs shipped or rotated
- [ ] Keep domain-verification re-check, quotas, caps and auto-abort enabled; abuse contact in `SECURITY.md` updated
- [ ] Legal: privacy/terms, acceptable-use, and a real abuse email before accepting public signups

## Sources

- Netlify functions limits: <https://docs.netlify.com/build/functions/configuration/> · Netlify AUP: <https://www.netlify.com/legal/acceptable-use-policy/>
- Fly.io pricing: <https://fly.io/pricing/> · Railway pricing: <https://railway.com/pricing> · Render pricing: <https://render.com/pricing>
- Hetzner CAX31/CPX42 list prices (Dec 2026, comparecloudservices / Hetzner Cloud): <https://www.hetzner.com/cloud/> · Vultr: <https://www.vultr.com/pricing/>
- Internal cost model: [docs/design/docs/COST-MODEL.md](design/docs/COST-MODEL.md) · IP modes: [SELF-HOSTING.md](SELF-HOSTING.md)
