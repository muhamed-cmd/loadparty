#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 LTS bootstrap for LoadParty on Google Compute Engine.
#
# Can be run in two ways:
#   1. Automatically on first boot via `--metadata-from-file=startup-script=deploy/gcp/startup.sh`
#   2. Manually over SSH/IAP: `sudo bash /opt/loadparty/deploy/gcp/startup.sh`
#
# Note on GCE connectivity: this script NEVER enables UFW rules that block tcp:22 or
# Google Cloud Identity-Aware Proxy (`35.235.240.0/20`). Network perimeter access is
# enforced by GCP VPC firewall rules (`allow-iap-loadparty`) and loopback binding.
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

LOG_FILE="/var/log/loadparty-startup.log"
exec > >(tee -a "${LOG_FILE}") 2>&1
echo "==> [$(date -u +%FT%TZ)] LoadParty GCE bootstrap starting"

META_BASE="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
meta_get() {
  local key="$1"
  curl -fsSL -m 3 -H "Metadata-Flavor: Google" "${META_BASE}/${key}" 2>/dev/null || true
}

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git gnupg jq openssl python3 unattended-upgrades >/dev/null

echo "==> Installing Docker Engine + Compose plugin"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  if [[ ! -f /etc/apt/keyrings/docker.asc ]]; then
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
  fi
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi

# Match Docker bridge & BuildKit MTU to GCE VPC NIC MTU (1460) so large TLS packets never blackhole.
DEFAULT_IF="$(ip route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')"
HOST_MTU="1460"
if [[ -n "${DEFAULT_IF}" && -r "/sys/class/net/${DEFAULT_IF}/mtu" ]]; then
  HOST_MTU="$(cat "/sys/class/net/${DEFAULT_IF}/mtu")"
fi
mkdir -p /etc/docker
WANT_DAEMON_JSON="$(printf '{\n  "mtu": %s,\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "4" }\n}\n' "${HOST_MTU}")"
if [[ ! -f /etc/docker/daemon.json ]] || [[ "$(cat /etc/docker/daemon.json)" != "${WANT_DAEMON_JSON}" ]]; then
  echo "==> Setting Docker daemon MTU=${HOST_MTU} (matching ${DEFAULT_IF:-gce-vpc})"
  printf '%s\n' "${WANT_DAEMON_JSON}" > /etc/docker/daemon.json
  systemctl enable docker
  systemctl restart docker
else
  systemctl enable --now docker
fi
docker --version

echo "==> Configuring 4 GB swapfile (headroom for 40 Chromium contexts)"
if ! swapon --show | grep -q .; then
  if [[ ! -f /swapfile ]]; then
    fallocate -l 4G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Applying kernel / sysctl tuning"
cat >/etc/sysctl.d/99-loadparty.conf <<'SYSCTL'
vm.swappiness=10
fs.file-max=2097152
net.core.somaxconn=4096
SYSCTL
sysctl --system >/dev/null

echo "==> Enabling unattended security updates (without automatic reboot)"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT
systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true

REPO_URL="$(meta_get lp-repo-url)"
REPO_REF="$(meta_get lp-repo-ref)"
REPO_URL="${REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${REPO_REF:-main}"

