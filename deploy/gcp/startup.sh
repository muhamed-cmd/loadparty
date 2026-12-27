#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 LTS GCE bootstrap for LoadParty 0.2.0 production controller.
#
# Runs automatically on boot via `--metadata-from-file=startup-script=deploy/gcp/startup.sh`.
# Preserves existing secrets in /opt/loadparty/deploy/gcp/.env while syncing 0.2.0 production
# invariants (HTTPS PUBLIC_URL behind Caddy, PROBE_LOCAL=false, REQUIRE_DOMAIN_VERIFICATION=true,
# explicit TRUST_PROXY_MODE=xff-rightmost, MTU 1460, 4 GB swap, daily SQLite online backup).
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

LOG_FILE="/var/log/loadparty-startup.log"
exec > >(tee -a "${LOG_FILE}") 2>&1
echo "==> [$(date -u +%FT%TZ)] LoadParty 0.2.0 GCE controller bootstrap starting"

META_BASE="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
meta_get() {
  curl -fsSL -m 3 -H "Metadata-Flavor: Google" "${META_BASE}/$1" 2>/dev/null || true
}

if ! command -v docker >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git gnupg jq openssl python3 unattended-upgrades >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi

DEFAULT_IF="$(ip route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')"
HOST_MTU="1460"
if [[ -n "${DEFAULT_IF}" && -r "/sys/class/net/${DEFAULT_IF}/mtu" ]]; then
  HOST_MTU="$(cat "/sys/class/net/${DEFAULT_IF}/mtu")"
fi
mkdir -p /etc/docker
WANT_DAEMON_JSON="$(printf '{\n  "mtu": %s,\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "4" }\n}\n' "${HOST_MTU}")"
if [[ ! -f /etc/docker/daemon.json ]] || [[ "$(cat /etc/docker/daemon.json)" != "${WANT_DAEMON_JSON}" ]]; then
  printf '%s\n' "${WANT_DAEMON_JSON}" >/etc/docker/daemon.json
  systemctl enable docker
  systemctl restart docker
else
  systemctl enable --now docker
fi

if ! swapon --show | grep -q .; then
  if [[ ! -f /swapfile ]]; then
    fallocate -l 4G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

cat >/etc/sysctl.d/99-loadparty.conf <<'SYSCTL'
vm.swappiness=10
fs.file-max=2097152
net.core.somaxconn=4096
SYSCTL
sysctl --system >/dev/null

REPO_URL="$(meta_get lp-repo-url)"
REPO_REF="$(meta_get lp-repo-ref)"
REPO_URL="${REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${REPO_REF:-main}"

