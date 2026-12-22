#!/usr/bin/env bash
# One-click "50 EU visitors" end-to-end check, run ON the control VM against its own API
# exactly the way the button does it: sign in as the owner, POST /api/quick-test with
# preset=eu50 (following 202 "warming" answers while the EU VM boots), then wait for the
# run and print the app's own result as one JSON line for the serial console.
#
#   sudo bash /opt/loadparty/deploy/gcp/verify-eu50.sh https://webhook.site/<uuid>
#
# Pair it with a third-party request log (e.g. webhook.site) to cross-check the numbers.
set -uo pipefail

TARGET_URL="${1:?usage: verify-eu50.sh TARGET_URL}"
API="${LOADPARTY_API:-http://127.0.0.1:4310}"
ENV_PATH="${ENV_PATH:-/opt/loadparty/deploy/gcp/.env}"
OWNER="$(grep -m1 '^OWNER_EMAIL=' "${ENV_PATH}" | cut -d= -f2-)"
CODE="$(grep -m1 '^DEV_AUTH_CODE=' "${ENV_PATH}" | cut -d= -f2-)"
JAR="$(mktemp)"
trap 'rm -f "${JAR}"' EXIT

result() {
  echo "[LOADPARTY_EU50_RESULT] $1"
}

if [[ "${TARGET_URL}" == "auto:webhook.site" ]]; then
  WH_JSON="$(curl -fsS -X POST https://webhook.site/token \
    -H 'accept: application/json' \
    -H 'content-type: application/json' \
    -d '{"default_status":200,"default_content":"<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><link rel=\"icon\" href=\"data:,\"><title>LoadParty EU50 Proof</title></head><body><h1>LoadParty EU50 Proof</h1><p>Third-party verified Chrome view.</p></body></html>","default_content_type":"text/html; charset=utf-8"}')"
  WH_UUID="$(jq -r '.uuid // empty' <<<"${WH_JSON}")"
  if [[ -z "${WH_UUID}" ]]; then
    result '{"ok":false,"stage":"webhook-create"}'
    exit 1
  fi
  TARGET_URL="https://webhook.site/${WH_UUID}"
  echo "[eu50] created third-party target ${TARGET_URL}"
fi

LOGIN_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -c "${JAR}" -H 'content-type: application/json' \
  -d "$(jq -nc --arg e "${OWNER}" --arg c "${CODE}" '{email:$e,code:$c}')" "${API}/api/auth/dev")"
if [[ "${LOGIN_STATUS}" != "200" ]]; then
  result "$(jq -nc --arg s "${LOGIN_STATUS}" '{ok:false,stage:"login",http:$s}')"
  exit 1
fi

T0="$(date +%s)"
RUN_ID=""
ATTEMPTS=0
while (( $(date +%s) - T0 < 480 )); do
  ATTEMPTS=$((ATTEMPTS + 1))
  RESP="$(curl -sS -b "${JAR}" -w '\n%{http_code}' -H 'content-type: application/json' \
    -d "$(jq -nc --arg u "${TARGET_URL}" '{url:$u,preset:"eu50"}')" "${API}/api/quick-test")"
  HTTP="$(tail -n1 <<<"${RESP}")"
  BODY="$(sed '$d' <<<"${RESP}")"
  echo "[eu50] t+$(( $(date +%s) - T0 ))s HTTP ${HTTP} $(jq -c '{status,fleet,message,error,run:(.run.id // null)}' <<<"${BODY}" 2>/dev/null || echo "${BODY:0:200}")"
  case "${HTTP}" in
    201)
      RUN_ID="$(jq -r '.run.id' <<<"${BODY}")"
      break
      ;;
    202)
      sleep "$(jq -r '.retryAfterSeconds // 5' <<<"${BODY}")"
      ;;
    409 | 429 | 503)
      sleep 5
      ;;
    *)
      result "$(jq -nc --arg h "${HTTP}" --arg b "${BODY:0:300}" '{ok:false,stage:"create",http:$h,body:$b}')"
      exit 1
      ;;
  esac
done
if [[ -z "${RUN_ID}" ]]; then
  result '{"ok":false,"stage":"warmup-timeout"}'
  exit 1
fi
WARM_S=$(( $(date +%s) - T0 ))

DETAIL=""
T1="$(date +%s)"
while (( $(date +%s) - T1 < 300 )); do
  DETAIL="$(curl -sS -b "${JAR}" "${API}/api/runs/${RUN_ID}")"
  STATUS="$(jq -r '.run.status // empty' <<<"${DETAIL}")"
  if [[ "${STATUS}" == "completed" || "${STATUS}" == "aborted" || "${STATUS}" == "failed" ]]; then
    break
  fi
  sleep 3
done
RUN_S=$(( $(date +%s) - T1 ))

result "$(jq -c --arg url "${TARGET_URL}" --argjson warm "${WARM_S}" --argjson runs "${RUN_S}" --argjson attempts "${ATTEMPTS}" '{
  ok: (.run.status == "completed" and (.report.summary.sessions // 0) == (.report.summary.visitorsRequested // -1) and (.report.summary.pageSuccessRate // 0) == 1),
  runId: .run.id,
  slug: .run.slug,
  target: $url,
  clicks: $attempts,
  warmupSeconds: $warm,
  runSeconds: $runs,
  status: .run.status,
  verdict: .run.verdict,
  error: .run.error,
  visitorsRequested: .report.summary.visitorsRequested,
  sessions: .report.summary.sessions,
  pageSuccessRate: .report.summary.pageSuccessRate,
  cleanSessions: .report.summary.cleanSessions,
  failedRequests: .report.summary.failedRequests,
  jsErrors: .report.summary.jsErrors,
  p95TtfbMs: .report.summary.ttfb.p95,
  peakActive: .report.summary.peakActive,
  regions: .report.provenance.regions,
  egressIps: [.report.provenance.ips[]?.ip]
}' <<<"${DETAIL}" 2>/dev/null || echo '{"ok":false,"stage":"parse"}')"
