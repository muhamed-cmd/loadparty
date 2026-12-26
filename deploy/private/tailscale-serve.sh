#!/usr/bin/env bash
# Publish the loopback-only LoadParty app to YOUR TAILNET over HTTPS.
# Uses Tailscale Serve (tailnet-only) — never `tailscale funnel` (that is public).
#
#   sudo bash deploy/private/tailscale-serve.sh
#
# Requires: app running on 127.0.0.1:${PORT:-4310}; MagicDNS + HTTPS enabled in
# the Tailscale admin console (DNS page). Serve config persists across reboots.
set -euo pipefail
PORT="${PORT:-4310}"
if ! command -v tailscale >/dev/null 2>&1; then
  echo "tailscale not found — provision an approved client before use" >&2
  exit 1
fi
SUDO=""
if [[ "${EUID}" -ne 0 ]]; then SUDO="sudo"; fi
$SUDO tailscale serve --bg --https=443 "http://127.0.0.1:${PORT}"
echo
echo "==> Tailscale Serve status (tailnet-only; NOT exposed to the internet):"
$SUDO tailscale serve status || true
DNS=""
if command -v python3 >/dev/null 2>&1; then
  DNS="$($SUDO tailscale status --json 2>/dev/null | python3 -c 'import sys,json; print((json.load(sys.stdin).get("Self",{}).get("DNSName") or "").rstrip("."))' 2>/dev/null || true)"
fi
if [[ -n "${DNS}" ]]; then
  echo
  echo "Private URL: https://${DNS}"
  echo "Use this as PUBLIC_URL in the protected controller env file (then restart the app)."
else
  echo "Run 'tailscale status' to see this machine's MagicDNS name; URL is https://<name>.<tailnet>.ts.net"
fi
