#!/usr/bin/env bash
# Provision, inspect, tunnel to, or tear down LoadParty's 24/7 1-week soak VM
# on Google Cloud Compute Engine.
#
# Safety by default:
#   - `up` defaults to `--dry-run` unless `--yes` is explicitly passed.
#   - `down` refuses to delete resources unless `--yes` is explicitly passed.
#   - Uses a custom least-privilege service account (logging + monitoring only),
#     Shielded VM, OS Login, and IAP-only firewall (`35.235.240.0/20` -> tcp:22,4310)
#     unless `--domain <fqdn>` is explicitly provided for Caddy Let's Encrypt HTTPS.
#
# Usage:
#   bash deploy/gcp/provision-gce.sh up --project <PROJECT_ID> --owner-email you@example.com --dry-run
#   bash deploy/gcp/provision-gce.sh up --project <PROJECT_ID> --owner-email you@example.com --yes
#   bash deploy/gcp/provision-gce.sh status --project <PROJECT_ID>
#   bash deploy/gcp/provision-gce.sh tunnel --project <PROJECT_ID>
#   bash deploy/gcp/provision-gce.sh down --project <PROJECT_ID> --yes
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ACTION="up"
if [[ $# -gt 0 && ! "$1" =~ ^-- ]]; then
  ACTION="$1"
  shift
fi

PROJECT_ID="${GOOGLE_CLOUD_PROJECT:-${GCLOUD_PROJECT:-}}"
ZONE="${GCP_ZONE:-us-east1-b}"
INSTANCE="${GCP_INSTANCE:-loadparty-soak-vm}"
MACHINE_TYPE="${GCP_MACHINE_TYPE:-e2-standard-4}"
DISK_SIZE="${GCP_DISK_SIZE:-50GB}"
DISK_TYPE="${GCP_DISK_TYPE:-pd-balanced}"
NETWORK="${GCP_NETWORK:-default}"
SA_NAME="${GCP_SA_NAME:-loadparty-vm-sa}"
IAP_RULE="${GCP_IAP_FIREWALL_RULE:-allow-iap-loadparty}"
HTTPS_RULE="${GCP_HTTPS_FIREWALL_RULE:-allow-https-loadparty}"
TARGET_TAG="loadparty-soak"
PROBE_REGION="${PROBE_REGION:-us}"
OWNER_EMAIL="${OWNER_EMAIL:-}"
DOMAIN="${LOADPARTY_DOMAIN:-}"
REPO_URL="${LOADPARTY_REPO_URL:-https://github.com/muhamed-cmd/loadparty.git}"
REPO_REF="${LOADPARTY_REPO_REF:-main}"
SOAK_DAYS="${SOAK_DAYS:-7}"
LOCAL_PORT="${LOCAL_PORT:-4310}"
YES="false"
DRY_RUN="true"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --project=*) PROJECT_ID="${1#*=}"; shift ;;
    --zone) ZONE="$2"; shift 2 ;;
    --zone=*) ZONE="${1#*=}"; shift ;;
    --instance) INSTANCE="$2"; shift 2 ;;
    --instance=*) INSTANCE="${1#*=}"; shift ;;
    --machine-type) MACHINE_TYPE="$2"; shift 2 ;;
    --machine-type=*) MACHINE_TYPE="${1#*=}"; shift ;;
    --disk-size) DISK_SIZE="$2"; shift 2 ;;
    --disk-size=*) DISK_SIZE="${1#*=}"; shift ;;
    --owner-email) OWNER_EMAIL="$2"; shift 2 ;;
    --owner-email=*) OWNER_EMAIL="${1#*=}"; shift ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --domain=*) DOMAIN="${1#*=}"; shift ;;
    --probe-region) PROBE_REGION="$2"; shift 2 ;;
    --probe-region=*) PROBE_REGION="${1#*=}"; shift ;;
    --repo-url) REPO_URL="$2"; shift 2 ;;
    --repo-url=*) REPO_URL="${1#*=}"; shift ;;
    --repo-ref) REPO_REF="$2"; shift 2 ;;
    --repo-ref=*) REPO_REF="${1#*=}"; shift ;;
    --soak-days) SOAK_DAYS="$2"; shift 2 ;;
    --soak-days=*) SOAK_DAYS="${1#*=}"; shift ;;
    --local-port) LOCAL_PORT="$2"; shift 2 ;;
    --local-port=*) LOCAL_PORT="${1#*=}"; shift ;;
    --yes) YES="true"; DRY_RUN="false"; shift ;;
    --dry-run) DRY_RUN="true"; YES="false"; shift ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown flag: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "${PROJECT_ID}" ]]; then
  PROJECT_ID="$(gcloud config list --format='value(core.project)' --quiet 2>/dev/null || true)"
