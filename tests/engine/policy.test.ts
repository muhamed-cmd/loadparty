import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import type { JobSpec, Scenario } from '../../src/core/types.js';
import { resolveProfile } from '../../src/core/profiles.js';
import { INIT_SCRIPT, CHROMIUM_ARGS, DESKTOP_UA, MOBILE_UA } from '../../src/engine/browser.js';
import { runJob } from '../../src/engine/index.js';
import { approvedGet, publicUrl, requireIsolation, runHeaders } from '../../src/engine/policy.js';
import { runProtocolLoop } from '../../src/engine/protocol.js';
import { type EgressPlan, verifyEgress } from '../../src/engine/egress.js';
import { RunState } from '../../src/engine/state.js';
import * as support from '../../src/engine/support.js';

const url='http://127.0.0.1:8080/';
const profile=resolveProfile('scale',{visitors:10,rampSeconds:0,holdSeconds:5}).profile;
function fixture() {
  const job:JobSpec={jobId:'fixture',runId:'run_1',targetUrl:url,profile,region:'local',visitorStart:0,visitors:1,
    protocolVisitors:1,coldSessions:0,mobileShare:0,ipMode:'probe',echoUrl:url+'echo',allowPrivateTargets:true,
    deadlineAt:Date.now()+10000,abortPolicy:profile.abort};
  const plan:EgressPlan={mode:'probe',entries:[{kind:'direct',info:{source:'probe-direct',family:'v4',role:'probe',verified:false,region:'local'}}],warnings:[]};
  const state=new RunState(Date.now(),job.deadlineAt);
  const scenario:Scenario={targetUrl:url,recordedAt:'fixture',durationMs:100,requests:[
    {url:url+'style.css',method:'GET',resourceType:'style',headers:{},startOffsetMs:100},
    {url:'http://127.0.0.1:9090/unapproved',method:'GET',resourceType:'script',headers:{},startOffsetMs:110},
    {url:url+'update',method:'POST',resourceType:'fetch',headers:{},startOffsetMs:120},
  ]};
  return {job,plan,state,scenario,target:{url,host:'127.0.0.1',addresses:['127.0.0.1'],hasIpv6:false},log:()=>{}};
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.useRealTimers();});
describe('Offline engine controls',()=>{
  it('uses the exact origin, GET and explicit identification',()=>{
    for (const other of ['https://127.0.0.1:8080/', 'http://127.0.0.1:8081/', 'http://localhost:8080/', 'file:///']) {
      expect(approvedGet(other,'GET',url)).toBe(false);
    }
    expect(approvedGet(url,'POST',url)).toBe(false);
    expect(approvedGet(url+'asset','GET',url)).toBe(true);
    expect(runHeaders(fixture().job)['x-loadparty-run']).toBe('run_1');
    expect(DESKTOP_UA).toMatch(/LoadPartyBot/);
    expect(MOBILE_UA).toMatch(/LoadPartyBot/);
    expect(CHROMIUM_ARGS.join(' ')).not.toMatch(/AutomationControlled|no-sandbox/);
  });
  it('restricts browser proxy tunnels to the approved HTTPS authority',()=>{
    const target=new URL('https://fixture.test/page');
    expect(support.approvedTunnel(target,'fixture.test',443)).toBe(true);
    expect(support.approvedTunnel(target,'echo.test',443)).toBe(false);
    expect(support.approvedTunnel(target,'fixture.test',8443)).toBe(false);
    expect(support.approvedTunnel(new URL('http://fixture.test'),'fixture.test',443)).toBe(false);
  });
  it('refuses unattested workers, private-network dispatch and sensitive targets',()=>{
    vi.stubEnv('LOADPARTY_ISOLATION_ATTESTED','');
    const {job}=fixture();
    expect(()=>requireIsolation({...job,targetUrl:'https://fixture.test/',allowPrivateTargets:false})).toThrow(/isolated/);
    expect(()=>requireIsolation({...job,targetUrl:'http://192.168.1.1/'})).toThrow(/isolated/);
    expect(()=>requireIsolation({...job,targetUrl:'https://user:pass@fixture.test/'})).toThrow(/credentials/);
    expect(()=>requireIsolation({...job,targetUrl:'file:///etc/passwd'})).toThrow(/HTTP/);
    expect(publicUrl('https://user:pass@fixture.test/path?q=sensitive#fragment')).toBe('https://fixture.test/path');
    expect(support.endpointPath('https://app.test/a?token=x')).toBe('GET https://app.test/a');
    expect(support.endpointPath('https://a.test/p')).not.toBe(support.endpointPath('https://b.test/p'));
    expect(support.endpointPath(url,'POST')).not.toBe(support.endpointPath(url,'GET'));
  });
  it('stops cancelled setup before any request',async()=>{
    const spy=vi.spyOn(support,'requestVia');
    const raw=await runJob(fixture().job,{shouldAbort:()=>true});
    expect(raw.aborted).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });
  it('rejects preflight if the full workload cannot fit',async()=>{
    await expect(runJob({...fixture().job,deadlineAt:Date.now()+2000})).rejects.toThrow(/Insufficient/);
  });
  it('ignores malformed echo responses',async()=>{
    const {plan}=fixture();
    vi.spyOn(support,'requestVia').mockResolvedValue({status:200,body:Buffer.from('not an IP'),bytes:9,headers:{},ttfbMs:1});
    await verifyEgress(plan,url);
    expect(plan.entries[0]!.info.verified).toBe(false);
  });
  it.each([302,503])('stops a replay after terminal HTML %s',async status=>{
    vi.useFakeTimers();
    const f=fixture();
    const spy=vi.spyOn(support,'requestVia').mockResolvedValue({status,body:Buffer.alloc(0),bytes:0,headers:{location:url},ttfbMs:30});
    const result=runProtocolLoop(f);
    await vi.advanceTimersByTimeAsync(5001);
    expect((await result).failed).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it('respects asset offsets, scope and run identity',async()=>{
    vi.useFakeTimers();
    const f=fixture();
    const spy=vi.spyOn(support,'requestVia').mockResolvedValue({status:200,body:Buffer.alloc(0),bytes:0,headers:{},ttfbMs:30});
    const result=runProtocolLoop(f);
    await vi.advanceTimersByTimeAsync(99);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(f.state.replayActive).toBe(1);
    await vi.advanceTimersByTimeAsync(4902);
    expect((await result).requests).toBe(2);
    expect(spy.mock.calls.map(c=>c[0])).toEqual([url,url+'style.css']);
    for (const call of spy.mock.calls) expect(call[1]?.headers?.['x-loadparty-run']).toBe('run_1');
  });
  it('propagates cancellation through a pending request and joins the replay worker',async()=>{
    vi.useFakeTimers();
    const f=fixture();
    const spy=vi.spyOn(support,'requestVia').mockImplementation((_url,opts)=>new Promise((_resolve,reject)=>{
      opts?.signal?.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true});
    }));
    const result=runProtocolLoop(f);
    await vi.advanceTimersByTimeAsync(5);
    f.state.abort('user');
    expect((await result).iterations).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(f.state.inFlight).toBe(0);
    expect(f.state.replayActive).toBe(0);
  });
  it('publishes rolling counts, comparable samples and separate active gauges',()=>{
    const {state}=fixture();
    state.beginSession(); state.replayActive=3;state.inFlight=2;
    for(let i=0;i<101;i++){state.recordHtmlTtfb(i===0?5000:100);state.recordRequest(i<16);}
    const p=state.progress(Date.now(),profile.abort);
    expect(p).toMatchObject({active:4,p95TtfbMs:100,windowRequests:101,windowErrors:16});
    expect(state.evaluateAbort(Date.now(),profile.abort)).toMatch(/error rate/);
    expect(state.sample(Date.now())).toMatchObject({active:4,browserActive:1,replayActive:3,inFlight:2});
  });
  it('collects CLS windows, painted area, encoded bytes and observation-window blocking time',()=>{
    const listeners:Record<string,(list:{getEntries:()=>unknown[]})=>void>={};
    class Observer { constructor(readonly cb:(list:{getEntries:()=>unknown[]})=>void){} observe({type}:{type:string}) {listeners[type]=this.cb;} }
    const window:{__loadparty?:{cls:number,tbt:number,lcpElement:{sizeBytes:number,paintedArea:number}}}={};
    runInNewContext(INIT_SCRIPT,{window,PerformanceObserver:Observer,
      performance:{getEntriesByType:()=>[],getEntriesByName:()=>[{encodedBodySize:12000}]}});
    listeners['layout-shift']!({getEntries:()=>[0,2000].map(startTime=>({entryType:'layout-shift',value:.08,startTime}))});
    listeners['largest-contentful-paint']!({getEntries:()=>[{entryType:'largest-contentful-paint',url:url+'asset',size:800000,startTime:1000}]});
    listeners.longtask!({getEntries:()=>[30,60,90].map(duration=>({entryType:'longtask',duration}))});
    expect(window.__loadparty).toMatchObject({cls:.08,tbt:50,lcpElement:{sizeBytes:12000,paintedArea:800000}});
  });
});
