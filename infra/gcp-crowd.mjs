#!/usr/bin/env node
/**
 * Launch, inspect, or destroy an ephemeral Google Cloud Compute Engine Spot VM
 * Crowd fleet — one probe per VM, giving up to 40 unique public IPv4s across
 * US, EU, and APAC regions.
 *
 * Replaces `infra/vultr-crowd.mjs` with native Google Cloud Spot VMs
 * (`--provisioning-model=SPOT --instance-termination-action=DELETE`).
 *
 * Requirements:
 *   - `gcloud` CLI (`>= 595.0.0`) authenticated to your GCP project
 *   - `GOOGLE_CLOUD_PROJECT` (or `--project <id>`)
 *   - `LOADPARTY_SERVER` (HTTPS URL of your LoadParty control plane)
 *   - `PROBE_JOIN_TOKEN` (must match the control plane's PROBE_JOIN_TOKEN)
 *   - Optional `LOADPARTY_IMAGE` (pre-built container image in Artifact Registry / GHCR / Docker Hub)
 *     or `GCP_SOURCE_SNAPSHOT` (custom GCE snapshot with Docker + LoadParty preloaded for ~45s boot;
 *     without either, each Spot VM clones `LOADPARTY_REPO_URL` and builds locally in ~3–5 min).
 *
 * Usage:
 *   node infra/gcp-crowd.mjs up --count 40 --dry-run
 *   node infra/gcp-crowd.mjs up --count 40 --project my-gcp-project --yes
 *   node infra/gcp-crowd.mjs status --project my-gcp-project
 *   node infra/gcp-crowd.mjs down --project my-gcp-project --yes
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'help';
const flag = (name, fallback) => {
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : 'true') : fallback;
};
const has = (name) => args.includes(`--${name}`) || args.some((a) => a.startsWith(`--${name}=`));

const count = Number(flag('count', '40'));
const yes = has('yes');
const explicitDryRun = has('dry-run');
const machineType = flag('machine-type', process.env.GCP_CROWD_MACHINE_TYPE || 'e2-medium');
const zones = flag('zones', process.env.GCP_CROWD_ZONES || 'us-east1-b,us-west1-b,europe-west1-b,europe-west4-a,asia-east1-b')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const serviceAccount = flag('service-account', process.env.GCP_CROWD_SERVICE_ACCOUNT || '').trim();
const sourceSnapshot = flag('source-snapshot', process.env.GCP_SOURCE_SNAPSHOT || '').trim();
const server = (flag('server', process.env.LOADPARTY_SERVER || process.env.LOADPARTY_API_URL || 'https://loadparty.example.com') || '').replace(/\/+$/, '');
const joinToken = flag('token', process.env.PROBE_JOIN_TOKEN || 'change-me-probe-token');
const image = (flag('image', process.env.LOADPARTY_IMAGE || '') || '').trim();
const repoUrl = (flag('repo-url', process.env.LOADPARTY_REPO_URL || 'https://github.com/muhamed-cmd/loadparty.git') || '').trim();
const repoRef = (flag('repo-ref', process.env.LOADPARTY_REPO_REF || 'main') || '').trim();

function detectProject() {
  const fromFlagOrEnv = (flag('project', process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || '') || '').trim();
  if (fromFlagOrEnv) return fromFlagOrEnv;
  try {
    return execFileSync('gcloud', ['config', 'list', '--format=value(core.project)', '--quiet'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

const project = detectProject();
const dryRun = explicitDryRun || (!yes && cmd === 'up');
const useTokenAuth = Boolean(process.env.CLOUDSDK_AUTH_ACCESS_TOKEN || process.env.CLOUDSDK_AUTH_ACCESS_TOKEN_FILE);

function gcloudBaseArgs(targetProject) {
  const out = [`--project=${targetProject}`, '--quiet'];
  if (useTokenAuth) out.push(`--billing-project=${targetProject}`);
  return out;
}

function assertSafe(label, value, pattern) {
  if (!value || !pattern.test(value)) {
    throw new Error(`Invalid or unsafe ${label}: ${JSON.stringify(value)}`);
  }
  return value;
}

function zoneToLoadPartyRegion(zone) {
  if (/^(europe|me)-/i.test(zone)) return 'eu';
  if (/^(asia|australia)-/i.test(zone)) return 'apac';
  return 'us';
}

function validateInputs(requireLiveProject) {
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error('--count must be an integer between 1 and 100');
  }
  if (requireLiveProject && !project) {
    throw new Error('Set --project <GCP_PROJECT_ID> or GOOGLE_CLOUD_PROJECT.');
  }
  if (project) assertSafe('project', project, /^[a-z][a-z0-9-]{4,29}$/);
  let parsed;
  try { parsed = new URL(server); } catch { throw new Error(`Invalid LOADPARTY_SERVER URL: ${server}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`LOADPARTY_SERVER must be http(s): ${server}`);
  }
  if (/[\s"'`\\$;|&<>,]/.test(server)) throw new Error(`Unsafe characters in LOADPARTY_SERVER: ${server}`);
  assertSafe('PROBE_JOIN_TOKEN', joinToken, /^[A-Za-z0-9._:@+=/-]{8,256}$/);
  assertSafe('machine-type', machineType, /^[a-z0-9-]{3,64}$/);
  if (!zones.length) throw new Error('--zones must list at least one GCP zone');
  for (const z of zones) assertSafe('zone', z, /^[a-z]+-[a-z0-9]+-[a-z]$/);
  if (image) assertSafe('LOADPARTY_IMAGE', image, /^[A-Za-z0-9._:/@-]{1,256}$/);
  if (sourceSnapshot) assertSafe('GCP_SOURCE_SNAPSHOT', sourceSnapshot, /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/);
  if (serviceAccount) assertSafe('service-account', serviceAccount, /^[A-Za-z0-9._@-]{5,128}$/);
  if (/[\s"'`\\$;|&<>,]/.test(repoUrl)) throw new Error(`Unsafe characters in repo URL: ${repoUrl}`);
  assertSafe('repo-ref', repoRef, /^[A-Za-z0-9._/-]{1,128}$/);
}

/**
 * Static startup script executed inside each Spot VM. Reads all configuration
 * from GCE instance metadata attributes via `Metadata-Flavor: Google` so no user
 * input is ever interpolated into shell code.
 */
