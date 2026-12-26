#!/usr/bin/env node
// Offline release review. No provider, receiver, deployment or billing calls.
// Uses recorded results. A pass here does not authorise a deployment.
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {accept} from '../deploy/private/soak-policy.mjs';
import {evaluate} from './load-evidence.mjs';
const dir=process.argv[2];
if(!dir)throw Error('Provide the evidence directory');
const read=f=>existsSync(join(dir,f))?readFileSync(join(dir,f),'utf8'):'';
const json=f=>{try{return JSON.parse(read(f));}catch{return null;}};
const tests=json('all.json');
const results=tests?.testResults?.flatMap(s=>s.assertionResults||[])??[];
function group(rx){
  const found=results.filter(t=>rx.test(t.fullName));
  return found.length>0&&found.every(t=>t.status==='passed');
}
const ops=read('ops.log');
const delivery=/pass [1-9]/.test(ops) && /fail 0/.test(ops) && /skipped 0/.test(ops);
const commands=Object.fromEntries((read('verify.log')+'\n'+read('e2e.log')).trim().split('\n').map(l=>l.trim().split(' ')));
const passed=(...names)=>names.every(k=>commands[k]==='0');
const check=(mode)=>{try{return evaluate(json('observations.json'),mode);}catch{return false;}};
const soak=json('soak-summary.json');
const soakOK=soak && Date.parse(soak.updatedAt)>=Date.parse(soak.expectedEndAt) && Date.parse(soak.updatedAt)<=Date.now() && Date.parse(soak.expectedEndAt)-Date.parse(soak.startedAt)>=604800000 && accept(soak).accepted;
// The release owner supplies evidence from separate systems. Check digests and the
// reviewed build, without treating self-attestation as independent verification.
const review=json('review.json');
const digest=buf=>createHash('sha256').update(buf).digest('hex');
const build=existsSync(join(dir,'candidate.tgz'))?digest(readFileSync(join(dir,'candidate.tgz'))):null;
function reviewed(id) {
  const item=review?.gates?.[id];
  const file=join(dir,id+'.evidence');
  return !!build && review?.build===build && item?.decision==='pass' && typeof item.reviewer==='string' && item.reviewer.trim().length>0 &&
    existsSync(file) && readFileSync(file).length>0 && digest(readFileSync(file))===item.sha256;
}
const cases=[
  ['Authorisation',group(/G01/),'Hosted OAuth, revocation and ownership expiry with independent receiver'],
  ['Isolation',group(/exact origin|attested workers|proxy tunnels/),'Browser sandbox, egress, excluded origin and network captures'],
  ['Cancellation',group(/G03|cancelled setup|pending request/),'Measure last request within five seconds under loss of control'],
  ['Recovery',group(/G04/),'Abrupt termination during upload and aggregation, then real worker replacement'],
  ['Evidence',['partial, duplicate','replay assignment','critical outages','qualified samples','unconfirmed clocks','measured resource bytes','pools unequal buckets'].every(q=>group(new RegExp(q))) && delivery,''],
  ['Workload',delivery && group(/replay assignment/),'Independent sustained 40-session, EU 50 and hybrid 12 + 188 receiver logs'],
  ['IP and geography',delivery && group(/unverified IP claims/),'Receiver addresses, public routes and infrastructure geography'],
  ['Results and privacy',group(/G08/) && delivery,'Hosted two-account restore, link revocation and cache audit'],
  ['Compatibility',passed('types','webbuild','nodebuild','pack','listen','cmd','syntax','compose')&&delivery,'Clean install, browser, mobile, CI Action, container and end-to-end harnesses'],
  ['Operations',group(/G10/) && delivery,'Off-host copy and restore, rollback timing, alerts and provider inventory'],
  ['Commercial',group(/G11/),'Processor-hosted test purchase, cancellation, refund and reconciliation. Live keys disabled'],
  ['Soak and canary',delivery && /soak rejects missing checks/.test(ops),'Seven days of uninterrupted observations plus independent monitor and resource ledger']
];
const gates=cases.map(([name,local,remaining],i)=>{
  const id='G'+String(i+1).padStart(2,'0');
  let state=!local?'FAILED':remaining && !reviewed(id)?'BLOCKED':'PASSED';
  if(local && i===5 && (!check('sustained') || json('observations.json')?.build!==build))state='BLOCKED';
  if(local && i===6 && (!check('public-ip') || json('observations.json')?.build!==build))state='BLOCKED';
  if(local && i===11 && (!soakOK || !build || soak.build!==build))state='BLOCKED';
  if(i===8 && (!build || tests?.success!==true || tests.numPendingTests!==0 || tests.numFailedTests!==0 || tests.numFailedTestSuites!==0 || !results.length || results.some(t=>t.status!=='passed') || !passed('ops','suite','e2e-web','e2e-action','e2e-load','docker','fresh')))state='FAILED';
  return {id,name,local:!!local,state,remaining:state==='PASSED'?'':remaining};
});
const out={build,decision:gates.every(g=>g.state==='PASSED')?'REVIEW FOR RELEASE':'HOLD',scope:'Offline checks plus available evidence. Independent review required for hosted gates.',
  tests:{passed:tests?.numPassedTests,failed:tests?.numFailedTests,skipped:tests?.numPendingTests,success:tests?.success},
  sustained40:check('sustained'),public40:check('public-ip'),soakWindow:!!(soakOK && build && soak.build===build),gates};
console.log(JSON.stringify(out,null,2));
if(gates.some(g=>g.state!=='PASSED'))process.exitCode=1;
