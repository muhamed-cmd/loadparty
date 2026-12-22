#!/usr/bin/env bash
# Graceful GCE shutdown script for the on-demand EU probe VM.
# Stops the probe container cleanly before poweroff so Docker's restart policy
# never auto-starts a stale container on the next boot before probe-startup.sh runs.
set -u
if command -v docker >/dev/null 2>&1 && [[ -f /opt/loadparty/deploy/gcp/docker-compose.probe.yml ]]; then
  cd /opt/loadparty || exit 0
  docker compose -f deploy/gcp/docker-compose.probe.yml stop -t 20 || true
fi