fi
if [[ -z "${PROJECT_ID}" ]]; then
  if [[ "${DRY_RUN}" == "true" ]]; then
    PROJECT_ID="<YOUR_GCP_PROJECT_ID>"
  else
    echo "ERROR: Set --project <PROJECT_ID> (or GOOGLE_CLOUD_PROJECT)." >&2
    exit 2
  fi
fi

# Under injected token auth, pass --billing-project on project-scoped gcloud commands
# (omitted on `gcloud projects` and `gcloud services` per Google Cloud auth rules).
BILLING_ARGS=()
if [[ -n "${CLOUDSDK_AUTH_ACCESS_TOKEN:-}${CLOUDSDK_AUTH_ACCESS_TOKEN_FILE:-}" ]]; then
  BILLING_ARGS=("--billing-project=${PROJECT_ID}")
fi

SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

run_or_print() {
  if [[ "${DRY_RUN}" == "true" ]]; then
    printf '  [dry-run] '
    printf '%q ' "$@"
    printf '\n'
  else
    CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF "$@"
  fi
}

case "${ACTION}" in
  up)
    if [[ -z "${OWNER_EMAIL}" ]]; then
      if [[ "${DRY_RUN}" == "true" ]]; then
        OWNER_EMAIL="you@example.com"
      else
        echo "ERROR: --owner-email <email> is required for private 24/7 mode." >&2
        exit 2
      fi
    fi

    DEV_AUTH_CODE="${DEV_AUTH_CODE:-$(openssl rand -hex 24)}"
    PROBE_JOIN_TOKEN="${PROBE_JOIN_TOKEN:-$(openssl rand -hex 24)}"
    SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
    BIND_HOST="0.0.0.0"
    PUBLIC_URL="http://localhost:${LOCAL_PORT}"
    TAGS="${TARGET_TAG}"
    if [[ -n "${DOMAIN}" ]]; then
      BIND_HOST="127.0.0.1"
      PUBLIC_URL="https://${DOMAIN}"
      TAGS="${TARGET_TAG},loadparty-https"
    fi

    echo "================================================================"
    echo "LoadParty GCE 24/7 1-Week Soak Deployment Plan"
    echo "  Mode:         $([[ "${DRY_RUN}" == "true" ]] && echo "DRY-RUN (pass --yes to execute)" || echo "LIVE EXECUTION")"
    echo "  Project:      ${PROJECT_ID}"
    echo "  Instance:     ${INSTANCE} (${MACHINE_TYPE}, ${DISK_SIZE} ${DISK_TYPE}) in ${ZONE}"
    echo "  Owner email:  ${OWNER_EMAIL}"
    echo "  Access mode:  $([[ -n "${DOMAIN}" ]] && echo "HTTPS via Caddy (${PUBLIC_URL}) + IAP SSH" || echo "Private IAP TCP tunnel (${PUBLIC_URL}, zero public ports)")"
    echo "  Service acct: ${SA_EMAIL} (logging.logWriter + monitoring.metricWriter)"
    echo "================================================================"

    echo "==> 1. Ensure Compute Engine, IAM & IAP TCP forwarding APIs are enabled"
    run_or_print gcloud services enable compute.googleapis.com iam.googleapis.com iap.googleapis.com \
      --project="${PROJECT_ID}" --quiet

    echo "==> 2. Ensure least-privilege VM service account exists"
    if [[ "${DRY_RUN}" == "true" ]] || ! gcloud iam service-accounts describe "${SA_EMAIL}" \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --format="value(email)" --quiet >/dev/null 2>&1; then
      run_or_print gcloud iam service-accounts create "${SA_NAME}" \
        --display-name="LoadParty Soak VM Service Account" \
        --description="Least-privilege identity for LoadParty 24/7 soak GCE VM" \
        --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --quiet
    fi

    for ROLE in roles/logging.logWriter roles/monitoring.metricWriter; do
      if [[ "${DRY_RUN}" == "true" ]]; then
        run_or_print gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
          --member="serviceAccount:${SA_EMAIL}" \
          --role="${ROLE}" \
          --format="none" \
          --quiet
      else
        for ATTEMPT in 1 2 3 4 5; do
          if CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
            --member="serviceAccount:${SA_EMAIL}" \
            --role="${ROLE}" \
            --format="none" \
            --quiet; then
            break
          fi
          if [[ "${ATTEMPT}" -eq 5 ]]; then
            echo "ERROR: Failed to bind ${ROLE} to ${SA_EMAIL} after 5 attempts." >&2
            exit 1
          fi
          sleep 3
        done
      fi
    done

    # Note: In Google Cloud IAM, roles/owner does NOT include iap.tunnelInstances.accessViaIAP;
    # explicitly grant roles/iap.tunnelResourceAccessor so OWNER_EMAIL can open IAP TCP tunnels.
    if [[ "${OWNER_EMAIL}" == *"@"* ]]; then
      run_or_print gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
        --member="user:${OWNER_EMAIL}" \
        --role="roles/iap.tunnelResourceAccessor" \
        --format="none" \
        --quiet
    fi

    echo "==> 3. Ensure VPC firewall rule allows Google Cloud IAP (35.235.240.0/20 -> tcp:22,tcp:4310)"
    if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute firewall-rules describe "${IAP_RULE}" \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --format="value(name)" --quiet >/dev/null 2>&1; then
      run_or_print gcloud compute firewall-rules create "${IAP_RULE}" \
        --network="${NETWORK}" \
        --direction=INGRESS \
        --action=ALLOW \
        --rules=tcp:22,tcp:4310 \
        --source-ranges=35.235.240.0/20 \
        --target-tags="${TARGET_TAG}" \
        --description="Allow Google Cloud IAP SSH and TCP tunnel forwarding to LoadParty soak VM" \
        --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --quiet
    fi

    if [[ -n "${DOMAIN}" ]]; then
      echo "==> 3b. Ensure VPC firewall rule allows HTTPS/HTTP for Caddy (${DOMAIN})"
      if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute firewall-rules describe "${HTTPS_RULE}" \
        --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --format="value(name)" --quiet >/dev/null 2>&1; then
        run_or_print gcloud compute firewall-rules create "${HTTPS_RULE}" \
          --network="${NETWORK}" \
          --direction=INGRESS \
          --action=ALLOW \
          --rules=tcp:80,tcp:443,udp:443 \
          --source-ranges=0.0.0.0/0 \
          --target-tags=loadparty-https \
          --description="Allow HTTP/HTTPS to LoadParty Caddy reverse proxy" \
          --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" --quiet
      fi
    fi

    echo "==> 4. Create Shielded Ubuntu 24.04 LTS GCE VM (${INSTANCE})"
    METADATA_CSV="enable-oslogin=TRUE,lp-owner-email=${OWNER_EMAIL},lp-dev-auth-code=${DEV_AUTH_CODE},lp-probe-join-token=${PROBE_JOIN_TOKEN},lp-session-secret=${SESSION_SECRET},lp-public-url=${PUBLIC_URL},lp-domain=${DOMAIN},lp-probe-region=${PROBE_REGION},lp-bind-host=${BIND_HOST},lp-repo-url=${REPO_URL},lp-repo-ref=${REPO_REF},lp-soak-days=${SOAK_DAYS}"
    run_or_print gcloud compute instances create "${INSTANCE}" \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" \
      --zone="${ZONE}" \
      --machine-type="${MACHINE_TYPE}" \
      --network="${NETWORK}" \
      --image-project=ubuntu-os-cloud \
      --image-family=ubuntu-2404-lts-amd64 \
      --boot-disk-size="${DISK_SIZE}" \
      --boot-disk-type="${DISK_TYPE}" \
      --service-account="${SA_EMAIL}" \
      --scopes=https://www.googleapis.com/auth/logging.write,https://www.googleapis.com/auth/monitoring.write \
      --shielded-secure-boot \
      --shielded-vtpm \
      --shielded-integrity-monitoring \
      --tags="${TAGS}" \
      --labels=app=loadparty,role=soak \
      --metadata="${METADATA_CSV}" \
      --metadata-from-file="startup-script=${SCRIPT_DIR}/startup.sh" \
      --format="json(name,zone,status,networkInterfaces[0].accessConfigs[0].natIP)" \
      --quiet

    echo ""
    if [[ "${DRY_RUN}" == "true" ]]; then
      echo "Dry run complete. Re-run with --yes after confirming project, IAM, firewall, and VM billing."
    else
      CREDENTIALS_OUT="${SCRIPT_DIR}/.credentials-${INSTANCE}.txt"
      umask 077
      cat >"${CREDENTIALS_OUT}" <<EOF
