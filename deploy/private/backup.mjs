#!/usr/bin/env node
/**
 * Consistent online SQLite backup for LoadParty (safe while the app is running).
 *
 *   docker compose -f deploy/private/docker-compose.private.yml run --rm backup
 *
 * Uses SQLite `VACUUM INTO` (a transactionally consistent snapshot, WAL-safe),
 * verifies the copy with `PRAGMA integrity_check`, keeps BACKUP_KEEP_DAYS of
 * daily files, and appends a manifest line. Run daily via cron; copy off-box
 * (or enable Hetzner backups) if you want protection against losing the VPS.
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createReadStream, chmodSync } from 'node:fs';
process.umask(0o077);
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';

const dataDir = process.env.DATA_DIR || '/data';
const dbPath = process.env.DATABASE_PATH || join(dataDir, 'loadparty.db');
const backupDir = process.env.BACKUP_DIR || '/backups';
const keepDays = Number(process.env.BACKUP_KEEP_DAYS || 14);
if (!Number.isInteger(keepDays) || keepDays < 1) throw Error('Invalid retention');
const gcsBucketRaw = (process.env.GCS_BACKUP_BUCKET || '').trim().replace(/^gs:\/\//, '').replace(/\/+$/, '');
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

if (!existsSync(dbPath)) {
  console.error(`[backup] database not found: ${dbPath}`);
  process.exit(1);
}
mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const outPath = join(backupDir, `loadparty-${stamp}.db`);
const tmpPath = `${outPath}.tmp`;
if (existsSync(outPath)) {
  console.error(`[backup] refusing to overwrite ${outPath}`);
  process.exit(1);
}
if (existsSync(tmpPath)) {
  try { unlinkSync(tmpPath); } catch { /* ignore */ }
}

const t0 = Date.now();
const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout = 15000;');
  // VACUUM INTO writes a compact, consistent copy without blocking readers for long.
  db.exec(`VACUUM INTO '${tmpPath.replace(/'/g, "''")}'`);
} catch (err) {
  try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore */ }
  console.error(`[backup] ERROR: VACUUM INTO failed: ${err?.message || err}`);
  process.exit(1);
} finally {
  try { db.close(); } catch { /* ignore */ }
}

// Verify the snapshot by opening it read-only and running integrity_check before publishing.
let pages = null;
let integrity = 'unknown';
try {
  const check = new DatabaseSync(tmpPath, { readOnly: true });
  try {
    const row = check.prepare('PRAGMA integrity_check').get();
    integrity = row ? String(Object.values(row)[0]) : 'unknown';
    try {
      const runs = check.prepare('SELECT COUNT(*) AS c FROM runs').get();
      pages = runs ? Number(Object.values(runs)[0]) : null;
    } catch { /* table may not exist in an empty DB */ }
  } finally {
    check.close();
  }
} catch (err) {
  try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore */ }
  console.error(`[backup] ERROR: could not verify snapshot: ${err?.message || err}`);
  process.exit(1);
}

if (integrity !== 'ok') {
  try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore */ }
  console.error(`[backup] ERROR: integrity check failed (${integrity})`);
  process.exit(1);
}

renameSync(tmpPath, outPath);

chmodSync(outPath,0o600);
const digest=createHash('sha256');
for await(const chunk of createReadStream(outPath)) digest.update(chunk);
const sha256=digest.digest('hex');
const gcsUri=null;

const size = statSync(outPath).size;
const ms = Date.now() - t0;
const row = { sha256, upload:'pending', ts: new Date().toISOString(), file: outPath, gcsUri, bytes: size, runs: pages, integrity, ms };
appendFileSync(join(backupDir, 'backups.jsonl'), JSON.stringify(row) + '\n');
console.log(`[backup] wrote ${outPath}${gcsUri ? ` -> ${gcsUri}` : ''} (${(size / 1048576).toFixed(1)} MB, integrity=${integrity}, runs=${pages ?? '—'}, ${ms}ms)`);

// Prune old daily backups (only our own naming pattern).
let pruned = 0;
const cutoff = Date.now() - keepDays * 86400 * 1000;
for (const name of readdirSync(backupDir)) {
  if (!/^loadparty-\d{8}-\d{6}\.db$/.test(name)) continue;
  const p = join(backupDir, name);
  try {
    if (p!==outPath && statSync(p).mtimeMs < cutoff) {
      unlinkSync(p);
      pruned++;
    }
  } catch { /* ignore */ }
}
if (pruned) console.log(`[backup] pruned ${pruned} backup(s) older than ${keepDays} days`);

if(gcsBucketRaw) {
  console.error('[backup] Local snapshot verified. Embedded cloud upload is disabled. Configure the isolated backup mirror.');
  process.exitCode = 2;
}
