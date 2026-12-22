# Google Cloud Hosting & 24/7 1-Week Soak Runbook

LoadParty runs natively on **Google Cloud Compute Engine (GCE)** — both for a **private single-VM 24/7 1-week soak test** (`deploy/gcp/`) and for an **ephemeral 40-Spot-VM Crowd fleet** (`infra/gcp-crowd.mjs`) delivering 40 unique public IPv4s across US, EU, and APAC regions.

Why Compute Engine VMs instead of Cloud Run or Netlify?
- **Persistent SQLite WAL & background daemons:** LoadParty runs a continuous job scheduler, watchdog timers, probe pollers, and a 7-day `soak` runner against `/data/loadparty.db`.
- **40 concurrent Chromium contexts:** Playwright requires `shm_size: 1gb` and 16 GB dedicated RAM during heavy runs without request-scoped CPU throttling.
- **Dedicated source IPv4s:** Each GCE VM or Spot probe has its own outbound NAT IPv4 for accurate rate-limit and Crowd testing.

---

## 1. Architecture — Private 24/7 1-Week GCE Soak Stack

```mermaid
flowchart LR
  Dev["Your Laptop / Workstation"] -->|"gcloud compute start-iap-tunnel\n(Google Identity-Aware Proxy)"| IAP["GCP IAP TCP Proxy\n35.235.240.0/20"]
  IAP -->|"VPC Firewall: allow-iap-loadparty\ntcp:22, tcp:4310"| VM["GCE Shielded VM (Ubuntu 24.04 LTS)\ne2-standard-4 (4 vCPU / 16 GB) · 50 GB pd-balanced"]
  subgraph VM
    App["app container (:4310)\nHono + SQLite WAL + Embedded Probe\n40 Chromium capacity"]
    Soak["soak container\n7-day 24/7 pipeline harness\n~553 runs/week"]
    Backup["backup cron (04:15 UTC)\nSQLite VACUUM INTO + integrity_check\nOptional gs:// bucket sync"]
    Soak -->|"http://app:4310"| App
    Backup -->|"/data -> /backups"| App
  end
```

### Defence-in-depth controls
1. **Zero public web ports (default IAP mode):** VPC firewall rule `allow-iap-loadparty` permits `tcp:22,tcp:4310` **only** from Google Cloud IAP (`35.235.240.0/20`). Only principals with `roles/iap.tunnelResourceAccessor` in your GCP project can open a tunnel.
2. **Least-privilege VM identity:** Custom service account `loadparty-vm-sa` with only `roles/logging.logWriter` and `roles/monitoring.metricWriter` (never the default Compute Engine service account).
3. **Shielded VM + OS Login:** `--shielded-secure-boot`, `--shielded-vtpm`, `--shielded-integrity-monitoring`, and `enable-oslogin=TRUE`.
4. **Non-root container + single-owner app lock-down:** Container runs as `USER node` (`1000:1000`) with `PRIVATE_MODE=true`, `OWNER_EMAIL`, random `DEV_AUTH_CODE`, `SESSION_SECRET`, `PROBE_JOIN_TOKEN`, `ALLOW_PRIVATE_TARGETS=false`, and `TRUST_PROXY=false`.
5. **GCP metadata SSRF block:** `src/core/net-safety.ts` blocks `metadata.google.internal`, `metadata.goog`, `*.metadata.goog`, `169.254.169.254`, and IPv4-mapped IPv6 equivalents (`::ffff:a9fe:a9fe`) at both URL validation and socket DNS lookup time.

---

## 2. Sizing & Estimated 1-Week Cost (Google Compute Engine)

| Workload | Machine Type | vCPU / RAM | Boot Disk | Approx. 7-Day Cost |
|---|---|---|---|---|
| **Recommended 24/7 1-week soak** | `e2-standard-4` | 4 vCPU / 16 GB | 50 GB `pd-balanced` | **~$23–25 / week** (~$98/mo prorated; delete after 7 days) |
| **Heavy 40-browser headroom** | `n2-standard-8` | 8 vCPU / 32 GB | 50 GB `pd-balanced` | **~$55 / week** |
| **Control plane only** (remote probes) | `e2-small` | 2 vCPU / 2 GB | 30 GB `pd-balanced` | **~$4 / week** |
| **40-VM Spot Crowd fleet** (`infra/gcp-crowd.mjs`) | 40 × `e2-medium` (`SPOT`) | 2 vCPU / 4 GB each | 25 GB `pd-balanced` | **~$0.44 / hour** (~$0.11 per 15-min Crowd run) |