const STARTUP_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
exec > /var/log/loadparty-crowd-probe.log 2>&1

META="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
mget() { curl -fsSL -m 5 -H "Metadata-Flavor: Google" "\${META}/$1" 2>/dev/null || true; }

LP_SERVER="$(mget lp-server)"
LP_TOKEN="$(mget lp-token)"
LP_REGION="$(mget lp-region)"
LP_NAME="$(mget lp-name)"
LP_IMAGE="$(mget lp-image)"
LP_REPO="$(mget lp-repo)"
LP_REF="$(mget lp-ref)"

if ! command -v docker >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git docker.io >/dev/null
  systemctl enable --now docker
fi

RUN_IMAGE="\${LP_IMAGE}"
if [[ -n "\${RUN_IMAGE}" ]]; then
  docker pull "\${RUN_IMAGE}" || true
elif docker image inspect loadparty/loadparty:local >/dev/null 2>&1; then
  RUN_IMAGE="loadparty/loadparty:local"
else
  mkdir -p /opt/loadparty
  if [[ ! -f /opt/loadparty/Dockerfile ]]; then
    git clone --depth 1 --branch "\${LP_REF:-main}" "\${LP_REPO}" /opt/loadparty
  fi
  DOCKER_BUILDKIT=1 docker build --network=host -t loadparty/loadparty:local /opt/loadparty
  RUN_IMAGE="loadparty/loadparty:local"
fi

umask 077
cat >/etc/loadparty-probe.env <<EOF
PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
EGRESS_SOURCES=
LOADPARTY_API_URL=\${LP_SERVER}
LOADPARTY_SERVER=\${LP_SERVER}
PROBE_JOIN_TOKEN=\${LP_TOKEN}
PROBE_REGION=\${LP_REGION}
PROBE_NAME=\${LP_NAME}
PROBE_MAX_BROWSERS=1
EOF

docker rm -f loadparty-probe >/dev/null 2>&1 || true
docker run -d --restart unless-stopped --init --shm-size=512m \\
  --name loadparty-probe \\
  --env-file /etc/loadparty-probe.env \\
  "\${RUN_IMAGE}" \\
  node dist/probe.js --max-browsers 1 --verbose
