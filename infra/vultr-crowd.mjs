#!/usr/bin/env node
/**
 * Launch or destroy an ephemeral Crowd fleet of Vultr VMs, one probe per VM.
 *
 * Each VM registers as a probe in a single region and exposes its own public IPv4.
 * Run a Crowd test while the fleet is online: with 40 probes, LoadParty assigns one
 * visitor per probe, giving 40 unique IPv4s. Destroy with `down` when finished.
 *
 * Requirements:
 *   VULTR_API_KEY, VULTR_SNAPSHOT_ID (a snapshot with Docker + the LoadParty image loaded),
 *   VULTR_REGIONS (comma list, e.g. ewr,sjc,sgp), VULTR_PLAN (default vc2-1c-2gb),
 *   LOADPARTY_SERVER (control plane URL), PROBE_JOIN_TOKEN, LOADPARTY_IMAGE (default loadparty/loadparty:latest).
 *
 * Usage:
 *   node infra/vultr-crowd.mjs up --count 40 --dry-run
 *   node infra/vultr-crowd.mjs up --count 40 --yes
 *   node infra/vultr-crowd.mjs down --yes
 *
 * Vultr bills hourly with a monthly cap; 40 × 2 GB ≈ $0.56/hour. Always run `down` (or use
 * the orphan report) so you don't leave VMs running. This script is intentionally explicit
 * about spending: `up` requires --yes.
 */
