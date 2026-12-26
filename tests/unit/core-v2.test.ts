import {describe,expect,it} from 'vitest';
import {resolveProfile} from '../../src/core/profiles.js';
import {buildReport} from '../../src/core/report.js';
import {grade} from '../../src/core/policy.js';
import {addTiming,histogramStats} from '../../src/core/stats.js';
import {renderReportHTML} from '../../src/report/index.js';
import {fakeResult} from '../integration/helpers.js';
import {sampleReport} from '../report/fixture.js';
import type {JobSpec,RawRunData} from '../../src/core/types.js';

function shard(n=10,start=0,replay=0) {
  const name = start?'us':'eu';
  const r = fakeResult({jobId:name,region:name,visitorStart:start,visitors:n,protocolVisitors:replay,
    ipMode:'auto',coldSessions:2,targetUrl:'https://fixture.test/'} as JobSpec);
  r.visitorsAssigned=n+replay;
  r.schemaVersion=2;
  r.synced=true;
  r.browserVisitorsAssigned=n;
  for (const s of r.browserSessions) {
    s.id=name+s.id;
    if (s.device==='mobile') s.mobileControls={device:true,cpu:true,network:true};
  }
  return r;
}
function report(raw:RawRunData[],n=10,scale=false) {
  const {profile}=resolveProfile(scale?'scale':'launch',{visitors:n});
  return buildReport({profile,raw,run:{profile:profile.name,mode:profile.mode,id:'test',slug:'test',
    url:'https://fixture.test/',host:'fixture.test',visibility:'private',startedAt:raw[0]!.startedAt,
    finishedAt:raw.at(-1)!.finishedAt,status:'completed'}});
}