`;

function buildCreateArgs(targetProject, instanceName, zone, lpRegion, startupPath) {
  const metadata = [
    'enable-oslogin=TRUE',
    `lp-server=${server}`,
    `lp-token=${joinToken}`,
    `lp-region=${lpRegion}`,
    `lp-name=${instanceName}`,
    `lp-image=${image}`,
    `lp-repo=${repoUrl}`,
    `lp-ref=${repoRef}`,
  ].join(',');

  const createArgs = [
    'compute', 'instances', 'create', instanceName,
    ...gcloudBaseArgs(targetProject),
    `--zone=${zone}`,
    `--machine-type=${machineType}`,
    '--provisioning-model=SPOT',
    '--instance-termination-action=DELETE',
    '--boot-disk-size=25GB',
    '--boot-disk-type=pd-balanced',
    '--shielded-secure-boot',
    '--shielded-vtpm',
    '--shielded-integrity-monitoring',
    '--labels=app=loadparty-crowd,role=probe',
    '--tags=loadparty-crowd',
    `--metadata=${metadata}`,
    `--metadata-from-file=startup-script=${startupPath}`,
    '--format=json(name,zone,status,networkInterfaces[0].accessConfigs[0].natIP)',
  ];

  if (sourceSnapshot) {
    createArgs.push(`--source-snapshot=${sourceSnapshot}`);
  } else {
    createArgs.push('--image-project=ubuntu-os-cloud', '--image-family=ubuntu-2404-lts-amd64');
  }

  if (serviceAccount) {
    createArgs.push(
      `--service-account=${serviceAccount}`,
      '--scopes=https://www.googleapis.com/auth/logging.write,https://www.googleapis.com/auth/monitoring.write',
    );
  } else {
    createArgs.push('--no-service-account', '--no-scopes');
  }

  return createArgs;
}

function listFleet(targetProject) {
  const raw = execFileSync(
    'gcloud',
    [
      'compute', 'instances', 'list',
      ...gcloudBaseArgs(targetProject),
      '--filter=labels.app=loadparty-crowd',
      '--limit=200',
      '--format=json(name,zone,status,networkInterfaces[0].accessConfigs[0].natIP)',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const parsed = JSON.parse(raw || '[]');
  return Array.isArray(parsed) ? parsed : [];
}

async function up() {
  validateInputs(!dryRun);
  const displayProject = project || '<GCP_PROJECT_ID>';
  // Spot e2-medium list estimate is ~$0.01–$0.014/hr depending on region; 40 VMs ≈ $0.40–$0.56/hr.
  const estHourly = (count * 0.011).toFixed(2);
  const batchId = Date.now().toString(36).slice(-5);

  console.log('\nLoadParty Crowd fleet plan (Google Cloud Compute Engine Spot VMs)');
  console.log(`  Project:   ${displayProject}`);
  console.log(`  Spec:      ${count} × ${machineType} Spot VM${count === 1 ? '' : 's'} (auto-DELETE on preemption)`);
  console.log(`  Zones:     ${zones.map((z) => `${z} (${zoneToLoadPartyRegion(z)})`).join(', ')}`);
  console.log(`  Server:    ${server}`);
  console.log(`  Boot mode: ${sourceSnapshot ? `snapshot ${sourceSnapshot}` : image ? `container ${image}` : `git build (${repoUrl}#${repoRef})`}`);
  console.log(`  Identity:  ${serviceAccount ? `SA ${serviceAccount}` : '--no-service-account --no-scopes (zero GCP API privilege)'}`);
  console.log(`  Est. cost: ~$${estHourly}/hour for ${count} Spot VMs (~$${(Number(estHourly) / 4).toFixed(2)} per 15-min Crowd run)`);
  console.log(`  Result:    up to ${count} unique public IPv4 probes across US/EU/APAC (1 browser/VM).\n`);

  if (dryRun) {
    console.log(explicitDryRun
      ? 'DRY RUN — no Spot VMs created. Sample gcloud commands that would be executed:'
      : 'PREVIEW ONLY (re-run with --yes to create paid Spot VMs). Sample gcloud commands:');
    for (let i = 0; i < Math.min(count, 3); i++) {
      const zone = zones[i % zones.length];
      const lpRegion = zoneToLoadPartyRegion(zone);
      const name = `lp-crowd-${lpRegion}-${batchId}-${i + 1}`;
      const sample = buildCreateArgs(displayProject, name, zone, lpRegion, '<tmp-startup.sh>');
      console.log(`  gcloud ${sample.join(' ')}`);
    }
    if (count > 3) console.log(`  … + ${count - 3} more Spot VM(s)`);
    return;
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'lp-gcp-crowd-'));
  const startupPath = join(tmpDir, 'startup.sh');
  writeFileSync(startupPath, STARTUP_SCRIPT, { mode: 0o700 });

  const created = [];
  try {
    for (let i = 0; i < count; i++) {
      const zone = zones[i % zones.length];
      const lpRegion = zoneToLoadPartyRegion(zone);
      const name = `lp-crowd-${lpRegion}-${batchId}-${i + 1}`;
      const createArgs = buildCreateArgs(project, name, zone, lpRegion, startupPath);
      try {
        const out = execFileSync('gcloud', createArgs, {
          encoding: 'utf8',
          env: { ...process.env, CLOUDSDK_CORE_INTERACTIVE_UX_STYLE: 'OFF' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const info = JSON.parse(out || '[]')?.[0] || { name, zone };
        const ip = info?.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP || 'pending-ip';
        created.push({ name, zone, lpRegion, ip });
        console.log(`  ✓ ${name} (${zone} → ${lpRegion}, ${ip})`);
      } catch (err) {
        const stderr = err?.stderr ? String(err.stderr).trim().slice(0, 260) : (err?.message || String(err));
        console.error(`  ✗ VM ${i + 1} (${name} in ${zone}) failed: ${stderr}`);
        break;
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nCreated ${created.length}/${count} Spot VMs. Wait ~1–4 min for probes to register at ${server}/api/meta.`);
  console.log(`Run:  loadparty test <verified-url> --profile crowd --visitors ${Math.max(1, Math.min(created.length, 40))} --api-url ${server} --api-key $LOADPARTY_API_KEY`);
  console.log(`Stop: node infra/gcp-crowd.mjs down --project ${project} --yes`);
}

