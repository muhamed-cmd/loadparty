#!/usr/bin/env bash
# Graceful GCE shutdown script for the isolated EU worker probe VM.
# Stops and removes the probe container cleanly before poweroff.
set -u
if command -v docker >/dev/null 2>&1; then
  if [[ -f /opt/loadparty/deploy/gcp/docker-compose.probe.yml && -f /opt/loadparty/deploy/gcp/.env.probe ]]; then
    cd /opt/loadparty && docker compose --env-file deploy/gcp/.env.probe -f deploy/gcp/docker-compose.probe.yml down -t 20 || true
  fi
  docker rm -f loadparty-probe-probe-1 2>/dev/null || true
fi