describe('Workload evidence and report policy v2',()=>{
  it('refuses partial, duplicate and aborted records',()=>{
    expect(report([shard(1)],40).run.verdict).toBe('inconclusive');
    const r=shard();
    expect(report([r]).run.verdict).toBe('pass');
    r.browserSessions.push(r.browserSessions[0]!);
    expect(report([r]).run.verdict).toBe('inconclusive');
    r.browserSessions.pop();r.aborted=true;
    expect(report([r]).run.verdict).toBe('inconclusive');
  });
  it('distinguishes replay assignment and delivery and reports the measured peaks',()=>{
    const r=shard(12,0,188);
    const missing=report([r],200,true);
    expect(missing.regions[0]!.visitors).toBe(200);
    expect(missing.run.verdict).toBe('inconclusive');
    const ids=Array.from({length:188},(_,i)=>i);
    r.protocol={iterations:188,visitorIds:ids,completedVisitorIds:ids,requests:188,failed:0,
      statusCounts:{200:188},bytes:0,htmlHistogram:{5000:188},htmlTtfbSamples:[],requestTtfbSamples:[],errors:[],endpoints:{}};
    Object.assign(r.timeSeries[1]!,{active:200,browserActive:12,replayActive:188,inFlight:52});
    const result=report([r],200,true);
    expect(result.summary).toMatchObject({peakActive:200,browserPeak:12,replayPeak:188,coverage:{complete:true}});
    expect(result.summary.ttfb!.p95).toBe(180);
    expect(result.summary.protocolTtfb!.p95).toBe(5000);
    r.protocol.completedVisitorIds=[...ids.slice(0,-1),0];
    expect(report([r],200,true).run.verdict).toBe('inconclusive');
  });
  it('aligns probes by actual epoch and rejects unconfirmed clocks',()=>{
    const a=shard(2), b=shard(2,2);
    b.startedAt=a.startedAt+60_000;
    expect(report([a,b],4).summary.peakActive).toBe(2);
    expect(report([a,b],4).run.verdict).toBe('inconclusive');
    b.startedAt=a.startedAt;
    expect(report([a,b],4).summary.peakActive).toBe(4);
    b.synced=false;
    expect(report([a,b],4).run.verdict).toBe('inconclusive');
  });
  it('excludes unused, invalid and unverified IP claims',()=>{
    const r=shard(1);
    r.egress.push({...r.egress[0]!,observedIp:'192.0.2.3'});
    expect(report([r],1).summary.uniqueIps).toBe(1);
    r.browserSessions[0]!.egressIp='probe-direct';
    expect(report([r],1).summary.uniqueIps).toBe(0);
    r.browserSessions[0]!.egressIp='::ffff:127.0.0.1';
    r.egress[0]!.verified=false;
    expect(report([r],1).summary.verifiedIps).toBe(0);
  });
  it('checks critical outages even when a busier route has more failed requests',()=>{
    const r=shard();
    for(const [i,s] of r.browserSessions.entries()){
      const failed=i===0?2:1;
      Object.assign(s.requests,{total:301,failed:failed+1,endpoints:{
        '/busy':{requests:300,failed,statuses:{500:failed,200:300-failed}},
        '/critical':{requests:1,failed:1,statuses:{503:1}},
      }});
    }
    const result=report([r]);
    expect(result.summary).toMatchObject({requests:3010,failedRequests:21});
    expect(result.run.verdict).toBe('fail');
    expect(result.errors.endpoints[0]!.endpoint).toBe('/critical');
  });
  it('requires applied controls for mobile results and never substitutes desktop',()=>{
    const r=shard();
    for(const s of r.browserSessions) if(s.mobileControls) s.mobileControls.cpu=false;
    const result=report([r]);
    expect(result.summary.lcpMobile).toBeNull();
    expect(result.warnings.join(' ')).toContain('lacked verified controls');
    expect(renderReportHTML(result)).toContain('mobile LCP <b>unavailable');
  });
  it.each([['ttfb',1200,2500],['error',.01,.05],['mobile',2500,4000]] as const)('uses inclusive upper limits for %s',(name,w,f)=>{
    expect(grade(name,w,2)).toBe('pass');
    expect(grade(name,w+.001,2)).toBe('warn');
    expect(grade(name,f,2)).toBe('warn');
    expect(grade(name,f+.001,2)).toBe('fail');
  });
  it('requires two qualified samples for a hard mobile decision',()=>{
    expect(grade('mobile',4001,0)).toBe('info');
    expect(grade('mobile',4001,1)).toBe('info');
    expect(grade('mobile',4001,2)).toBe('fail');
  });
  it('explains uniform slow documents and never emits a positive default',()=>{
    const r=shard();
    for(const s of r.browserSessions) s.metrics.ttfbMs=3000;
    const out=report([r]);
    expect(out.run.verdict).toBe('fail');
    expect(out.findings.some(f=>f.title.includes('TTFB'))).toBe(true);
    expect(renderReportHTML(out)).not.toContain('No launch-blocking issues');
  });
  it('does not classify unrelated text or throttling as bot blocking',()=>{
    const r=shard();
    for(const s of r.browserSessions.slice(0,2)) s.errors.push({kind:'js',message:'bottom layout error'});
    expect(report([r]).run.verdict).toBe('pass');
    for(const s of r.browserSessions.slice(0,2)) {s.status=429;s.ok=false;}
    expect(report([r]).run.verdict).toBe('fail');
    for(const s of r.browserSessions.slice(0,2)) s.status=403;
    expect(report([r]).run.verdict).toBe('inconclusive');
  });
  it('counts attempts separately from first and eventual success',()=>{
    const r=shard(1);
    const first=r.browserSessions[0]!;
    r.browserSessions.push({...first,id:'retry',startedAt:first.startedAt+1000,attempts:2});
    first.ok=false;
    const out=report([r],1);
    expect(out.summary.coverage).toMatchObject({browserStarted:1,attempts:2,firstTrySuccesses:0,eventualSuccesses:1,logicalSessions:1});
  });
  it('pools unequal buckets and uses failure event time',()=>{
    const r=shard();
    r.timeSeries=[{t:0,active:1,ttfb:[100],requests:1,errors:0},
      {t:8,active:10,ttfb:Array(100).fill(100),requests:100,errors:0},{t:9,active:10,ttfb:[5000],requests:1,errors:1}];
    const s = r.browserSessions[0]!;
    s.errors.push({kind:'http',status:503,endpoint:'/api/ok',atMs:r.startedAt+9000});
    s.requests.endpoints['/api/ok']={requests:1,failed:1,statuses:{503:1}};
    s.requests.failed=1;
    const result=report([r]);
    expect(result.summary.peakP95).toBe(100);
    expect(result.checks.find(c=>c.name==='Error onset')?.detail).toContain('9s');
  });
  it('uses the mobile element and measured resource bytes for recommendations',()=>{
    const r=shard();
    for(const s of r.browserSessions) {
      const mobile=s.device==='mobile';
      s.metrics.lcpMs=mobile?3300:1200;
      s.lcpElement={tag:'img',url:mobile?'https://fixture.test/mobile':'https://fixture.test/desktop',paintedArea:800000,sizeBytes:mobile?5000:900000};
    }
    const f=report([r]).findings.find(f=>f.id==='mobile-lcp')!;
    expect(f.title).not.toContain('Replace');
    expect(f.body).toContain('/mobile');
    expect(f.body).not.toContain('/desktop');
  });
  it('counts every timing after five thousand observations with bounded bins',()=>{
    const histogram:Record<string,number>={};
    for(let i=0;i<10000;i++) addTiming(histogram,i<9400?100:5000);
    expect(histogramStats(histogram)?.count).toBe(10000);
    expect(histogramStats(histogram)?.p95).toBeGreaterThanOrEqual(5000);
    expect(histogramStats(histogram)?.p95).toBeLessThan(5052);
    expect(Object.keys(histogram)).toHaveLength(2);
  });
  it('sample uses the same policy with consistent counts and stable per-page medians',()=>{
    const result=sampleReport();
    expect(result.run.verdict).toBe('caveats');
    expect(result.summary.coverage?.complete).toBe(true);
    expect(result.summary.requests).toBe(result.regions.reduce((a,r)=>a+r.requests,0));
    expect(result.resources.byDevice?.desktop.bytesMedian).toBe(900000);
    expect(result.resources.byType.find(b=>b.type==='image')?.bytes).toBe(168*750000);
    expect(result.findings).toHaveLength(4);
  });
});
