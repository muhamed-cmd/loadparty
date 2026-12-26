#!/usr/bin/env node
// Run only under a separate backup identity with the off-host volume already mounted.
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { readFile, stat, copyFile, rename, rm, appendFile, chmod } from 'node:fs/promises';
import { basename,join } from 'node:path';
process.umask(0o077);
const [source,target] = process.argv.slice(2);
if (!source || !target || (await stat(source)).dev===(await stat(target)).dev)
  throw Error('Mount a separate remote filesystem before starting the mirror');
async function exists(file) {
  try { await stat(file); return true; }
  catch(err) { if(err.code==='ENOENT') return false; throw err; }
}
async function sha256(file) {
  const digest=createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
const rows=(await readFile(join(source,'backups.jsonl'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
const newest=rows.at(-1);
if(!Number.isFinite(Date.parse(newest?.ts)) || Date.now()-Date.parse(newest.ts)>26*3600000)
  throw Error('No recent backup. Alert the operator.');
for(const row of rows) {
  const name=basename(row.file);
  if(!/^loadparty-\d{8}-\d{6}\.db$/.test(name) || !row.sha256 || row.integrity!=='ok') continue;
  const src=join(source,name), dst=join(target,name);
  if (!(await exists(src))) {
    if(row===newest) throw Error('Latest local snapshot missing');
    continue;
  }
  if(await exists(dst)) {
    if(await sha256(dst)!==row.sha256) throw Error('Existing mirror checksum mismatch');
    continue;
  }
  const stage=dst+'.'+process.pid+'.tmp';
  try {
    await copyFile(src,stage,constants.COPYFILE_EXCL);
    await chmod(stage,0o600);
    if(await sha256(stage)!==row.sha256) throw Error('Remote checksum mismatch');
    await rename(stage,dst);
    await appendFile(join(target,'verified.jsonl'),JSON.stringify({name,sha256:row.sha256,verifiedAt:new Date().toISOString()})+'\n');
  } finally { await rm(stage,{force:true}); }
}
if(!newest.sha256 || newest.integrity!=='ok' || await sha256(join(target,basename(newest.file)))!==newest.sha256)
  throw Error('No verified remote recovery point');
console.log('Verified remote copy against local manifest.');
