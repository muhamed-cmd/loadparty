import type { RawRunData, BrowserSession, RunReport } from '../../src/core/types.js';
import { buildReport } from '../../src/core/report.js';
import { resolveProfile } from '../../src/core/profiles.js';

const SAMPLE_START = Date.parse('2026-12-17T14:32:00.000Z');
function mockShot(w: number, h: number, title: string, dark = false): string {
  const bg = dark ? '#0e1726' : '#f7f5ff';
  const fg = dark ? '#eef2ff' : '#172036';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6254f5"/><stop offset="100%" stop-color="#9b90ff"/></linearGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="${bg}"/>` +
    `<rect width="${w}" height="40" fill="${dark ? '#0b1322' : '#ffffff'}" opacity=".85"/>` +
    `<circle cx="18" cy="20" r="5" fill="#6254f5"/>` +
    `<rect x="30" y="17" width="70" height="6" rx="3" fill="${dark ? '#334155' : '#dfe3ec'}"/>` +
    `<text x="16" y="${Math.round(h * 0.34)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.055)}" font-weight="700" fill="${fg}">${title}</text>` +
    `<text x="16" y="${Math.round(h * 0.34) + Math.round(w * 0.045)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.022)}" fill="${dark ? '#94a3b8' : '#5d6879'}">Plan, write and ship without the tab chaos.</text>` +
    `<rect x="16" y="${Math.round(h * 0.34) + Math.round(w * 0.06)}" width="${Math.round(w * 0.28)}" height="${Math.round(w * 0.055)}" rx="${Math.round(w * 0.02)}" fill="#0d1526"/>` +
    `<text x="${Math.round(16 + w * 0.06)}" y="${Math.round(h * 0.34) + Math.round(w * 0.06) + Math.round(w * 0.018)}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(w * 0.02)}" font-weight="700" fill="#ffffff">Join the waitlist</text>` +
    `<rect x="${Math.round(w * 0.58)}" y="${Math.round(h * 0.22)}" width="${Math.round(w * 0.3)}" height="${Math.round(h * 0.42)}" rx="12" fill="#ffffff" stroke="#e3e7ef"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.26)}" width="${Math.round(w * 0.24)}" height="${Math.round(h * 0.18)}" rx="8" fill="url(#g)"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.48)}" width="${Math.round(w * 0.2)}" height="6" rx="3" fill="#dfe3ec"/>` +
    `<rect x="${Math.round(w * 0.61)}" y="${Math.round(h * 0.54)}" width="${Math.round(w * 0.14)}" height="5" rx="2.5" fill="#eaedf3"/>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const SAMPLE_LABEL = 'Sample report';

// A synthetic trace supplies inputs only. The production reducer owns every displayed result.
export function sampleReport(): RunReport {
  const {profile} = resolveProfile('crowd',{visitors:40,rampSeconds:10,holdSeconds:120});
  const url = 'https://northstar.example/';
  const raw: RawRunData[] = [];
  let offset = 0;
  for (const [region,n,prefix] of [['eu',20,'198.51.100'],['us',12,'203.0.113'],['apac',8,'192.0.2']] as const) {
    const sessions: BrowserSession[] = [];
    for (let i=0;i<168;i++) {
      const index=i%40;
      if (index<offset || index>=offset+n) continue;
      const id='s'+i;
      const ip=prefix+'.'+(index-offset+1);
      const mobile = index%10<3;
      const t = Math.floor(i/40)*28+Math.floor(index/4);
      const failed = i>=40 && i<157;
      const second = i>=60 && i<120;
      const reqs = i < 98 ? 59 : 58;
      const status = failed ? 429:200;
      const atMs = SAMPLE_START + (t+2)*1000;
      const errors = [];
      if (failed) errors.push({kind:'http' as const, status:429,url:url+'api/availability',endpoint:'/api/availability',atMs});
      if (second) errors.push({kind:'http' as const,status:503,url:url+'api/catalogue',endpoint:'/api/catalogue',atMs});
      if (i<3) errors.push({kind:'js' as const,message:'Fixture error',atMs});
      sessions.push({id,visitorIndex:index,sessionIndex:Math.floor(i/40),region,device:mobile?'mobile':'desktop',
        mobileControls:mobile?{device:true,cpu:true,network:true}:undefined,
        cohort:i<5?'cold':'warm',startedAt:SAMPLE_START+t*1000,startedSecond:t,durationMs:18000,
        ok:true,status:200,egressIp:ip,egressSource:ip,
        metrics:{ttfbMs:1280,lcpMs:mobile?3600:1700,cls:.13,tbtMs:100},
        lcpElement:{tag:'img',url:url+'hero.webp',sizeBytes:750000,paintedArea:135000},
        requests:{total:reqs,failed:Number(failed)+Number(second),bytes:900000,
          byType:{document:{count:1,bytes:20000},image:{count:1,bytes:750000},fetch:{count:2,bytes:10000},script:{count:reqs-4,bytes:120000}},
          endpoints:{'/api/availability':{requests:1,failed:Number(failed),statuses:{[status]:1}},
            '/api/catalogue':{requests:1,failed:Number(second),statuses:{[second?503:200]:1}},
            '/':{requests:1,failed:0,statuses:{200:1}},'/hero.webp':{requests:1,failed:0,statuses:{200:1}},
            '/bundle':{requests:reqs-4,failed:0,statuses:{200:reqs-4}}},
          slowest:[{url:url+'hero.webp',type:'image',status:200,ms:1400,bytes:750000}],thirdParties:[]},
        errors,cache:{html:'HIT'}});
    }
    const timeSeries = Array.from({length:141},(_,t)=>{
      const active = sessions.filter(s=>s.startedSecond<=t && s.startedSecond+18>t).length;
      const events = sessions.filter(s=>s.startedSecond+2===t);
      return { t,active,browserActive:active,replayActive:0,ttfb:events.map(()=>1280),
        requests:events.reduce((a,s)=>a+s.requests.total,0),errors:events.reduce((a,s)=>a+s.requests.failed,0) };
    });
    raw.push({schemaVersion:2,synced:true,probeId:region,region,jobId:region,startedAt:SAMPLE_START,
      finishedAt:SAMPLE_START+140000,aborted:false,ipModeRequested:'crowd',ipModeUsed:'crowd',visitorsAssigned:n,
      browserVisitorsAssigned:n,protocolVisitorsAssigned:0,protocol:null,browserSessions:sessions,timeSeries,
      egress:Array.from({length:n},(_,i)=>({source:prefix+'.'+(i+1),observedIp:prefix+'.'+(i+1),verified:true,family:'v4',role:'crowd',region})),
      target:{url,host:'northstar.example',addresses:[],hasIpv6:false},warnings:[],errors:[]});
    offset += n;
  }
  const report=buildReport({profile,raw,run:{id:'sample',slug:'sample',url,host:'northstar.example',label:SAMPLE_LABEL,
    startedAt:SAMPLE_START,finishedAt:SAMPLE_START+140000,status:'completed',mode:'crowd',profile:'crowd',visibility:'public'},
    warnings:['All sample data is illustrative and fictional.']});
  report.generatedAt = report.run.finishedAt;
  report.screenshots = { desktop:mockShot(640,400,'A sample workspace'), mobile:mockShot(390,700,'A sample workspace') };
  return report;
}

function isPlain(o: unknown): o is Record<string, unknown> {
  return !!o && typeof o === 'object' && !Array.isArray(o);
}

function merge<T>(base: T, patch: unknown): T {
  if (isPlain(base) && isPlain(patch)) {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const k of Object.keys(patch)) out[k] = merge((base as Record<string, unknown>)[k], patch[k]);
    return out as T;
  }
  return patch === undefined ? base : (patch as T);
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[] ? DeepPartial<U>[] | U[] : T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export type ReportOverrides = DeepPartial<RunReport>;

export function makeReport(overrides: ReportOverrides = {}): RunReport {
  return merge(sampleReport(), overrides);
}

export { SAMPLE_LABEL };
