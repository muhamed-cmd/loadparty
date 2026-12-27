import { describe,it,expect,vi } from 'vitest';
import { loadConfig,validatePrivateConfig } from '../../src/server/config.js';
import { createApp } from '../../src/server/app.js';
import { openDb,createUser } from '../../src/server/db.js';
import { registerProbe,watchdog,createRun,claimJob,activeProbes,failJob,abortCheck,deleteRun,completeJob,recordProgress,heartbeatProbe,quota,listRuns,abortRun,updateRunVisibility,getRunById } from '../../src/server/scheduler.js';
import { fakeResult } from '../integration/helpers.js';
import { postWithRetry } from '../../src/probe/agent.js';
import type { ProbeRow } from '../../src/server/db.js';
import type { JobSpec } from '../../src/core/types.js';

function setup() {
  const db=openDb(':memory:');
  const config=loadConfig({dbPath:':memory:',allowPrivateTargets:true,devAuth:true,sessionSecret:'fixture-only',requireDomainVerification:false,isProd:false,privateMode:false,allowAnonymousQuickTest:false});
  const ctx={config,db,rootDir:process.cwd()};
  const app=createApp(ctx);
  const add=(name='alpha',region='eu',maxBrowsers=60)=>{
    const reg=registerProbe(ctx,{name,region,maxBrowsers});
    return db.prepare('SELECT * FROM probes WHERE id=?').get(reg.probeId) as unknown as ProbeRow;
  };
  const user=createUser(db,{email:'test@example.test'});
  const request=async (path:string,method='GET',body?:unknown,cookie='',headers:Record<string,string>={})=>{
    const r=await app.request(path,{method,headers:{'content-type':'application/json',cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await r.text();
    return {status:r.status,headers:r.headers,text,data:r.headers.get('content-type')?.includes('json')?JSON.parse(text):null};
  };
  const login=async(email=user.email)=>(await request('/api/auth/dev','POST',{email})).headers.get('set-cookie')!.split(';')[0];
  const create=(regions=['eu'],intent?:string)=>createRun({ctx,user,input:{url:'http://127.0.0.1/',visitors:6,holdSeconds:20,rampSeconds:3,regions},intent});
  return {db,config,ctx,add,request,login,user,create,app};
}
const result=(job:JobSpec,p:ProbeRow)=>({...fakeResult(job),probeId:p.id,schemaVersion:2 as const});
const key='12345678-1000-4000-8000-012345678900';
const payload={url:'http://127.0.0.1/'};
const keys={'Idempotency-Key':key};
describe('G01 authorisation',()=>{
 it('A01 defaults require proof and block unverified production configuration',()=>{
  const config=loadConfig();
  expect(config.requireDomainVerification).toBe(true);
  expect(config.allowAnonymousQuickTest).toBe(false);
  expect(()=>validatePrivateConfig({...config,isProd:true,probeJoinToken:'x'.repeat(30),probeLocal:true})).toThrow();
 });
 it('A01 A06 A09 anonymous, revoked and read-only users cannot start tests',async()=>{
  const {request,login,db,add}=setup();add();
  expect((await request('/api/quick-test','POST',payload)).status).toBe(401);
  const c=await login();
  const t=await request('/api/tokens','POST',{scope:'read'},c);
  expect(t.status).toBe(201);
  const headers={authorization:'Bearer '+t.data.token};
  expect((await request('/api/tests','POST',payload,'',headers)).status).toBe(401);
  db.exec('UPDATE api_tokens SET expires_at=1');
  expect((await request('/api/auth/me','GET',undefined,'',headers)).data.user).toBe(null);
  expect((await request('/api/auth/logout','POST',{},c)).status).toBe(200);
  expect((await request('/api/runs','GET',undefined,c)).status).toBe(401);
  expect(db.prepare('SELECT count(*) n FROM runs').get()?.n).toBe(0);
 });
 it('A08 stable subjects preserve history and conflicting identities fail closed',()=>{
  const {db}=setup(); const email='first@example.test';
  const a=createUser(db,{email,githubId:101});
  expect(()=>createUser(db,{email,githubId:102})).toThrow();
  expect(()=>createUser(db,{email})).toThrow();
  expect(createUser(db,{email:'updated@example.test',githubId:101}).id).toBe(a.id);
 });
 it('B01 B02 two confirmed submissions debit once, and cancelled intentions cannot launch',async()=>{
  const {request,login,add,db}=setup(); add();
  const cookie=await login();
  const [a,b]=await Promise.all([0,1].map(()=>request('/api/quick-test','POST',payload,cookie,keys)));
  expect(a.status,a.text).toBe(201);expect(b.status,b.text).toBe(201);
  expect(a.data.run.id).toBe(b.data.run.id);
  expect((await request('/api/intents/'+key,'GET',undefined,cookie)).data.run.id).toBe(a.data.run.id);
  expect((await request('/api/intents/'+key,'DELETE',undefined,cookie)).data.run.status).toBe('aborted');
  expect(db.prepare("SELECT COUNT(*) n FROM usage_ledger WHERE state='refunded'").get()?.n).toBe(1);
  await request('/api/intents/'+key+'x','DELETE',undefined,cookie);
  expect((await request('/api/quick-test','POST',payload,cookie,{'Idempotency-Key':key+'x'})).status).toBe(409);
  expect(db.prepare('SELECT COUNT(*) n FROM runs').get()?.n).toBe(1);
 });
 it('A10 A11 handles bounded streaming bodies, invalid input and persistent quotas',async()=>{
  const {request,login,ctx,add,app}=setup();add();
  const c=await login();
  expect((await request('/api/tests','POST',{...payload,visitors:'lots'},c)).status).toBe(400);
  const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(32769));controller.close();}});
  const response=await app.request('/api/tests',{method:'POST',headers:{cookie:c},body:stream,duplex:'half'} as RequestInit);
  expect(response.status).toBe(413);
  expect(quota(ctx,'same',1,60000).allowed).toBe(true);
  expect(quota({...ctx},'same',1,60000).allowed).toBe(false);
 });
 it('B03 B15 requires permission for the 50-person preset and never starts a VM',async()=>{
  const {request,login,add,ctx,db}=setup();add();
  const prepare=vi.fn(); Object.assign(ctx,{fleet:{prepare}});
  const reply=await request('/api/quick-test','POST',{...payload,preset:'eu50'},await login());
  expect(reply.status).toBe(403); expect(prepare).not.toHaveBeenCalled();
  expect(db.prepare('SELECT count(*) n FROM runs').get()?.n).toBe(0);
 });
});
describe('G03 cancellation',()=>{
 it('B04 active deletion rejected and missing job always stops',async()=>{
  const {create,add,ctx,user}=setup();const p=add();const {run}=await create();
  const j=claimJob(ctx,p).job!;
  expect(()=>deleteRun(ctx,user.id,run.id)).toThrow();
  expect(abortCheck(ctx,p,'gone').abort).toBe(true);
  abortRun(ctx,user.id,run.id);expect(abortCheck(ctx,p,j.jobId).abort).toBe(true);
  completeJob(ctx,p,j.jobId,{result:result(j,p)});
  expect(getRunById(ctx,run.id)?.status).toBe('aborted');
  deleteRun(ctx,user.id,run.id);
  expect(abortCheck(ctx,p,j.jobId).abort).toBe(true);
 });
 it.each(['message','threshold'])('B05 one shard stops all active siblings via %s',async(mode)=>{
  const {add,ctx,create}=setup();const p=add(),q=add('bravo','us');
  await create(['eu','us']);
  const a=claimJob(ctx,p).job!,b=claimJob(ctx,q).job!;
  if(mode==='message') completeJob(ctx,p,a.jobId,{result:{...result(a,p),aborted:true}});
  else recordProgress(ctx,p,a.jobId,{active:3,sessions:3,rps:3,requests:3,p95TtfbMs:100,errorRate:1,t:1,windowErrors:3,windowRequests:3});
  expect(abortCheck(ctx,q,b.jobId).abort).toBe(true);
 });
});
describe('G04 recovery',()=>{
 it('B07 a failed worker cannot strand the next job',async()=>{
  const {add,ctx,create,db}=setup();const p=add(),q=add('bravo','us');await create(['eu','us']);
  const a=claimJob(ctx,p).job!;failJob(ctx,p,a.jobId,'failure');
  expect(db.prepare("SELECT COUNT(*) n FROM jobs WHERE status='queued'").get()?.n).toBe(0);
  const next=await create(['us']);expect(claimJob(ctx,q).job?.runId).toBe(next.run.id);
 });
 it('B08 A10 repeated result idempotent, wrong job, late failure and progress rejected',async()=>{
  const {add,ctx,create}=setup();const p=add();const {run}=await create();const j=claimJob(ctx,p).job!;
  const raw=result(j,p);expect(()=>completeJob(ctx,p,j.jobId,{result:{...raw,jobId:'wrong'}})).toThrow();
  expect(()=>completeJob(ctx,p,j.jobId,{result:{...raw,screenshots:{desktop:'data:image/svg+xml;base64,QQ=='}}})).toThrow();
  completeJob(ctx,p,j.jobId,{result:raw});completeJob(ctx,p,j.jobId,{result:raw});
  expect(()=>failJob(ctx,p,j.jobId,'late')).toThrow();
  expect(()=>recordProgress(ctx,p,j.jobId,{} as never)).toThrow();
  expect(getRunById(ctx,run.id)?.status).toBe('completed');
 });
 it('B09 watchdog reclaims an interrupted report exactly once',async()=>{
  const {add,ctx,create,db}=setup();const p=add();const {run}=await create();const j=claimJob(ctx,p).job!;
  db.prepare("UPDATE jobs SET status='completed',result_json=?").run(JSON.stringify(result(j,p)));
  db.exec("UPDATE runs SET status='aggregating',aggregation_until=1");
  watchdog(ctx);const before=getRunById(ctx,run.id)!;watchdog(ctx);
  expect(before.status).toBe('completed');expect(before.report_json).toBeTruthy();
  expect(getRunById(ctx,run.id)?.report_json).toBe(before.report_json);
 });
 it('B10 B11 B12 retires stale generations, reserves capacity, never extends a lease after expiry',async()=>{
  const {ctx,add,create,db}=setup();const p=add();const next=add();
  expect(heartbeatProbe(ctx,p.id).abortAll).toBe(true);expect(activeProbes(ctx)).toHaveLength(1);
  const {run}=await create();expect(activeProbes(ctx)).toHaveLength(0);
  const j=claimJob(ctx,next).job!;
  expect(j.deadlineAt).toBe(Date.parse(run.deadlineAt!)-ctx.config.testDeadlineGraceMs);
  db.exec("UPDATE jobs SET lease_expires_at=1");
  heartbeatProbe(ctx,next.id,{currentJobId:j.jobId});watchdog(ctx);
  expect(getRunById(ctx,run.id)?.status).toBe('failed');
 });
 it('B13 refuses unacknowledged result uploads',async()=>{
  vi.stubGlobal('fetch',async()=>new Response('no',{status:403}));
  try {expect(await postWithRetry('https://fixture.invalid',{}, {},()=>{},'test')).toBe(false);}
  finally {vi.unstubAllGlobals();}
 });
});
describe('G08 privacy',()=>{
 it('A05 A07 A13 B14 supports expiring summary-only sharing and permanent revocation without quota rollback',async()=>{
  const {add,ctx,create,db,request,login,user}=setup();const p=add();
  const c=await login(),other=await login('other@example.test');
  expect((await request('/api/tests','POST',{url:'http://user:pass@127.0.0.1/'},c)).status).toBe(400);
  const {run}=await create();const j=claimJob(ctx,p).job!;
  completeJob(ctx,p,j.jobId,{result:result(j,p)});
  expect((await request('/api/runs/'+run.id,'GET',undefined,other)).status).toBe(404);
  const share=updateRunVisibility(ctx,user.id,run.id,'public');
  expect(share.slug).not.toBe(run.slug);
  const res=await request('/r/'+share.slug);
  expect(res.status).toBe(200);expect(res.text).not.toContain('127.0.0.1');
  expect(res.headers.get('cache-control')).toContain('no-store');
  updateRunVisibility(ctx,user.id,run.id,'private');
  expect((await request('/r/'+share.slug)).status).toBe(404);
  const last=updateRunVisibility(ctx,user.id,run.id,'public');
  db.exec("UPDATE runs SET share_until=1");watchdog(ctx);
  expect((await request('/r/'+last.slug)).status).toBe(404);
  deleteRun(ctx,user.id,run.id);
  expect(db.prepare("SELECT COUNT(*) n FROM usage_ledger WHERE state='consumed'").get()?.n).toBe(1);
 });
});
describe('G10 operations',()=>{
 it('D11 D22 distinguishes liveness from idle capacity and paginates 201 reports',async()=>{
  const {request,db,add,ctx,user,login}=setup(); const cookie=await login();
  expect((await request('/api/health')).status).toBe(200);expect((await request('/readyz')).status).toBe(503);
  add();expect((await request('/readyz')).status).toBe(200);
  const sql=db.prepare("INSERT INTO runs (id,slug,user_id,url,host,profile,mode,status,plan_json,created_at,deadline_at,report_json,progress_json,raw_json,finished_at) VALUES(?,?,?,'https://fixture.invalid','fixture.invalid','launch','browser','completed','{}',?,1,?,?,?,?)");
  const marker='PRIVATE'.repeat(2000);
  for(let i=0;i<201;i++)sql.run('run'+i,'test'+i,user.id,i,marker,marker,marker,Date.now());
  const page=await request('/api/runs?limit=100&offset=100','GET',undefined,cookie);
  expect(page.data.runs).toHaveLength(100);expect(page.data.hasMore).toBe(true);expect(page.text).not.toContain('PRIVATE');
  expect(listRuns(ctx,user.id,100,200)).toHaveLength(1);
  const first=(await request('/api/runs?limit=5','GET',undefined,cookie)).data;
  sql.run('newer','newer',user.id,300,marker,marker,marker,Date.now());
  const second=(await request('/api/runs?limit=5&cursor='+first.nextCursor,'GET',undefined,cookie)).data;
  expect(second.runs[0].id).toBe('run195');
  const back=(await request('/api/runs?limit=5&cursor='+second.previousCursor,'GET',undefined,cookie)).data;
  expect(back.runs).toEqual(first.runs);
  expect((await request('/api/runs?cursor=???','GET',undefined,cookie)).status).toBe(400);
  db.exec('UPDATE runs SET finished_at=1');watchdog(ctx); expect(listRuns(ctx,user.id)).toHaveLength(0);
 });
});