Manage billing and budgets in the [Google Cloud Console Billing page](https://console.cloud.google.com/billing?utm_source=antigravity).

---

## 3. One-Command Provisioning (`deploy/gcp/provision-gce.sh`)

Preview the exact `gcloud` commands first (`up` defaults to `--dry-run` unless `--yes` is passed):

```bash
bash deploy/gcp/provision-gce.sh up \
  --project YOUR_GCP_PROJECT_ID \
  --zone us-east1-b \
  --machine-type e2-standard-4 \
  --owner-email you@example.com \
  --dry-run
```

Provision live once reviewed:

```bash
bash deploy/gcp/provision-gce.sh up \
  --project YOUR_GCP_PROJECT_ID \
  --zone us-east1-b \
  --machine-type e2-standard-4 \
  --owner-email you@example.com \
  --yes
```

What this provisions:
1. Enables `compute.googleapis.com` and `iap.googleapis.com`.
2. Creates `loadparty-vm-sa@<PROJECT_ID>.iam.gserviceaccount.com` with `roles/logging.logWriter` + `roles/monitoring.metricWriter`.
3. Creates VPC firewall rule `allow-iap-loadparty` (`35.235.240.0/20` -> `tcp:22,tcp:4310` on tag `loadparty-soak`).
4. Launches `loadparty-soak-vm` (Ubuntu 24.04 LTS Shielded VM), runs `deploy/gcp/startup.sh` on boot (Docker Engine, 4 GB swap, sysctl tuning, daily 04:15 UTC SQLite backup cron, `docker compose -f deploy/gcp/docker-compose.gcp.yml up -d --build`), and saves your generated owner login code locally to `deploy/gcp/.credentials-loadparty-soak-vm.txt` (`chmod 600`).

### Optional: Direct HTTPS Domain Mode (Caddy + Let's Encrypt)
If you point an A record (e.g. `loadparty.yourdomain.com`) at the VM's external IP and pass `--domain loadparty.yourdomain.com`, `provision-gce.sh` automatically opens `tcp:80,tcp:443` for tag `loadparty-https` and starts the `caddy` Compose profile for automatic TLS while keeping `PRIVATE_MODE=true` single-owner authentication enforced.

---

## 4. Accessing Your 24/7 Instance & Checking Soak Progress

### Open the web UI privately on your machine
```bash
bash deploy/gcp/provision-gce.sh tunnel \
  --project YOUR_GCP_PROJECT_ID \
  --zone us-east1-b \
  --local-port 4310
```
Open `http://localhost:4310` and sign in with `OWNER_EMAIL` + `DEV_AUTH_CODE` (from `deploy/gcp/.credentials-loadparty-soak-vm.txt`).

### Check first-boot build & 7-day soak summary over IAP SSH
```bash
# Tail first-boot Docker + Chromium build log (~4-6 minutes on initial boot)
gcloud compute ssh loadparty-soak-vm \
  --project=YOUR_GCP_PROJECT_ID \
  --zone=us-east1-b \
  --tunnel-through-iap \
  --command="sudo tail -n 50 /var/log/loadparty-startup.log" \
  --quiet

# Read live 7-day soak summary Markdown
gcloud compute ssh loadparty-soak-vm \
  --project=YOUR_GCP_PROJECT_ID \
  --zone=us-east1-b \
  --tunnel-through-iap \
  --command="cat /opt/loadparty/deploy/gcp/soak-data/soak-summary.md" \
  --quiet

# Generate full multi-day Markdown report from soak.jsonl
gcloud compute ssh loadparty-soak-vm \
  --project=YOUR_GCP_PROJECT_ID \
  --zone=us-east1-b \
  --tunnel-through-iap \
  --command="cd /opt/loadparty && sudo docker compose -f deploy/gcp/docker-compose.gcp.yml run --rm --no-deps --entrypoint node soak /opt/loadparty/private/soak-report.mjs /var/lib/loadparty-soak/soak.jsonl" \
  --quiet > soak-week-report.md
```

---

## 5. Ephemeral 40-Spot-VM Crowd Fleet (`infra/gcp-crowd.mjs`)

When you want **40 unique public IPv4s across US, EU, and APAC** for a launch-day Crowd test (replacing Vultr with native GCE Spot VMs):

```bash
export GOOGLE_CLOUD_PROJECT=YOUR_GCP_PROJECT_ID
export LOADPARTY_SERVER=https://loadparty.yourdomain.com
export PROBE_JOIN_TOKEN=your-probe-join-token

# 1. Dry-run preview (never creates VMs without --yes)
node infra/gcp-crowd.mjs up --count 40 --dry-run

# 2. Launch 40 Spot VMs across us-east1, us-west1, europe-west1, europe-west4, asia-east1
node infra/gcp-crowd.mjs up --count 40 --yes

# 3. Check registered fleet status
node infra/gcp-crowd.mjs status

# 4. Run your 40-IPv4 Crowd test
pnpm cli test https://your-verified-site.com --profile crowd --visitors 40 \
  --api-url "$LOADPARTY_SERVER" --api-key "$LOADPARTY_API_KEY"

# 5. Tear down all Spot VMs immediately after the run
node infra/gcp-crowd.mjs down --yes
```

---

## 6. On-Demand EU Probe VM (One-Click "50 EU Visitors")

For one-click 50-browser EU tests without keeping an 8-vCPU EU VM billed 24/7:

- **VM:** `loadparty-eu-probe` (`e2-standard-8`, `europe-west3-a` Frankfurt, 40 GB `pd-balanced`, `max-browsers=60`).
- **Auto-start & auto-stop:** Clicking **50 EU visitors** in the UI calls `POST /api/quick-test` with `{ url, preset: "eu50" }`. If the EU VM is stopped, the control plane starts it via the Compute Engine API (returning `202` warming status until the probe registers over the internal VPC IP), runs 50 real Chrome sessions with EU personas, and stops the VM automatically after `FLEET_IDLE_STOP_MINUTES` (default 20 min) of inactivity.
- **Least-privilege IAM:** `loadparty-vm-sa` receives `roles/compute.instanceAdmin.v1` scoped **only** to `loadparty-eu-probe`, and `loadparty-soak-vm` carries the `compute` access scope.

```bash
PROJECT_ID=YOUR_GCP_PROJECT_ID \
PROBE_JOIN_TOKEN=your-probe-join-token \
  bash deploy/gcp/provision-eu-probe.sh
```

---

## 7. Clean Teardown After the 1-Week Test

Stop billing immediately once you have downloaded `soak-week-report.md` and any backups:

```bash
bash deploy/gcp/provision-gce.sh down \
  --project YOUR_GCP_PROJECT_ID \
  --zone us-east1-b \
  --instance loadparty-soak-vm \
  --yes
```

