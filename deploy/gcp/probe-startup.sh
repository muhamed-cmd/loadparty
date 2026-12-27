#!/usr/bin/env bash
# Idempotent GCE boot script for the LoadParty 0.2.0 isolated EU worker probe (europe-west3).
#
# Runs with LOADPARTY_ISOLATION_ATTESTED=1, an encrypted worker-owned outbox
# (/var/lib/loadparty-outbox, 0700, UID 1000), 4 GB /dev/shm, and HTTPS controller connection.
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

LOG_FILE="/var/log/loadparty-probe-startup.log"
exec > >(tee -a "${LOG_FILE}") 2>&1
echo "==> [$(date -u +%FT%TZ)] LoadParty 0.2.0 EU probe boot starting"

META_BASE="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
meta_get() {
  curl -fsSL -m 3 -H "Metadata-Flavor: Google" "${META_BASE}/$1" 2>/dev/null || true
}

if ! command -v docker >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git gnupg jq openssl procps >/dev/null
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
net.ipv4.ip_local_port_range=10240 65000
kernel.apparmor_restrict_unprivileged_userns=0
SYSCTL
sysctl --system >/dev/null || true

# Persistent private worker outbox directory (strictly 0700 and owned by UID 1000 node).
mkdir -p /var/lib/loadparty-outbox
find /var/lib/loadparty-outbox -maxdepth 1 -name '*.pending' -mmin +5 -delete 2>/dev/null || true
chown 1000:1000 /var/lib/loadparty-outbox
chmod 700 /var/lib/loadparty-outbox

OUTBOX_KEY_FILE="/etc/loadparty-probe-outbox.key"
if [[ ! -f "${OUTBOX_KEY_FILE}" ]]; then
  umask 077
  openssl rand -hex 32 >"${OUTBOX_KEY_FILE}"
  umask 022
fi
OUTBOX_KEY="$(tr -d '\r\n' <"${OUTBOX_KEY_FILE}")"

REPO_URL="$(meta_get lp-repo-url)"
REPO_REF="$(meta_get lp-repo-ref)"
REPO_URL="${REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${REPO_REF:-main}"
if [[ ! -f /opt/loadparty/package.json ]]; then
  rm -rf /opt/loadparty
  git clone --depth 1 --branch "${REPO_REF}" "${REPO_URL}" /opt/loadparty
else
  git -C /opt/loadparty fetch --depth 1 origin "${REPO_REF}" && git -C /opt/loadparty reset --hard FETCH_HEAD || echo "WARN: git sync failed; using existing checkout"
fi
cd /opt/loadparty
HEAD_SHA="$(git rev-parse HEAD)"
BUILT_SHA="$(cat /var/lib/loadparty-built-sha 2>/dev/null || true)"
if [[ "${HEAD_SHA}" != "${BUILT_SHA}" ]] || ! docker image inspect loadparty/loadparty:local >/dev/null 2>&1; then
  echo "==> Building LoadParty 0.2.0 probe image for ${HEAD_SHA}"
  DOCKER_BUILDKIT=1 docker build --network=host -t loadparty/loadparty:local .
  echo "${HEAD_SHA}" >/var/lib/loadparty-built-sha
else
  echo "==> Image already built for ${HEAD_SHA}"
fi

JOIN_TOKEN="$(meta_get lp-probe-join-token)"
CONTROL_URL="$(meta_get lp-control-url)"
if [[ -z "${JOIN_TOKEN}" || -z "${CONTROL_URL}" ]]; then
  echo "ERROR: metadata lp-probe-join-token and lp-control-url (https://...) are required" >&2
  exit 1
fi
PROBE_REGION="$(meta_get lp-probe-region)"
PROBE_NAME="$(meta_get lp-probe-name)"
MAX_BROWSERS="$(meta_get lp-max-browsers)"
ECHO_URL="$(meta_get lp-echo-url)"
EXTERNAL_IP="$(curl -fsS -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || true)"

ENV_PROBE="/opt/loadparty/deploy/gcp/.env.probe"
umask 077
cat >"${ENV_PROBE}" <<EOF
LOADPARTY_API_URL=${CONTROL_URL}
PROBE_JOIN_TOKEN=${JOIN_TOKEN}
PROBE_REGION=${PROBE_REGION:-eu}
PROBE_NAME=${PROBE_NAME:-gce-eu-probe}
PROBE_MAX_BROWSERS=${MAX_BROWSERS:-60}
PROBE_ECHO_URL=${ECHO_URL:-https://api.ipify.org?format=json}
PROBE_IPV4=${EXTERNAL_IP}
PROBE_OUTBOX_KEY=${OUTBOX_KEY}
EOF
umask 022

# Remove legacy idle poweroff cron from 0.1.0 so the dedicated 0.2.0 EU worker stays online 24/7.
rm -f /etc/cron.d/loadparty-idle-guard /usr/local/bin/loadparty-idle-guard

echo "==> Starting LoadParty 0.2.0 EU probe container (controller ${CONTROL_URL}, region ${PROBE_REGION:-eu})"
docker compose -f deploy/gcp/docker-compose.probe.yml --env-file "${ENV_PROBE}" up -d --no-build --force-recreate

REG_OK="false"
for i in $(seq 1 45); do
  if curl -fsS -m 5 "${CONTROL_URL}/readyz" | jq -e '.ok == true' >/dev/null 2>&1; then
    REG_OK="true"
    break
  fi
  sleep 2
done
RUNNING="$(docker inspect --format '{{.State.Running}}' loadparty-probe-probe-1 2>/dev/null || echo false)"
echo "[LOADPARTY_PROBE_READY] sha=${HEAD_SHA} region=${PROBE_REGION:-eu} maxBrowsers=${MAX_BROWSERS:-60} egress=${EXTERNAL_IP:-unknown} running=${RUNNING} readyz=${REG_OK}"
echo "==> [$(date -u +%FT%TZ)] LoadParty 0.2.0 EU probe boot complete"
