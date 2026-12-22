#!/usr/bin/env bash
# Graceful GCE shutdown script for the on-demand EU probe VM.
# Stops AND removes the probe container before poweroff so Docker never auto-starts
# a stale container on the next boot before probe-startup.sh finishes syncing.
set -u
if command -v docker >/dev/null 2>&1; then
  if [[ -f /opt/loadparty/deploy/gcp/docker-compose.probe.yml && -f /opt/loadparty/deploy/gcp/.env.probe ]]; then
    cd /opt/loadparty && docker compose --env-file deploy/gcp/.env.probe -f deploy/gcp/docker-compose.probe.yml down -t 20 || true
  fi
  docker rm -f loadparty-probe-probe-1 2>/dev/null || true
fi