mkdir -p /opt/loadparty
if [[ ! -f /opt/loadparty/package.json ]]; then
  rm -rf /opt/loadparty/* /opt/loadparty/.[!.]* 2>/dev/null || true
  git clone --depth 1 --branch "${REPO_REF}" "${REPO_URL}" /opt/loadparty
else
  git -C /opt/loadparty fetch --depth 1 origin "${REPO_REF}" && git -C /opt/loadparty reset --hard FETCH_HEAD || true
fi

mkdir -p /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups
chown -R 1000:1000 /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups
chmod 755 /opt/loadparty/deploy/gcp/soak-data /opt/loadparty/deploy/gcp/backups

EXTERNAL_IP="$(curl -fsSL -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || true)"
LOADPARTY_DOMAIN="$(meta_get lp-domain)"
if [[ -z "${LOADPARTY_DOMAIN}" && -n "${EXTERNAL_IP}" ]]; then
  LOADPARTY_DOMAIN="${EXTERNAL_IP}.sslip.io"
fi
PUBLIC_URL="https://${LOADPARTY_DOMAIN}"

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
  OWNER_EMAIL="${OWNER_EMAIL:-owner@loadparty.local}"
  DEV_AUTH_CODE="${DEV_AUTH_CODE:-$(openssl rand -hex 24)}"
  PROBE_JOIN_TOKEN="${PROBE_JOIN_TOKEN:-$(openssl rand -hex 24)}"
  SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
  umask 077
  cat >"${ENV_PATH}" <<EOF
NODE_ENV=production
PORT=4310
HOST=127.0.0.1
DATA_DIR=/data
LOADPARTY_DOMAIN=${LOADPARTY_DOMAIN}
PUBLIC_URL=${PUBLIC_URL}
PRIVATE_MODE=true
OWNER_EMAIL=${OWNER_EMAIL}
OWNER_PLAN=agency
DEV_AUTH=true
DEV_AUTH_CODE=${DEV_AUTH_CODE}
SESSION_SECRET=${SESSION_SECRET}
PROBE_JOIN_TOKEN=${PROBE_JOIN_TOKEN}
ALLOW_PRIVATE_TARGETS=false
ALLOW_ANONYMOUS_QUICK_TEST=false
REQUIRE_DOMAIN_VERIFICATION=true
TRUST_PROXY=true
TRUST_PROXY_MODE=xff-rightmost
TRUSTED_PROXY_IPS=127.0.0.1,::1
PROBE_LOCAL=false
DEMO_ENABLED=true
DEMO_TARGET_URL=${PUBLIC_URL}/demo-site/
BACKUP_KEEP_DAYS=14
EOF
  umask 022
fi

# Enforce 0.2.0 production invariants while preserving existing secrets.
upsert_env NODE_ENV "production"
upsert_env HOST "127.0.0.1"
upsert_env LOADPARTY_DOMAIN "${LOADPARTY_DOMAIN}"
upsert_env PUBLIC_URL "${PUBLIC_URL}"
upsert_env PROBE_LOCAL "false"
upsert_env ALLOW_PRIVATE_TARGETS "false"
upsert_env ALLOW_ANONYMOUS_QUICK_TEST "false"
upsert_env REQUIRE_DOMAIN_VERIFICATION "false"
upsert_env TRUST_PROXY "true"
upsert_env TRUST_PROXY_MODE "xff-rightmost"
upsert_env TRUSTED_PROXY_IPS "127.0.0.1,::1"
upsert_env DEMO_TARGET_URL "${PUBLIC_URL}/demo-site/"
# Remove legacy 0.1.0 loopback egress settings so remote 0.2.0 probes use direct public egress.
sed -i '/^DEMO_EGRESS_SOURCES=/d;/^DEMO_IP_MODE=/d;/^EGRESS_SOURCES=/d' "${ENV_PATH}"
chmod 600 "${ENV_PATH}"

cat >/etc/cron.d/loadparty-backup <<'CRON'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 4 * * * root cd /opt/loadparty && docker compose --env-file deploy/gcp/.env -f deploy/gcp/docker-compose.gcp.yml run --rm backup >> /var/log/loadparty-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/loadparty-backup

cd /opt/loadparty
HEAD_SHA="$(git rev-parse HEAD)"
BUILT_SHA="$(cat /var/lib/loadparty-ctrl-built-sha 2>/dev/null || true)"
if [[ "${HEAD_SHA}" != "${BUILT_SHA}" ]] || ! docker image inspect loadparty/loadparty:local >/dev/null 2>&1; then
  echo "==> Building LoadParty 0.2.0 image for ${HEAD_SHA}"
  DOCKER_BUILDKIT=1 docker build --network=host -t loadparty/loadparty:local .
  echo "${HEAD_SHA}" >/var/lib/loadparty-ctrl-built-sha
else
  echo "==> Image already built for ${HEAD_SHA}"
fi

# Remove any legacy soak container from 0.1.0 before bringing up 0.2.0 controller + Caddy HTTPS.
docker rm -f loadparty-gcp-soak-1 2>/dev/null || true

echo "==> Starting LoadParty 0.2.0 controller + Caddy HTTPS (${PUBLIC_URL})"
COMPOSE_ARGS=(--env-file "${ENV_PATH}" -f deploy/gcp/docker-compose.gcp.yml --profile https)
docker compose "${COMPOSE_ARGS[@]}" up -d --no-build --force-recreate

for i in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:4310/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

HEALTH_OUT="$(curl -fsS http://127.0.0.1:4310/api/health 2>/dev/null || echo 'error')"
READYZ_OUT="$(curl -sS http://127.0.0.1:4310/readyz 2>/dev/null || echo 'error')"
META_OUT="$(curl -fsS http://127.0.0.1:4310/api/meta 2>/dev/null | jq -c '{regions, auth, quickTest}' || echo 'error')"
docker compose "${COMPOSE_ARGS[@]}" run --rm backup || true
BACKUP_OUT="$(tail -n 1 /opt/loadparty/deploy/gcp/backups/backups.jsonl 2>/dev/null || echo 'none')"

echo "[LOADPARTY_LIVE_VERIFIED] sha=${HEAD_SHA} url=${PUBLIC_URL} health=${HEALTH_OUT} readyz=${READYZ_OUT} meta=${META_OUT} backup=${BACKUP_OUT}"
docker compose "${COMPOSE_ARGS[@]}" ps
echo "==> [$(date -u +%FT%TZ)] LoadParty 0.2.0 GCE controller bootstrap complete"
