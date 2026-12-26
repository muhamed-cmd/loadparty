#!/usr/bin/env bash
# No credentials, gcloud, paid operations or firewall changes. Unknown or confirmation flags fail closed.
set -euo pipefail
exec node "$(dirname "$0")/../../infra/gcp-crowd.mjs" "$@"
