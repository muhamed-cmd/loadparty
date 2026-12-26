import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {apiOrigin,evaluateBudgets,pollDeadline} from '../../action/gate.mjs';
import {preflightOptions} from '../../src/cli/index.ts';
import {preview,reconcile} from '../../infra/fleet-plan.mjs';
import {accept,minimumSessions,checkController} from '../../deploy/private/soak-policy.mjs';
import {fixtureEnv} from '../../scripts/fixture-env.mjs';
import {evaluate} from '../../scripts/load-evidence.mjs';

const run={id:'fixture',slug:'fixture',status:'completed',verdict:'pass'};
const summary={coverage:{complete:true},ttfb:{count:5,p95:3},lcpMobile:{count:2,p75:20},sessions:2,requests:5,requestFailureRate:0};
const child=(argv,env={})=>spawnSync(process.execPath,argv,{encoding:'utf8',timeout:15000,env:{...fixtureEnv(),...env}});
test('offline fleet previews reject confirmations and incomplete inventories',()=>{
  const flags=['--project','demo','--batch','example'];
  assert.equal(preview('gcp',['up',...flags,'--dry-run']).mutations,0);
  for(const flag of ['--yes','--yes=false','--dry-run=false','--all']) assert.throws(()=>preview('vultr',['down',...flags,flag]));
  const scope={provider:'gcp',project:'demo'}, owner='a',batch='example';
  const manifest={...scope,owner,batch,expiresAt:'2020-01-01',maximumCostCents:10,currency:'EUR',resources:['a','b']};
  const pages=[{...scope,cursor:null,next:'2',resources:[{owner,batch,id:'a'}]},
    {...scope,cursor:'2',next:null,resources:[{owner,batch:'other',id:'b'},{owner,batch,id:'c'}]}];
  const result=reconcile(manifest,pages);
  assert.deepEqual(result.residual,['a']); assert.deepEqual(result.collisions,['b']); assert.deepEqual(result.untracked,['c']);
  assert.ok(result.expired && !result.clear);
  assert.throws(()=>reconcile(manifest,pages.slice(0,1)));
  assert.throws(()=>reconcile({...manifest,project:'wrong'},pages));
});
test('release requires complete PASS, explicit budgets always fail closed',()=>{
  assert.equal(evaluateBudgets({run,summary}).ok,true);
  for(const verdict of ['inconclusive','fail','caveats']) {
    const report={run:{...run,verdict},summary};
    assert.equal(evaluateBudgets(report).ok,false);
    assert.equal(evaluateBudgets(report,{mode:'report-only'}).ok,true);
  }
  for(const status of ['aborted','failed']) assert.equal(evaluateBudgets({run:{...run,status},summary},{mode:'report-only'}).ok,false);
  assert.equal(evaluateBudgets({run,summary:{...summary,coverage:{complete:false}}}).ok,false);
  for(const lcpMobile of [null,{count:1,p75:0},{count:2,p75:NaN}])
    assert.equal(evaluateBudgets({run,summary:{...summary,lcpMobile}},{mode:'report-only',budgetLcpMobile:'30'}).ok,false);
  for(const opts of [{budgetLcpMobile:'-1'},{budgetErrorRate:'101'},{budgetP95Ttfb:'x'},{budgetLcpMobile:'19'}])
    assert.equal(evaluateBudgets({run,summary},opts).ok,false);
  assert.equal(evaluateBudgets({run,summary},{budgetLcpMobile:'20',budgetErrorRate:'0'}).ok,true);
});
test('deadline follows controller with explicit bounded override and safe origin',()=>{
  assert.equal(pollDeadline(new Date(1000000).toISOString(),undefined,0),1060000);
  assert.equal(pollDeadline(undefined,'60',1000),61000);
  assert.throws(()=>pollDeadline(undefined,'0')); assert.throws(()=>pollDeadline(undefined,'9000'));
  assert.throws(()=>apiOrigin('http://fixture.invalid')); assert.throws(()=>apiOrigin('https://secret@fixture.invalid'));
  assert.equal(apiOrigin('http://127.0.0.1:4444/'),'http://127.0.0.1:4444');
});
test('local options reject silent reductions, unsupported flags and invalid numbers',()=>{
  preflightOptions({profile:'launch',visitors:'500',hold:'600',ramp:'120'},false);
  for(const opt of [{visitors:'501'},{hold:'601'},{ramp:'121'},{visitors:'1.1'},{ipMode:'other'},{mobileShare:'Infinity'},{hold:'bad'},{regions:'eu'}])
    assert.throws(()=>preflightOptions({profile:'launch',...opt},false));
});
test('fixture subprocesses cannot inherit hosted credentials or live database paths',()=>{
  const clean=fixtureEnv({LOADPARTY_API_KEY:'secret',LOADPARTY_API_URL:'https://fixture.invalid',DATABASE_PATH:'prod.db',NODE_OPTIONS:'bad',NODE_ENV:'production'});
  assert.equal(clean.HOST,'127.0.0.1');
  for(const key of ['LOADPARTY_API_KEY','LOADPARTY_API_URL','DATABASE_PATH','NODE_OPTIONS']) assert.ok(!(key in clean));
});
test('real CLI --no-wait performs a single POST and emits only the run ID',()=>{
  const source=`
    globalThis.fetch=async (url,options)=>{
      if(options.method!=='POST' || !url.endsWith('/api/tests')) process.exit(8);
      return Response.json({run:{id:'fixture',url:'forbidden-marker'}});
    };
    const {buildCli}=await import('./src/cli/index.ts');
    await buildCli().parseAsync(['test','https://fixture.invalid','--api-url','https://test.invalid','--json','--no-wait'],{from:'user'});
  `;
  const result=child(['--import','tsx','--input-type=module','-e',source],{LOADPARTY_API_KEY:'synthetic'});
  assert.equal(result.status,0,result.stderr); assert.deepEqual(JSON.parse(result.stdout),{run:{id:'fixture'},detached:true});
});
test('Action with simulated fetch hides target and rejects one-sample mobile budget',()=>{
  for(const count of [1,2]) {
    const source=`
      const run={...${JSON.stringify(run)},url:'https://fixture.invalid/?secret=forbidden-marker'};
      const summary={...${JSON.stringify(summary)},lcpMobile:{p75:1,count:${count}}};
      globalThis.fetch=async()=>Response.json({run,report:{run,summary}});
      globalThis.setTimeout=(fn)=>queueMicrotask(fn);
      await import('./action/index.mjs');
    `;
    const result=child(['--input-type=module','-e',source],{INPUT_URL:'https://fixture.invalid/',INPUT_API_KEY:'synthetic',INPUT_API_URL:'https://test.invalid',INPUT_BUDGET_LCP_MOBILE:'2'});
    assert.equal(result.status,count===2?0:1,result.stderr);
    assert.doesNotMatch(result.stdout+result.stderr,/forbidden-marker|fixture\.invalid/);
  }
});
test('40 observations distinguish exact, sustained and externally verified IP evidence',()=>{
  const src={runId:'fixture',build:'test',minimumHeadroomPercent:25,observations:Array.from({length:40},(_,visitor)=>({
    visitor,runId:'fixture',success:true,attempt:1,startMs:visitor,endMs:5100,receiverAddress:'127.0.0.'+(visitor+1),publicRouteConfirmed:true}))};
  assert.ok(evaluate(src,'exact') && evaluate(src,'sustained')); assert.equal(evaluate(src,'public-ip'),false);
  src.observations[0].endMs=4000; assert.equal(evaluate(src,'sustained'),false);
  src.observations[0].visitor=1; assert.equal(evaluate(src,'exact'),false);
});
test('soak rejects missing checks, interrupted windows, restarts and delivery failures',()=>{
  assert.equal(minimumSessions(4,0.9),4);
  const s={status:'complete',expectedEndAt:'2020-01-01',totals:{runs:2,failed:0,ok:2},expected:{small:2,medium:0,heavy:0,health:5},
    health:{checks:5,failures:0},byKind:{small:{ok:2}},restarts:0,deliveryErrors:0};
  assert.ok(accept(s).accepted);
  for(const change of [{status:'stopped'},{deliveryErrors:1},{restarts:1},{byKind:{}},{health:{checks:4,failures:0}}])
    assert.equal(accept({...s,...change}).accepted,false);
});
test('offline SQLite backup survives disabled upload and staged restore checks digest, schema and known report',t=>{
  const dir=mkdtempSync(join(tmpdir(),'loadparty-restore-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.db'), db=new DatabaseSync(path);
  db.exec(`CREATE TABLE users(id,email); INSERT INTO users VALUES(1,'owner@example.invalid');
  CREATE TABLE runs(user_id,id,status,report_json); INSERT INTO runs VALUES(1,'fixture','completed','{"run":{"id":"fixture"}}');`);
  for(const name of ['settings','api_tokens','domains','probes','jobs']) db.exec('CREATE TABLE '+name+'(id)');
  db.close();
  const result=child(['deploy/private/backup.mjs'],{DATABASE_PATH:path,BACKUP_DIR:dir,GCS_BACKUP_BUCKET:'offline-only'});
  assert.equal(result.status,2,result.stderr);
  const {file,sha256}=JSON.parse(readFileSync(join(dir,'backups.jsonl'),'utf8'));
  const restore=(digest,destination,id='fixture')=>child(['deploy/private/restore.mjs',file,digest,join(dir,destination),'owner@example.invalid',id]);
  assert.equal(restore('0'.repeat(64),'bad').status,1);
  assert.equal(restore(sha256,'missing','unknown').status,1);
  const good=restore(sha256,'good'); assert.equal(good.status,0,good.stderr);
  assert.equal(statSync(join(dir,'good','loadparty.db')).mode&0o777,0o600);
  assert.equal(restore(sha256,'good').status,1);
  assert.equal(child(['deploy/private/mirror.mjs',dir,dir]).status,1);
});

test('busy controller liveness remains healthy but admission needs idle worker',async()=>{
  const send=async url=>url.endsWith('/api/health')?Response.json({ok:true}):Response.json({ok:false},{status:503});
  await checkController('https://fixture.invalid',false,send);
  await assert.rejects(checkController('https://fixture.invalid',true,send),/idle/);
  await assert.rejects(checkController('https://fixture.invalid',true,async()=>Response.json({ok:false})),/idle/);
});
test('release collector refuses approval with no evidence and reports all twelve gates',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lp-review-'));
  try {
    const run=child(['scripts/release-check.mjs',dir]);
    assert.equal(run.status,1);
    const review=JSON.parse(run.stdout);
    assert.equal(review.decision,'HOLD');
    assert.equal(review.gates.length,12);
    assert.ok(review.gates.every(g=>g.state==='FAILED'));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
