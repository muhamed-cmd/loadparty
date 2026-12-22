#!/usr/bin/env bash
# Provision the on-demand EU probe VM (europe-west3-a) for one-click "50 EU visitors".
#
# Creates an e2-standard-8 VM in Frankfurt, attaches probe-startup.sh and probe-shutdown.sh,
# and grants the control plane's service account instance-scoped compute.instanceAdmin.v1
# ONLY on this VM so the control plane can start it on click and stop it when idle.
#
# Usage:
#   PROJECT_ID=loadparty-soak-2026 PROBE_JOIN_TOKEN=<token> bash deploy/gcp/provision-eu-probe.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?PROJECT_ID is required}"
PROBE_JOIN_TOKEN="${PROBE_JOIN_TOKEN:?PROBE_JOIN_TOKEN is required}"
INSTANCE="${EU_INSTANCE:-loadparty-eu-probe}"
ZONE="${EU_ZONE:-europe-west3-a}"
MACHINE_TYPE="${EU_MACHINE_TYPE:-e2-standard-8}"
DISK_SIZE="${EU_DISK_SIZE:-40GB}"
CONTROL_URL="${CONTROL_URL:-http://10.142.0.2:4310}"
SA_EMAIL="${SA_EMAIL:-loadparty-vm-sa@${PROJECT_ID}.iam.gserviceaccount.com}"
REPO_URL="${REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${REPO_REF:-main}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "==> Creating EU probe VM ${INSTANCE} (${MACHINE_TYPE}, ${ZONE}) in ${PROJECT_ID}"
gcloud compute instances create "${INSTANCE}" \
  --project="${PROJECT_ID}" \
  --billing-project="${PROJECT_ID}" \
  --zone="${ZONE}" \
  --machine-type="${MACHINE_TYPE}" \
  --boot-disk-size="${DISK_SIZE}" \
  --boot-disk-type=pd-balanced \
  --image-family=ubuntu-2404-lts-amd64 \
  --image-project=ubuntu-os-cloud \
  --service-account="${SA_EMAIL}" \
  --scopes=https://www.googleapis.com/auth/logging.write,https://www.googleapis.com/auth/monitoring.write \
  --tags=loadparty-eu-probe \
  --metadata="enable-oslogin=TRUE,lp-control-url=${CONTROL_URL},lp-probe-join-token=${PROBE_JOIN_TOKEN},lp-probe-region=eu,lp-probe-name=gce-eu-probe,lp-max-browsers=60,lp-repo-url=${REPO_URL},lp-repo-ref=${REPO_REF}" \
  --metadata-from-file="startup-script=${SCRIPT_DIR}/probe-startup.sh,shutdown-script=${SCRIPT_DIR}/probe-shutdown.sh" \
  --quiet

echo "==> Granting ${SA_EMAIL} roles/compute.instanceAdmin.v1 on ${INSTANCE} ONLY"
gcloud compute instances add-iam-policy-binding "${INSTANCE}" \
  --project="${PROJECT_ID}" \
  --billing-project="${PROJECT_ID}" \
  --zone="${ZONE}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/compute.instanceAdmin.v1" \
  --quiet

echo "==> Provisioned ${INSTANCE}. First boot will install Docker & build the image (~5 min)."
echo "    Track progress: gcloud compute instances get-serial-port-output ${INSTANCE} --zone=${ZONE} --project=${PROJECT_ID}"