describe('cross-component acceptance',()=>{
 it('G01 authenticated ownership recheck, stale claims and wrong users fail before traffic',async()=>{
   const {ctx,config,db,create,request,login,add}=setup();const p=add();
   config.requireDomainVerification=true;
   await expect(create()).rejects.toMatchObject({code:'DOMAIN_UNVERIFIED'});
   expect(db.prepare('SELECT count(*) n FROM jobs').get()?.n).toBe(0);
   config.requireDomainVerification=false;
   const {run}=await create();
   const other=await login('owner2@example.test');
   expect((await request('/api/runs/'+run.id+'/abort','POST',{},other)).status).toBe(403);
   expect((await request('/api/runs/'+run.id,'DELETE',undefined,other)).status).toBe(403);
   config.isProd=true;
   config.requireDomainVerification=true;
   db.prepare('UPDATE probes SET attested=1,canary_at=?').run(Date.now());
   expect(claimJob(ctx,p).job).toBeNull();
   expect(getRunById(ctx,run.id)?.status).toBe('failed');
 });
 it('G01 pins trust to a configured peer, applies the same IP to the echo route and limits',async()=>{
   const {config,app}=setup(); config.trustProxy=true; config.trustProxyMode='xff-rightmost';config.trustedProxyIps=['192.0.2.1'];
   const req=async(address:string,xff?:string)=>app.request('/api/ip',{headers:xff?{'x-forwarded-for':xff}:{}},{incoming:{socket:{remoteAddress:address}}});
   expect((await (await req('192.0.2.2','203.0.113.1')).json()).ip).toBe('192.0.2.2');
   expect((await (await req('192.0.2.1','203.0.113.1, 198.51.100.2')).json()).ip).toBe('198.51.100.2');
   expect((await req('192.0.2.1')).status).toBe(400);
 });
 it('G08 handles the complete request, claim, result, summary and owner deletion over the in-process API',async()=>{
   const {request,login,config,db}=setup(), cookie=await login();
   const reg=await request('/api/probes/register','POST',{name:'fixture',region:'eu',maxBrowsers:8},'',{'x-probe-join-token':config.probeJoinToken});
   const headers={'x-probe-id':reg.data.probeId,'x-probe-secret':reg.data.secret};
   const post=(path:string,data:unknown)=>request('/api/probes/'+path,'POST',data,'',headers);
   const started=await request('/api/tests','POST',{...payload,profile:'launch',visitors:6},cookie,keys);
   expect(started.status,started.text).toBe(201);
   const j=(await post('claim',{})).data.job as JobSpec;
   const raw={...fakeResult(j),schemaVersion:2,probeId:reg.data.probeId,unexpected:'SYNTHETIC_MARKER'};
   const progress={t:1,requests:20,sessions:4,active:3,rps:5,p95TtfbMs:200,errorRate:0,windowTtfb:[100,200],windowRequests:20,windowErrors:0};
   expect((await post('jobs/'+j.jobId+'/progress',progress)).status).toBe(200);
   const done=await post('jobs/'+j.jobId+'/complete',{status:'completed',result:raw});
   expect(done.status,done.text).toBe(200);
   expect(String(db.prepare('SELECT raw_json FROM runs').get()?.raw_json)).not.toContain('SYNTHETIC_MARKER');
   const path='/api/runs/'+started.data.run.id;
   expect((await request(path+'/report','GET',undefined,cookie)).data.report.run.status).toBe('completed');
   const share=await request(path,'PATCH',{visibility:'public'},cookie);
   expect((await request('/r/'+share.data.run.slug)).text).toContain('Shared summary');
   expect((await request(path,'DELETE',undefined,cookie)).status).toBe(200);
   expect((await request('/r/'+share.data.run.slug)).status).toBe(404);
 });
 it('G04 reopens a file-backed database after interruption with exactly one report and one usage entry',async()=>{
   const fs=await import('node:fs');const path=await import('node:path');const os=await import('node:os');
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-restart-'));
   const file=path.join(dir,'controller.db');
   const config=loadConfig({dbPath:file,allowPrivateTargets:true,requireDomainVerification:false,isProd:false,privateMode:false});
   let db=openDb(file);
   try {
     const uid=createUser(db,{email:'test@example.test'});
     const ctx={config,db};
     registerProbe(ctx,{name:'first'});const p=activeProbes(ctx)[0];
     const {run}=await createRun({ctx,user:uid,input:{url:'http://127.0.0.1/',visitors:5}});
     const j=claimJob(ctx,p).job!;
     db.prepare("UPDATE jobs SET status='completed',result_json=?").run(JSON.stringify(result(j,p)));
     db.exec("UPDATE runs SET status='aggregating',aggregation_until=1");
     expect(quota(ctx,'check',1,60000).allowed).toBe(true);
     db.close();
     db=openDb(file);watchdog({config,db});
     expect(quota({config,db},'check',1,60000).allowed).toBe(false);
     expect(getRunById({config,db},run.id)?.status).toBe('completed');
     expect(db.prepare("SELECT COUNT(*) n FROM usage_ledger WHERE state='consumed'").get()?.n).toBe(1);
   }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
 });
});
it('G04 B13 preserves one protected upload through process restart and clears it only on acknowledgement',async()=>{
  const {createOutbox}=await import('../../src/probe/outbox.js');
  const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-outbox-'));
  const binding=[dir,'ab'.repeat(32),'https://control.test','eu/worker'] as const;
  const item={url:'https://control.test/api/probes/jobs/abc/complete',headers:{secret:'SENSITIVE_MARKER'},payload:{status:'completed'},label:'fixture'};
  try {
    await expect(createOutbox(...binding,async()=>false).submit(item)).rejects.toThrow('not acknowledged');
    const pending=fs.readdirSync(dir);expect(pending).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir,pending[0])).includes('SENSITIVE_MARKER')).toBe(false);
    const ack=vi.fn(async()=>true);
    const restored=createOutbox(...binding,ack);
    await restored.flush();await restored.flush();
    expect(ack).toHaveBeenCalledTimes(1);expect(ack).toHaveBeenCalledWith(item);
    expect(fs.readdirSync(dir)).toHaveLength(0);
    await expect(restored.submit({...item,url:'https://different.test/api/probes/jobs/abc/fail'})).rejects.toThrow();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