PROJECT_ID=${PROJECT_ID}
ZONE=${ZONE}
INSTANCE=${INSTANCE}
PUBLIC_URL=${PUBLIC_URL}
OWNER_EMAIL=${OWNER_EMAIL}
DEV_AUTH_CODE=${DEV_AUTH_CODE}
PROBE_JOIN_TOKEN=${PROBE_JOIN_TOKEN}
EOF
      echo "Provisioned ${INSTANCE}! Owner credentials saved locally (mode 600) to: ${CREDENTIALS_OUT}"
      echo ""
      echo "Wait ~4-6 minutes for first-boot Docker + Chromium build, then open a private IAP tunnel:"
      echo "  gcloud compute start-iap-tunnel ${INSTANCE} 4310 --local-host-port=localhost:${LOCAL_PORT} --zone=${ZONE} --project=${PROJECT_ID} --quiet"
      echo "Then open ${PUBLIC_URL} and sign in with:"
      echo "  Email:       ${OWNER_EMAIL}"
      echo "  Access code: (see ${CREDENTIALS_OUT})"
      echo ""
      echo "Inspect startup progress via IAP SSH:"
      echo "  gcloud compute ssh ${INSTANCE} --zone=${ZONE} --project=${PROJECT_ID} --tunnel-through-iap --command='sudo tail -n 40 /var/log/loadparty-startup.log' --quiet"
      echo ""
      echo "Teardown after your 7-day test (stops billing immediately):"
      echo "  bash deploy/gcp/provision-gce.sh down --project ${PROJECT_ID} --zone ${ZONE} --instance ${INSTANCE} --yes"
    fi
    ;;

  status)
    gcloud compute instances list \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" \
      --filter="name=${INSTANCE}" \
      --limit=5 \
      --format="json(name,zone,machineType.basename(),status,networkInterfaces[0].accessConfigs[0].natIP)" \
      --quiet
    ;;

  tunnel)
    echo "Starting IAP TCP tunnel -> http://localhost:${LOCAL_PORT} (Ctrl+C to stop)"
    exec gcloud compute start-iap-tunnel "${INSTANCE}" 4310 \
      --local-host-port="localhost:${LOCAL_PORT}" \
      --zone="${ZONE}" \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" \
      --quiet
    ;;

  down)
    if [[ "${YES}" != "true" ]]; then
      echo "Refusing to delete ${INSTANCE} without --yes. Preview:"
      echo "  gcloud compute instances delete ${INSTANCE} --zone=${ZONE} --project=${PROJECT_ID} --quiet"
      exit 2
    fi
    CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud compute instances delete "${INSTANCE}" \
      --zone="${ZONE}" \
      --project="${PROJECT_ID}" "${BILLING_ARGS[@]}" \
      --quiet
    echo "Deleted GCE instance ${INSTANCE} in ${ZONE}."
    ;;

  *)
    echo "Unknown action: ${ACTION} (expected: up | status | tunnel | down)" >&2
    exit 2
    ;;
esac
