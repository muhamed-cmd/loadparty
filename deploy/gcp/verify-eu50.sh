#!/usr/bin/env bash
# Evaluate evidence already collected on a controlled fixture. Does not contact a third party.
set -euo pipefail
: "${EXPECTED_BUILD:?}" "${EXPECTED_RUN:?}" "${EXPECTED_WORKER:?}" "${1:?Supply evidence file}"
jq -e --arg build "$EXPECTED_BUILD" --arg run "$EXPECTED_RUN" --arg worker "$EXPECTED_WORKER" '
 .build == $build and .registration.worker == $worker and .registration.active == true and
 .health.ready == true and .auth.anonymousDenied == true and .auth.wrongOwnerDenied == true and
 .backup.integrity == "ok" and .soak.accepted == true and .run.id == $run and
 .run.status == "completed" and .report.run.id == $run and .report.summary.sessions == 50 and
 .report.summary.visitorsRequested == 50 and .report.summary.pageSuccessRate == 1 and
 .report.method.probeRegions == ["EU"] and (.observations|length)==50 and
 ([.observations[].visitor]|unique|length)==50 and
 all(.observations[]; .worker == $worker and .attempts == 1 and .run == $run)
 ' "$1" >/dev/null || { echo '{"accepted":false}' >&2; exit 1; }
echo '{"accepted":true,"scope":"provided-evidence-only"}'
