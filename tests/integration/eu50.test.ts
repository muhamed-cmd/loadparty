import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobSpec, QuickPresetPublic } from '../../src/core/types.js';
import { createApp } from '../../src/server/app.js';
import { loadConfig, validatePrivateConfig } from '../../src/server/config.js';
import { openDb } from '../../src/server/db.js';
import { fakeResult } from './helpers.js';

const url = 'http://127.0.0.1/fixture';
const eu = {url,preset:'eu50'};
const cleanups: (()=>void)[] = [];
afterEach(()=>{
  vi.unstubAllGlobals();
  while(cleanups.length) cleanups.pop()!();
});

async function setup(pro=true) {
  const db=openDb(':memory:');
  cleanups.push(()=>db.close());
  const config=loadConfig({
    dbPath:':memory:',publicUrl:'http://127.0.0.1:4310',host:'127.0.0.1',
    isProd:false,devAuth:true,privateMode:false,sessionSecret:'fixture-only',allowPrivateTargets:true,
    requireDomainVerification:false,allowAnonymousQuickTest:false,probeLocal:false,probeRegion:'us',
    probeJoinToken:'fixture-only-eu-join',demoEnabled:false,
    eu50:{region:'eu',visitors:50,rampSeconds:10,holdSeconds:20,label:'EU'},
  });
  const network=vi.fn(async()=>{throw Error('Network calls forbidden');});
  vi.stubGlobal('fetch',network);
  const ctx={config,db,rootDir:process.cwd()};
  const app=createApp(ctx);
  type Headers=Record<string,string>;
  const request=async (path:string,body?:unknown,headers:Headers={})=>{
    const response=await app.request(path,{method:body===undefined?'GET':'POST',
      headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();
    return {status:response.status,headers:response.headers,text,data:response.headers.get('content-type')?.includes('json')?JSON.parse(text):null};
  };
  const signedIn=await request('/api/auth/dev',{email:'eu@example.test'});
  const cookie=signedIn.headers.get('set-cookie')!.split(';')[0];
  if(pro) db.exec("UPDATE users SET plan='pro'");
  const quick=(body:unknown=eu)=>request('/api/quick-test',body,{cookie});
  const register=async(region:string,maxBrowsers:number)=>{
    const reg=await request('/api/probes/register',{name:region+'-fixture',region,maxBrowsers},{'x-probe-join-token':config.probeJoinToken});
    expect(reg.status,reg.text).toBe(201);
    return {'x-probe-id':reg.data.probeId as string,'x-probe-secret':reg.data.secret as string};
  };
  const preset=async()=>(await request('/api/meta')).data.quickTest.presets?.find((p:QuickPresetPublic)=>p.name==='eu50');
  const claim=async(headers:Headers):Promise<JobSpec|null>=>(await request('/api/probes/claim',{},headers)).data.job;
  const noJobs=()=>{
    for(const table of ['runs','jobs','usage_ledger']) expect(db.prepare('SELECT COUNT(*) n FROM '+table).get()?.n).toBe(0);
    expect(network).not.toHaveBeenCalled();
  };
  return {config,db,network,cookie,request,quick,register,preset,claim,noJobs};
}

describe('EU preset uses existing capacity only',()=>{
  it('rejects cloud configuration and exposes no start or stop operation',async()=>{
    const {config,request,cookie,noJobs}=await setup();
    expect(config.fleet).toBeUndefined();
    const fleet={region:'eu',project:'fixture',zone:'eu-a',instance:'worker',idleStopMinutes:10,warmupSeconds:75};
    expect(()=>validatePrivateConfig({...config,fleet})).toThrow(/disabled/);
    for(const op of ['start','stop']) expect((await request('/api/admin/fleet/'+op,{}, {cookie})).status).toBe(404);
    noJobs();
  });
  it('does not wake an offline region or fall back to US',async()=>{
    const {register,preset,quick,noJobs}=await setup();
    await register('us',60);
    expect(await preset()).toBeUndefined();
    for(let i=0;i<2;i++) {
      const r=await quick();
      expect(r.status,r.text).toBe(503);
      expect(r.data.error).toBe('PRESET_REGION_OFFLINE');
      expect(r.headers.has('retry-after')).toBe(false);
    }
    noJobs();
  });
  it('reports insufficient EU capacity',async()=>{
    const {register,preset,quick,noJobs}=await setup();
    await register('eu',10);
    expect(await preset()).toMatchObject({available:false,ready:false,fleet:'none',reason:expect.stringMatching(/10 browsers/)});
    const r=await quick();
    expect(r.status,r.text).toBe(503);
    expect(r.data.error).toBe('CAPACITY');
    noJobs();
  });
  it('requires authentication and rejects a 50-person preset on a free plan',async()=>{
    const {register,request,quick,noJobs}=await setup(false);
    await register('eu',60);
    expect((await request('/api/quick-test',eu)).status).toBe(401);
    const denied=await quick();
    expect(denied.status,denied.text).toBe(403);
    expect(denied.data.error).toBe('PLAN_REQUIRED');
    noJobs();
  });
  it('rejects invalid URLs and unknown presets before any work',async()=>{
    const {register,quick,noJobs}=await setup();
    await register('eu',60);
    expect((await quick({url,preset:'unknown'})).status).toBe(400);
    expect((await quick({...eu,url:'ftp://127.0.0.1/'})).status).toBe(400);
    noJobs();
  });
  it('claims exactly one 50-visitor EU job, records the report and keeps ordinary quick tests on US',async()=>{
    const {db,request,register,preset,quick,claim,cookie,network}=await setup();
    const us=await register('us',40), worker=await register('eu',60);
    expect(await preset()).toMatchObject({name:'eu50',region:'eu',visitors:50,available:true,ready:true,fleet:'none'});
    const created=await quick();
    expect(created.status,created.text).toBe(201);
    expect(db.prepare('SELECT COUNT(*) n FROM jobs').get()?.n).toBe(1);
    expect(await claim(us)).toBeNull();
    const job=(await claim(worker))!;
    expect(job).toMatchObject({region:'eu',visitors:50,profile:{visitors:50,maxSessionsPerVisitor:1,retryTransient:true}});
    const result={...fakeResult(job),probeId:worker['x-probe-id'],schemaVersion:2};
    const done=await request('/api/probes/jobs/'+job.jobId+'/complete',{result,status:'completed'},worker);
    expect(done.status,done.text).toBe(200);
    const detail=await request('/api/runs/'+created.data.run.id,undefined,{cookie});
    expect(detail.data.run.status).toBe('completed');
    expect(detail.data.report.summary.sessions).toBe(50);
    expect(detail.data.report.method.probeRegions).toEqual(['EU']);
    const ordinary=await quick({url});
    expect(ordinary.status,ordinary.text).toBe(201);
    expect((await claim(us))?.region).toBe('us');
    expect(await claim(worker)).toBeNull();
    expect(network).not.toHaveBeenCalled();
  });
});