it('G08 restores a real application snapshot into a separate directory without reactivating shares, tokens or ownership',async()=>{
  const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
  const {spawnSync}=await import('node:child_process');
  const {createHash}=await import('node:crypto');
  const {ctx,add,create,request,user,login}=setup();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-restore-'));
  const source=path.join(dir,'source.db'),stage=path.join(dir,'stage');
  try {
    const p=add(),cookie=await login();
    const token=(await request('/api/tokens','POST',{name:'fixture'},cookie)).data.token;
    const {run}=await create();
    const j=claimJob(ctx,p).job!;
    completeJob(ctx,p,j.jobId,{result:result(j,p)});
    const {slug}=updateRunVisibility(ctx,user.id,run.id,'public');
    ctx.db.prepare('VACUUM INTO ?').run(source);
    updateRunVisibility(ctx,user.id,run.id,'private');
    const digest=()=>createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const hash=digest();
    const res=spawnSync(process.execPath,['deploy/private/restore.mjs',source,hash,stage,user.email,run.id],{encoding:'utf8',env:{PATH:process.env.PATH}});
    expect(res.status,res.stderr).toBe(0);
    expect(digest()).toBe(hash);
    const db=openDb(path.join(stage,'loadparty.db'));
    try {
      const app=createApp({...ctx,db,rootDir:process.cwd()});
      expect((await app.request('/r/'+slug)).status).toBe(404);
      expect((await app.request('/api/runs',{headers:{cookie}})).status).toBe(401);
      expect((await app.request('/api/runs',{headers:{authorization:'Bearer '+token}})).status).toBe(401);
      expect(activeProbes({...ctx,db})).toHaveLength(0);
      expect(db.prepare('SELECT count(*) n FROM usage_ledger').get()?.n).toBe(1);
    }finally{db.close();}
  }finally{ctx.db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

it('G08 private demo stays private when the instance changes access mode',async()=>{
  const {config,db,ctx,add,request,login,user}=setup();
  config.ownerEmail=user.email;
  config.privateMode=true;
  config.demoTargetUrl='http://127.0.0.1/demo-site/';
  config.demoEnabled=true;
  config.demoRateLimitSeconds=0;
  add();
  const cookie=await login();
  const created=await request('/api/demo','POST',{visitors:4,holdSeconds:8,rampSeconds:2},cookie);
  expect(created.status).toBe(201);
  const run=created.data.run;
  expect(run.visibility).toBe('private');
  expect(getRunById(ctx,run.id)?.visibility).toBe('private');
  expect((await request('/api/runs/'+run.id,'GET',undefined,cookie)).data.run.visibility).toBe('private');
  config.privateMode=false;
  for (const path of ['/r/'+run.slug,'/api/runs/'+run.id,'/api/runs/'+run.id+'/report']) {
    expect((await request(path)).status).toBe(404);
  }
  db.close();
});