function status() {
  if (!project) throw new Error('Set --project <GCP_PROJECT_ID> or GOOGLE_CLOUD_PROJECT.');
  const fleet = listFleet(project);
  if (!fleet.length) {
    console.log(`No active LoadParty Crowd VMs found in project ${project}.`);
    return;
  }
  console.log(`Active LoadParty Crowd VMs in ${project} (${fleet.length}):`);
  for (const inst of fleet) {
    const zone = String(inst.zone || '').split('/').pop() || 'unknown';
    const ip = inst?.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP || 'no-external-ip';
    console.log(`  - ${inst.name} · ${zone} (${zoneToLoadPartyRegion(zone)}) · ${inst.status} · ${ip}`);
  }
}

function down() {
  if (!project) throw new Error('Set --project <GCP_PROJECT_ID> or GOOGLE_CLOUD_PROJECT.');
  const fleet = listFleet(project);
  if (!fleet.length) {
    console.log(`No LoadParty Crowd VMs found in project ${project}.`);
    return;
  }
  console.log(`Found ${fleet.length} Crowd VM(s) in ${project}: ${fleet.map((i) => i.name).join(', ')}`);
  if (!yes) {
    console.log('Re-run with --yes to permanently delete these Crowd VMs.');
    process.exitCode = 2;
    return;
  }
  const byZone = new Map();
  for (const inst of fleet) {
    const zone = String(inst.zone || '').split('/').pop();
    if (!zone || !inst.name) continue;
    if (!byZone.has(zone)) byZone.set(zone, []);
    byZone.get(zone).push(inst.name);
  }
  for (const [zone, names] of byZone.entries()) {
    try {
      execFileSync(
        'gcloud',
        ['compute', 'instances', 'delete', ...names, `--zone=${zone}`, ...gcloudBaseArgs(project)],
        {
          stdio: 'inherit',
          env: { ...process.env, CLOUDSDK_CORE_INTERACTIVE_UX_STYLE: 'OFF' },
        },
      );
      console.log(`  ✓ deleted ${names.length} VM(s) in ${zone}`);
    } catch (err) {
      console.error(`  ✗ failed deleting VMs in ${zone}: ${err?.message || err}`);
      process.exitCode = 1;
    }
  }
}

if (cmd === 'up') await up();
else if (cmd === 'status') status();
else if (cmd === 'down') down();
else {
  console.log(`LoadParty Crowd fleet helper (Google Cloud Compute Engine Spot VMs)

  node infra/gcp-crowd.mjs up --count 40 [--project <id>] [--dry-run] [--yes]
  node infra/gcp-crowd.mjs status [--project <id>]
  node infra/gcp-crowd.mjs down [--project <id>] --yes

Env: GOOGLE_CLOUD_PROJECT, LOADPARTY_SERVER, PROBE_JOIN_TOKEN, LOADPARTY_IMAGE,
     GCP_SOURCE_SNAPSHOT, GCP_CROWD_ZONES, GCP_CROWD_MACHINE_TYPE, GCP_CROWD_SERVICE_ACCOUNT

See docs/GCP-HOSTING.md for the full GCE runbook.`);
}
