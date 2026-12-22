#!/usr/bin/env bash
# Boot script for the on-demand LoadParty EU probe VM (Compute Engine, europe-west3).
#
# Runs on every boot via the `startup-script` metadata key. First boot installs Docker and
# builds the image (~5 min); later boots take the fast path (sync repo, rebuild only if the
# commit changed, start the probe container) so the probe is online ~40–60 s after start.
#
# Metadata keys:
#   lp-probe-join-token  (required) PROBE_JOIN_TOKEN of the control plane
#   lp-control-url       control plane URL reachable over the VPC (default http://10.142.0.2:4310)
#   lp-probe-region      region label (default eu)
#   lp-probe-name        probe name (default gce-eu-probe)
#   lp-max-browsers      concurrent Chromium contexts (default 60)
#   lp-idle-poweroff-minutes  failsafe self-poweroff when no browser ran for N minutes (default 60)
#   lp-repo-url / lp-repo-ref
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

LOG_FILE="/var/log/loadparty-probe-startup.log"
exec > >(tee -a "${LOG_FILE}") 2>&1
echo "==> [$(date -u +%FT%TZ)] LoadParty EU probe boot starting"

META_BASE="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
meta_get() {
  curl -fsSL -m 3 -H "Metadata-Flavor: Google" "${META_BASE}/$1" 2>/dev/null || true
}

if ! command -v docker >/dev/null 2>&1; then
  echo "==> First boot: installing Docker Engine + Compose plugin"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git gnupg jq procps >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi

# Docker bridge MTU = VPC MTU (1460) so builds never blackhole large TLS packets.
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
SYSCTL
sysctl --system >/dev/null

REPO_URL="$(meta_get lp-repo-url)"
REPO_REF="$(meta_get lp-repo-ref)"
REPO_URL="${REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${REPO_REF:-main}"
if [[ ! -f /opt/loadparty/package.json ]]; then
  echo "==> Cloning ${REPO_URL} (${REPO_REF})"
  rm -rf /opt/loadparty
  git clone --depth 1 --branch "${REPO_REF}" "${REPO_URL}" /opt/loadparty
else
  echo "==> Syncing /opt/loadparty (${REPO_REF})"
  git -C /opt/loadparty fetch --depth 1 origin "${REPO_REF}" && git -C /opt/loadparty reset --hard FETCH_HEAD || echo "WARN: git sync failed; using existing checkout"
fi
cd /opt/loadparty
HEAD_SHA="$(git rev-parse HEAD)"
BUILT_SHA="$(cat /var/lib/loadparty-built-sha 2>/dev/null || true)"
if [[ "${HEAD_SHA}" != "${BUILT_SHA}" ]] || ! docker image inspect loadparty/loadparty:local >/dev/null 2>&1; then
  echo "==> Building probe image for ${HEAD_SHA}"
  DOCKER_BUILDKIT=1 docker build --network=host -t loadparty/loadparty:local .
  echo "${HEAD_SHA}" >/var/lib/loadparty-built-sha
else
  echo "==> Image already built for ${HEAD_SHA}"
fi

JOIN_TOKEN="$(meta_get lp-probe-join-token)"
if [[ -z "${JOIN_TOKEN}" ]]; then
  echo "ERROR: metadata lp-probe-join-token is missing" >&2
  exit 1
fi
CONTROL_URL="$(meta_get lp-control-url)"
PROBE_REGION="$(meta_get lp-probe-region)"
PROBE_NAME="$(meta_get lp-probe-name)"
MAX_BROWSERS="$(meta_get lp-max-browsers)"
IDLE_POWEROFF="$(meta_get lp-idle-poweroff-minutes)"
ECHO_URL="$(meta_get lp-echo-url)"
EXTERNAL_IP="$(curl -fsS -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || true)"
ENV_PROBE="/opt/loadparty/deploy/gcp/.env.probe"
umask 077
cat >"${ENV_PROBE}" <<EOF
LP_SERVER=${CONTROL_URL:-http://10.142.0.2:4310}
LP_TOKEN=${JOIN_TOKEN}
LP_REGION=${PROBE_REGION:-eu}
LP_NAME=${PROBE_NAME:-gce-eu-probe}
LP_MAX_BROWSERS=${MAX_BROWSERS:-60}
LP_ECHO_URL=${ECHO_URL:-https://api.ipify.org?format=json}
LP_IPV4=${EXTERNAL_IP}
EOF
umask 022

# Failsafe: power off if no Chromium has run for N minutes (the control plane normally stops
# this VM after ~20 idle minutes; this only matters if the control plane is unreachable).
cat >/usr/local/bin/loadparty-idle-guard <<GUARD
#!/usr/bin/env bash
IDLE_MIN=${IDLE_POWEROFF:-60}
STATE=/run/loadparty-last-busy
NOW=\$(date +%s)
UP=\$(cut -d. -f1 /proc/uptime)
if pgrep -f 'chrome|headless_shell' >/dev/null 2>&1 || [[ ! -f \$STATE ]]; then
  echo "\$NOW" >\$STATE
  exit 0
fi
LAST=\$(cat \$STATE)
if (( NOW - LAST >= IDLE_MIN * 60 && UP >= IDLE_MIN * 60 )); then
  logger -t loadparty "no browser activity for \${IDLE_MIN} min; powering off (failsafe)"
  /sbin/shutdown -h now
fi
GUARD
chmod 755 /usr/local/bin/loadparty-idle-guard
echo '*/5 * * * * root /usr/local/bin/loadparty-idle-guard' >/etc/cron.d/loadparty-idle-guard
chmod 644 /etc/cron.d/loadparty-idle-guard

echo "==> Starting probe container (server ${CONTROL_URL:-http://10.142.0.2:4310}, region ${PROBE_REGION:-eu})"
docker compose -f deploy/gcp/docker-compose.probe.yml --env-file "${ENV_PROBE}" up -d --no-build --force-recreate

REG_OK="false"
for i in $(seq 1 30); do
  if curl -fsS -m 3 "${CONTROL_URL:-http://10.142.0.2:4310}/api/meta" | jq -e --arg r "${PROBE_REGION:-eu}" '.regions[]? | select(.region == $r and .probes >= 1)' >/dev/null 2>&1; then
    REG_OK="true"
    break
  fi
  sleep 2
done
RUNNING="$(docker inspect --format '{{.State.Running}}' loadparty-probe-probe-1 2>/dev/null || echo false)"
echo "[LOADPARTY_PROBE_READY] sha=${HEAD_SHA} region=${PROBE_REGION:-eu} maxBrowsers=${MAX_BROWSERS:-60} egress=${EXTERNAL_IP:-unknown} running=${RUNNING} registered=${REG_OK}"
echo "==> [$(date -u +%FT%TZ)] EU probe boot complete"
