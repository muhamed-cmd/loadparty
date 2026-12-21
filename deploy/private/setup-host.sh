#!/usr/bin/env bash
# One-time Ubuntu 24.04 bootstrap for the private LoadParty box (16 GB / 8 vCPU).
# Installs Docker, Tailscale, 4 GB swap, unattended security updates and prepares
# directories. It does NOT open firewall ports or start Tailscale (runbook steps).
#
#   sudo bash deploy/private/setup-host.sh
#
set -euo pipefail
if [[ "${EUID}" -ne 0 ]]; then echo "Run with sudo: sudo bash $0" >&2; exit 1; fi
if [[ -r /etc/os-release ]]; then . /etc/os-release; echo "==> Host: ${PRETTY_NAME:-unknown} ($(uname -m))"; fi
if [[ "$(uname -m)" != "aarch64" && "$(uname -m)" != "x86_64" ]]; then echo "Unsupported arch $(uname -m)" >&2; exit 1; fi

export DEBIAN_FRONTEND=noninteractive
echo "==> Base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg jq ufw unattended-upgrades python3 >/dev/null

echo "==> Docker Engine"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker
docker --version
if [[ -n "${SUDO_USER:-}" ]]; then
  usermod -aG docker "${SUDO_USER}" || true
  echo "    added ${SUDO_USER} to the docker group (log out/in to use docker without sudo)"
fi

echo "==> Tailscale"
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
systemctl enable --now tailscaled
tailscale version | head -1

echo "==> 4 GB swap (headroom for 40 Chromium contexts)"
if ! swapon --show | grep -q .; then
  if [[ ! -f /swapfile ]]; then
    fallocate -l 4G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "    swap enabled"
else
  echo "    swap already present"
fi

echo "==> Kernel / sysctl tweaks"
cat >/etc/sysctl.d/99-loadparty.conf <<'SYSCTL'
vm.swappiness=10
fs.file-max=2097152
SYSCTL
sysctl --system >/dev/null

echo "==> Unattended security updates (no automatic reboot — reboot manually between runs)"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT
systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true

echo "==> Directories"
mkdir -p /opt/loadparty /opt/loadparty/deploy/private/soak-data /opt/loadparty/deploy/private/backups
if [[ -n "${SUDO_USER:-}" ]]; then
  chown -R "${SUDO_USER}:${SUDO_USER}" /opt/loadparty || true
fi
chown -R 1000:1000 /opt/loadparty/deploy/private/soak-data /opt/loadparty/deploy/private/backups
chmod 755 /opt/loadparty/deploy/private/soak-data /opt/loadparty/deploy/private/backups

cat <<'NEXT'

==> Host bootstrap complete. Next (see docs/PRIVATE-24X7.md):
  1. Copy this repo to /opt/loadparty (rsync/scp or git clone).
  2. cd /opt/loadparty && cp deploy/private/.env.private.example deploy/private/.env
     Fill OWNER_EMAIL, DEV_AUTH_CODE, PROBE_JOIN_TOKEN, PUBLIC_URL (and SESSION_SECRET).
     Generate secrets:  openssl rand -hex 24
  3. sudo tailscale up --ssh --hostname=loadparty
     (open the printed login URL; enable MagicDNS + HTTPS Certificates in the Tailscale admin console DNS page)
  4. Get the private URL:  tailscale status --json | python3 -c 'import sys,json;print("https://"+json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'
     Put that URL in deploy/private/.env as PUBLIC_URL.
  5. Test SSH over Tailscale from your laptop:  tailscale ssh root@loadparty
  6. Lock the firewall (only Tailscale + optional direct UDP 41641):
       sudo ufw default deny incoming
       sudo ufw default allow outgoing
       sudo ufw allow in on tailscale0
       sudo ufw allow 41641/udp
       sudo ufw --force enable
     Do NOT open 22/80/443/4310 publicly. Verify you still have SSH via Tailscale BEFORE closing your current session.
  7. Start the stack:  cd /opt/loadparty && docker compose -f deploy/private/docker-compose.private.yml up -d --build
  8. Publish to your tailnet only:  sudo bash deploy/private/tailscale-serve.sh
  9. Open the URL on a device in your tailnet, sign in with OWNER_EMAIL + DEV_AUTH_CODE.

NEXT
