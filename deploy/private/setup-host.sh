#!/usr/bin/env bash
# Read-only host prerequisite check. Install packages through the operator's approved source.
set -euo pipefail
for cmd in docker jq openssl; do
  command -v "$cmd" >/dev/null || { echo "Missing prerequisite $cmd" >&2; exit 1; }
done
docker compose version
echo 'Tools present. Complete the isolation and readiness checks in docs/OPERATIONS.md.'
