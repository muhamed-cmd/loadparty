#!/usr/bin/env node
// Offline recovery only. Writes a new directory and never accepts a live database path as output.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createReadStream, constants } from 'node:fs';
import { mkdir, copyFile, rename, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';

const [source, expectedDigest, destination, owner, runId] = process.argv.slice(2);
if (!source || !/^[a-f0-9]{64}$/.test(expectedDigest ?? '') || !destination || !owner || !runId)
  throw Error('Usage: restore.mjs SNAPSHOT EXPECTED_SHA256 NEW_DIRECTORY OWNER_EMAIL KNOWN_RUN_ID');
await mkdir(destination,{mode:0o700});
const stage = join(destination,'candidate.tmp');
try {
  await copyFile(source,stage,constants.COPYFILE_EXCL);
  await chmod(stage,0o600);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(stage)) hash.update(chunk);
  if(hash.digest('hex')!==expectedDigest) throw Error('Checksum mismatch');
  const db=new DatabaseSync(stage,{readOnly:true});
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if(integrity.length!==1 || integrity[0].integrity_check!=='ok' || db.prepare('PRAGMA foreign_key_check').get())
      throw Error('Integrity validation failed');
    for (const table of ['users','settings','api_tokens','domains','probes','runs','jobs'])
      db.prepare('SELECT * FROM '+table+' LIMIT 0').all();
    const row = db.prepare("SELECT r.report_json FROM runs r JOIN users u ON r.user_id=u.id WHERE lower(u.email)=lower(?) AND r.id=? AND r.status='completed'").get(owner,runId);
    if(!row || JSON.parse(row.report_json)?.run?.id!==runId) throw Error('Known report or owner missing');
  } finally { db.close(); }
  // A verified, isolated candidate is sanitised before promotion. Old shares, sessions,
  // credentials and pending work must never spring back to life from a snapshot.
  const isolated=new DatabaseSync(stage);
  try {
    const has=(table,col)=>isolated.prepare('PRAGMA table_info('+table+')').all().some(row=>row.name===col);
    isolated.exec('BEGIN IMMEDIATE');
    if(has('sessions','digest')) isolated.exec('DELETE FROM sessions');
    isolated.exec('DELETE FROM api_tokens');
    if(has('runs','visibility')) isolated.exec("UPDATE runs SET visibility='private',slug=lower(hex(randomblob(18))) WHERE is_demo=0");
    if(has('runs','share_until')) isolated.exec("UPDATE runs SET share_until=NULL WHERE is_demo=0");
    if(has('probes','status')) isolated.exec("UPDATE probes SET status='offline'");
    if(has('jobs','status')) isolated.exec("UPDATE jobs SET status='failed',abort_requested=1 WHERE status IN ('queued','running')");
    if(has('runs','finished_at')) isolated.prepare("UPDATE runs SET status='failed',finished_at=?,error='Interrupted by offline recovery' WHERE status IN ('queued','running','aggregating')").run(Date.now());
    if(has('domains','verified')) isolated.exec('UPDATE domains SET verified=0');
    isolated.exec('COMMIT;PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {isolated.close();}
  await rename(stage,join(destination,'loadparty.db'));
  console.log('Offline recovery candidate verified. No live state changed. Complete the isolated sign-in and rollback drill.');
} catch(err) {
  await rm(stage,{force:true});
  throw err;
}