mkdir -p /opt/loadparty
if [[ ! -f /opt/loadparty/package.json ]]; then
  echo "==> Cloning ${REPO_URL} (${REPO_REF}) into /opt/loadparty"
  rm -rf /opt/loadparty/* /opt/loadparty/.[!.]* 2>/dev/null || true
  git clone --depth 1 --branch "${REPO_REF}" "${REPO_URL}" /opt/loadparty
else
  echo "==> Syncing /opt/loadparty with ${REPO_URL} (${REPO_REF})"
  git -C /opt/loadparty fetch --depth 1 origin "${REPO_REF}" && git -C /opt/loadparty reset --hard FETCH_HEAD || true
fi

mkdir -p /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups
# Container runs as non-root `USER node` (UID/GID 1000); keep 0755 so OS Login users can read summaries.
chown -R 1000:1000 /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups
chmod 755 /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups

ENV_PATH="/opt/loadparty/deploy/gcp/.env"
upsert_env() {
  local key="$1" val="$2"
  [[ -z "${val}" ]] && return 0
  if grep -q "^${key}=" "${ENV_PATH}" 2>/dev/null; then
    python3 -c '
import sys
p, k, v = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(p).read().splitlines()
out = [f"{k}={v}" if l.startswith(k + "=") else l for l in lines]
open(p, "w").write("\n".join(out) + "\n")
' "${ENV_PATH}" "${key}" "${val}"
  else
    printf '%s=%s\n' "${key}" "${val}" >>"${ENV_PATH}"
  fi
}

if [[ ! -f "${ENV_PATH}" ]]; then
  OWNER_EMAIL="$(meta_get lp-owner-email)"
  DEV_AUTH_CODE="$(meta_get lp-dev-auth-code)"
  PROBE_JOIN_TOKEN="$(meta_get lp-probe-join-token)"
  SESSION_SECRET="$(meta_get lp-session-secret)"
  PUBLIC_URL="$(meta_get lp-public-url)"
  LOADPARTY_DOMAIN="$(meta_get lp-domain)"
  PROBE_REGION="$(meta_get lp-probe-region)"
  BIND_HOST="$(meta_get lp-bind-host)"
  SOAK_DAYS="$(meta_get lp-soak-days)"

  OWNER_EMAIL="${OWNER_EMAIL:-owner@loadparty.local}"
  DEV_AUTH_CODE="${DEV_AUTH_CODE:-$(openssl rand -hex 24)}"
  PROBE_JOIN_TOKEN="${PROBE_JOIN_TOKEN:-$(openssl rand -hex 24)}"
  SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
  PROBE_REGION="${PROBE_REGION:-us}"
  SOAK_DAYS="${SOAK_DAYS:-7}"

  if [[ -n "${LOADPARTY_DOMAIN}" ]]; then
    PUBLIC_URL="${PUBLIC_URL:-https://${LOADPARTY_DOMAIN}}"
    BIND_HOST="${BIND_HOST:-127.0.0.1}"
    TRUST_PROXY="caddy"
  else
    PUBLIC_URL="${PUBLIC_URL:-http://localhost:4310}"
    BIND_HOST="${BIND_HOST:-0.0.0.0}"
    TRUST_PROXY="false"
  fi

  echo "==> Generating initial ${ENV_PATH}"
  cat >"${ENV_PATH}" <<EOF
NODE_ENV=production
PORT=4310
HOST=::
DATA_DIR=/data
BIND_HOST=${BIND_HOST}
PUBLIC_URL=${PUBLIC_URL}
LOADPARTY_DOMAIN=${LOADPARTY_DOMAIN}
PRIVATE_MODE=true
OWNER_EMAIL=${OWNER_EMAIL}
OWNER_PLAN=agency
DEV_AUTH=true
DEV_AUTH_CODE=${DEV_AUTH_CODE}
SESSION_SECRET=${SESSION_SECRET}
PROBE_JOIN_TOKEN=${PROBE_JOIN_TOKEN}
ALLOW_PRIVATE_TARGETS=false
TRUST_PROXY=${TRUST_PROXY}
PROBE_LOCAL=true
PROBE_REGION=${PROBE_REGION}
PROBE_NAME=gce-soak-primary
PROBE_MAX_BROWSERS=40
CROWD_PROVIDER=gcp
DEMO_ENABLED=true
DEMO_TARGET_URL=http://localhost:4310/demo-site/
DEMO_EGRESS_SOURCES=127.0.0.1,::1
DEMO_VISITORS=24
DEMO_HOLD_SECONDS=20
DEMO_RATE_LIMIT_SECONDS=15
DEMO_MAX_CONCURRENT=1
SOAK_MODE=demo
SOAK_DAYS=${SOAK_DAYS}
BACKUP_KEEP_DAYS=14
EOF
  chmod 600 "${ENV_PATH}"
fi

# Always sync managed non-secret settings from VM metadata without touching secrets.
META_BIND_HOST="$(meta_get lp-bind-host)"
if [[ -n "${META_BIND_HOST}" ]]; then
  upsert_env BIND_HOST "${META_BIND_HOST}"
elif ! grep -qE '^LOADPARTY_DOMAIN=.+$' "${ENV_PATH}"; then
  upsert_env BIND_HOST "0.0.0.0"
fi
GCP_PROJECT_ID_META="$(curl -fsSL -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/project/project-id 2>/dev/null || true)"
FLEET_EU_INSTANCE="$(meta_get lp-fleet-eu-instance)"
FLEET_EU_ZONE="$(meta_get lp-fleet-eu-zone)"
FLEET_EU_REGION="$(meta_get lp-fleet-eu-region)"
FLEET_PROJECT="$(meta_get lp-fleet-project)"
FLEET_IDLE_MIN="$(meta_get lp-fleet-idle-stop-minutes)"
FLEET_WARMUP_S="$(meta_get lp-fleet-warmup-seconds)"
upsert_env FLEET_EU_GCE_INSTANCE "${FLEET_EU_INSTANCE:-loadparty-eu-probe}"
upsert_env FLEET_EU_GCE_ZONE "${FLEET_EU_ZONE:-europe-west3-a}"
upsert_env FLEET_EU_REGION "${FLEET_EU_REGION:-eu}"
upsert_env FLEET_GCE_PROJECT "${FLEET_PROJECT:-${GCP_PROJECT_ID_META}}"
upsert_env FLEET_IDLE_STOP_MINUTES "${FLEET_IDLE_MIN:-20}"
upsert_env FLEET_WARMUP_SECONDS "${FLEET_WARMUP_S:-75}"
upsert_env EU50_VISITORS "$(meta_get lp-eu50-visitors)"
upsert_env EU50_RAMP_SECONDS "$(meta_get lp-eu50-ramp-seconds)"
upsert_env EU50_HOLD_SECONDS "$(meta_get lp-eu50-hold-seconds)"
upsert_env PROBE_MAX_BROWSERS "$(meta_get lp-probe-max-browsers)"
chmod 600 "${ENV_PATH}"

echo "==> Installing daily 04:15 UTC SQLite online backup cron job"
cat >/etc/cron.d/loadparty-backup <<'CRON'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 4 * * * root cd /opt/loadparty && docker compose --env-file deploy/gcp/.env -f deploy/gcp/docker-compose.gcp.yml run --rm backup >> /var/log/loadparty-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/loadparty-backup

echo "==> Building LoadParty production image (--network=host avoids bridge MTU mismatch during build)"
cd /opt/loadparty
DOCKER_BUILDKIT=1 docker build --network=host -t loadparty/loadparty:local .

echo "==> Starting LoadParty GCE 24/7 soak stack"
COMPOSE_ARGS=(--env-file "${ENV_PATH}" -f deploy/gcp/docker-compose.gcp.yml)
if grep -qE '^LOADPARTY_DOMAIN=.+$' "${ENV_PATH}"; then
  COMPOSE_ARGS+=(--profile https)
fi
docker compose "${COMPOSE_ARGS[@]}" up -d --no-build --force-recreate

echo "==> Listening sockets on :4310"
ss -ltnp | grep ':4310' || true

echo "==> Verifying live LoadParty API health, single-owner auth gates, first soak run & backup"
for i in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:4310/api/meta | jq -e '.regions | length > 0' >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

HEALTH_OUT="$(curl -fsS http://127.0.0.1:4310/api/health)"
META_OUT="$(curl -fsS http://127.0.0.1:4310/api/meta | jq -c '{regions, auth, quickTest}')"
ANON_DEMO_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4310/api/demo -H 'content-type: application/json' -d '{}')"
BAD_CODE_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4310/api/auth/dev -H 'content-type: application/json' -d '{"email":"wrong@example.com","code":"bad"}')"

# Wait up to 90s for soak container's first scheduled 6-visitor demo run to complete
for i in $(seq 1 30); do
  if [[ -f /opt/loadparty/deploy/gcp/soak-data/soak-summary.json ]] && \
     jq -e '.totals.runs >= 1 and .totals.ok >= 1 and .totals.failed == 0' /opt/loadparty/deploy/gcp/soak-data/soak-summary.json >/dev/null 2>&1; then
    break
  fi
  sleep 3
done
SOAK_OUT="$(jq -c '{status, mode, totals, health}' /opt/loadparty/deploy/gcp/soak-data/soak-summary.json 2>/dev/null || echo 'pending')"
docker compose "${COMPOSE_ARGS[@]}" run --rm backup || true
BACKUP_OUT="$(tail -n 1 /opt/loadparty/deploy/gcp/backups/backups.jsonl 2>/dev/null || echo 'none')"

echo "[LOADPARTY_LIVE_VERIFIED] health=${HEALTH_OUT} meta=${META_OUT} anonDemo=${ANON_DEMO_STATUS} nonOwner=${BAD_CODE_STATUS} soak=${SOAK_OUT} backup=${BACKUP_OUT}"

VERIFY_EU50_URL="$(meta_get lp-verify-eu50-url)"
if [[ -n "${VERIFY_EU50_URL}" ]]; then
  echo "==> Running on-demand EU-50 live verification against ${VERIFY_EU50_URL}"
  bash /opt/loadparty/deploy/gcp/verify-eu50.sh "${VERIFY_EU50_URL}" || true
fi

echo "==> [$(date -u +%FT%TZ)] LoadParty GCE bootstrap complete"
docker compose "${COMPOSE_ARGS[@]}" ps