const API = 'https://api.vultr.com/v2';
const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : 'true') : fallback;
};
const has = (name) => args.includes(`--${name}`);
const count = Number(flag('count', '40'));
const dryRun = has('dry-run') || !process.env.VULTR_API_KEY;
const yes = has('yes');
const plan = process.env.VULTR_PLAN || 'vc2-1c-2gb';
const regions = (process.env.VULTR_REGIONS || 'ewr,sjc,sgp').split(',').map((s) => s.trim()).filter(Boolean);
const snapshotId = process.env.VULTR_SNAPSHOT_ID || '';
const server = (process.env.LOADPARTY_SERVER || 'https://loadparty.dev').replace(/\/$/, '');
const joinToken = process.env.PROBE_JOIN_TOKEN || 'change-me-probe-token';
const image = process.env.LOADPARTY_IMAGE || 'loadparty/loadparty:latest';
const tag = 'loadparty-crowd';

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.VULTR_API_KEY}`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`Vultr API ${res.status} ${path}: ${typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data).slice(0, 300)}`);
  return data;
}

function assertSafeValue(label, val, pattern) {
  if (!val || !pattern.test(val)) {
    throw new Error(`Unsafe or invalid ${label}: ${JSON.stringify(val)}`);
  }
  return val;
}

function validateInputs() {
  let parsed;
  try { parsed = new URL(server); } catch { throw new Error(`Invalid LOADPARTY_SERVER URL: ${server}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`LOADPARTY_SERVER must be http(s): ${server}`);
  }
  if (/[\s"'`\\$;|&<>]/.test(server)) throw new Error(`Unsafe characters in LOADPARTY_SERVER: ${server}`);
  assertSafeValue('PROBE_JOIN_TOKEN', joinToken, /^[A-Za-z0-9._:@+=/-]{8,256}$/);
  assertSafeValue('LOADPARTY_IMAGE', image, /^[A-Za-z0-9._:/@-]{1,256}$/);
  assertSafeValue('VULTR_PLAN', plan, /^[A-Za-z0-9._-]{1,64}$/);
  if (!regions.length) throw new Error('VULTR_REGIONS must list at least one region');
  for (const r of regions) assertSafeValue('region', r, /^[a-z0-9-]{2,32}$/i);
}

function cloudInit(region, index) {
  // Requires a snapshot with Docker + the LoadParty image already pulled.
  const probeName = `crowd-${region}-${index}`;
  const envFile = [
    `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`,
    `EGRESS_SOURCES=`,
    `LOADPARTY_API_URL=${server}`,
    `LOADPARTY_SERVER=${server}`,
    `PROBE_JOIN_TOKEN=${joinToken}`,
  ].join('\n');
  const envB64 = Buffer.from(envFile + '\n', 'utf8').toString('base64');
  return [
    '#cloud-config',
    'write_files:',
    '  - path: /etc/loadparty-probe.env',
    "    permissions: '0600'",
    '    encoding: b64',
    `    content: ${envB64}`,
    'runcmd:',
    `  - [ docker, run, -d, --restart, unless-stopped, --name, loadparty-probe, --env-file, /etc/loadparty-probe.env, ${JSON.stringify(image)}, node, dist/probe.js, --region, ${JSON.stringify(region)}, --name, ${JSON.stringify(probeName)}, --max-browsers, "1", --verbose ]`,
    '',
  ].join('\n');
}

async function listFleet() {
  const matches = [];
  let cursor = '';
  for (let page = 0; page < 25; page++) {
    const qs = cursor ? `?per_page=100&cursor=${encodeURIComponent(cursor)}` : '?per_page=100';
    const out = await api(`/instances${qs}`);
    for (const inst of out.instances || []) {
      if ((inst.tags || []).includes(tag)) matches.push(inst);
    }
    const next = out?.meta?.links?.next;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return matches;
}

async function up() {
  if (!/^\d+$/.test(String(count)) || count < 1 || count > 100) throw new Error('--count must be 1–100');
  validateInputs();
  if (!snapshotId && !dryRun) throw new Error('Set VULTR_SNAPSHOT_ID to a snapshot with Docker + the LoadParty probe image.');
  console.log(`\nLoadParty Crowd fleet plan`);
  console.log(`  Provider: Vultr · plan ${plan} · ${count} VM${count === 1 ? '' : 's'} · regions ${regions.join(', ')}`);
  console.log(`  Server:   ${server}`);
  console.log(`  Image:    ${image}`);
  console.log(`  Cost:     ~$${(count * 0.014).toFixed(2)}/hour at list price (vc2-1c-2gb = $0.014/hr; confirm in your Vultr account)`);
  console.log(`  Result:   up to ${count} unique IPv4 probes; run a Crowd test with ≤${count} visitors for 1 visitor/IP.\n`);
  if (!yes && !dryRun) {
    console.log('Re-run with --yes to launch (this spends money). Use --dry-run to inspect without creating anything.');
    return;
  }
  if (dryRun) {
    console.log('DRY RUN — no instances created. Requests that would be sent:');
    for (let i = 0; i < Math.min(count, 3); i++) {
      const region = regions[i % regions.length];
      console.log(`  POST /instances { region: "${region}", plan: "${plan}", snapshot_id: "${snapshotId || '<VULTR_SNAPSHOT_ID>'}", label: "loadparty-crowd-${i + 1}", tags: ["${tag}"], user_data: "<cloud-init: start LoadParty probe crowd-${region}-${i + 1}, max-browsers 1>" }`);
    }
    if (count > 3) console.log(`  … + ${count - 3} more`);
    return;
  }
  const created = [];
  for (let i = 0; i < count; i++) {
    const region = regions[i % regions.length];
    const body = {
      region,
      plan,
      snapshot_id: snapshotId,
      label: `loadparty-crowd-${Date.now().toString(36)}-${i + 1}`,
      hostname: `lp-crowd-${i + 1}`,
      tags: [tag],
      user_data: Buffer.from(cloudInit(region, i + 1)).toString('base64'),
    };
    try {
      const res = await api('/instances', { method: 'POST', body: JSON.stringify(body) });
      created.push(res.instance);
      console.log(`  ✓ ${res.instance.label} (${res.instance.id}) in ${region}`);
    } catch (err) {
      console.error(`  ✗ VM ${i + 1} failed: ${err.message}`);
      break;
    }
    // Gentle pacing to avoid API rate limits.
    await new Promise((r) => setTimeout(r, 350));
  }
  console.log(`\nCreated ${created.length}/${count}. Wait ~1–3 min for probes to register, then check ${server}/api/meta or the dashboard.`);
  console.log('Run: loadparty test <verified-url> --profile crowd --visitors ' + Math.min(created.length, 40) + ' --api-key $LOADPARTY_API_KEY');
  console.log('Stop: node infra/vultr-crowd.mjs down --yes');
  if (created.length < count) console.log('Some VMs failed to create; your account may have an instance limit. Request an increase or run with a lower --count.');
}

async function down() {
  if (!process.env.VULTR_API_KEY) throw new Error('VULTR_API_KEY is required to list/delete instances.');
  const fleet = await listFleet();
  if (!fleet.length) {
    console.log('No LoadParty Crowd instances found.');
    return;
  }
  console.log(`Found ${fleet.length} Crowd VM(s): ${fleet.map((i) => i.label || i.id).join(', ')}`);
  if (!yes) {
    console.log('Re-run with --yes to delete them.');
    return;
  }
  for (const inst of fleet) {
    try {
      await api(`/instances/${inst.id}`, { method: 'DELETE' });
      console.log(`  ✓ deleted ${inst.label || inst.id} (${inst.id})`);
    } catch (err) {
      console.error(`  ✗ ${inst.id}: ${err.message}`);
    }
  }
  console.log('Done. Verify in the Vultr console that no tagged instances remain.');
}

if (cmd === 'up') await up();
else if (cmd === 'down') await down();
else {
  console.log(`LoadParty Crowd fleet helper (Vultr)\n\n  node infra/vultr-crowd.mjs up --count 40 [--dry-run] [--yes]\n  node infra/vultr-crowd.mjs down --yes\n\nEnv: VULTR_API_KEY, VULTR_SNAPSHOT_ID, VULTR_REGIONS, VULTR_PLAN, LOADPARTY_SERVER, PROBE_JOIN_TOKEN, LOADPARTY_IMAGE\n\nSee docs/SELF-HOSTING.md (Crowd IPv4s) for the snapshot recipe.`);
}
