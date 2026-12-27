import { z } from 'zod';
import type { JobSpec, RawRunData } from '../core/types.js';

const count=z.number().finite().int().min(0).max(Number.MAX_SAFE_INTEGER);
const measure=z.number().finite().min(0).max(1e12);
const text=z.string().max(4096);
const identifier=z.string().min(1).max(128);
const region=z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/);
const timing=z.array(measure).max(50000);
const image=z.string().max(1500000).regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+=*$/).refine(v=>{
  const data=Buffer.from(v.slice(v.indexOf(',')+1),'base64');
  return v.startsWith('data:image/jpeg') ? data.length>=4 && data.readUInt16BE()===0xffd8 && data.readUInt16BE(data.length-2)===0xffd9 :
    data.length>=24 && data.subarray(0,8).toString('hex')==='89504e470d0a1a0a' && data.subarray(-8).toString('hex')==='49454e44ae426082';
});
const screenshots=z.object({desktop:image.optional(),mobile:image.optional()}).strict();
const fields={
  visitors:count.min(1).max(1000).optional(),holdSeconds:count.min(1).max(900).optional(),
  rampSeconds:count.max(180).optional()
};
const url=z.string().trim().min(1).max(2048);
export const createSchema=z.object({
  url,...fields,profile:z.enum(['launch','scale','crowd']).optional(),regions:z.array(region).max(6).optional(),
  visibility:z.enum(['private','public']).optional(),mobileShare:z.number().min(0).max(1).optional(),
  ipMode:z.enum(['auto','probe','ipv6','crowd']).optional(),label:z.string().max(80).optional(),
}).strict();
export const apiBodies:Record<string,z.ZodTypeAny>={
  '/api/tests':createSchema,
  '/api/quick-test':z.object({url,preset:z.literal('eu50').optional()}).strict(),
  '/api/demo':z.object(fields).strict(),
  '/api/domains':z.object({url:url.optional(),hostname:identifier.optional()}).strict(),
  '/api/auth/dev':z.object({email:z.string().trim().email().max(254),name:identifier.optional(),code:text.optional()}).strict(),
  '/api/tokens':z.object({name:identifier.optional(),scope:z.enum(['read','run']).optional()}).strict(),
  '/api/probes/register':z.object({joinToken:text.optional(),name:identifier.optional(),region:region.optional(),
    maxBrowsers:count.min(1).max(500).optional(),ipv4:identifier.optional(),ipv6Prefix:identifier.optional(),
    egressSources:z.array(identifier).max(256).optional(),version:identifier.optional(), attested:z.boolean().optional(),canary:z.boolean().optional()}).strict(),
  '/api/probes/heartbeat':z.object({currentJobId:identifier.nullish(),load:measure.optional(),canary:z.boolean().optional()}).strict()
};
export const progressSchema=z.object({
  t:measure,active:count,rps:measure,p95TtfbMs:measure.nullable(),errorRate:z.number().min(0).max(1),
  sessions:count, requests:count,screenshots:screenshots.optional(),windowTtfb:timing.optional(),
  windowRequests:count.optional(),windowErrors:count.optional()
}).refine(p=>(p.windowErrors??0)<=(p.windowRequests??0));
const key=z.string().max(2048).refine(k=>!['__proto__','constructor','prototype'].includes(k));
const counters=z.record(key,count);
const endpoints=z.record(key,z.object({requests:count,failed:count,statuses:counters}).refine(e=>e.failed<=e.requests));
const errors=z.array(z.object({kind:z.enum(['http','js','network','timeout','console']),status:count.nullish(),
  url:text.optional(),message:text.optional(),atMs:count.optional(),endpoint:text.optional(),active:count.optional()})).max(5000);
const session=z.object({
  id:identifier,visitorIndex:count,sessionIndex:count,device:z.enum(['mobile','desktop']),cohort:z.enum(['cold','warm']),region,
  startedAt:count,startedSecond:measure,durationMs:measure,ok:z.boolean(),status:count.nullable(),attempts:count.optional(),
  metrics:z.record(key,measure),omittedRequests:count.optional(),challengeConfirmed:z.boolean().optional(),
  egressIp:identifier.optional(),egressSource:text.optional(),screenshot:z.boolean().optional(),
  persona:z.object({locale:text,timezoneId:text,platform:text,viewport:text}).optional(),
  lcpElement:z.object({tag:text,text:text.optional(),url:text.optional(),paintedArea:measure.optional(),sizeBytes:measure.optional()}).optional(),
  error:text.optional(), finalUrl:text.optional(),
  mobileControls:z.object({device:z.boolean(),cpu:z.boolean(),network:z.boolean()}).optional(),
  requests:z.object({total:count,failed:count,bytes:count,unknownBytes:count.optional(),byType:z.record(key,z.object({count,bytes:count})),
    endpoints,thirdParties:z.array(z.object({domain:text,count,bytes:count,timeMs:measure})).max(2000),
    slowest:z.array(z.object({url:text,type:text,status:z.number().finite(),ms:measure,bytes:count})).max(500)
  }).refine(r=>r.failed<=r.total),errors,cache:z.object({html:text.nullish(),headers:z.record(key,text).optional()})
});
const resultSchema=z.object({
  schemaVersion:z.literal(2).optional(),jobId:identifier,probeId:identifier,region,startedAt:count,finishedAt:count,aborted:z.boolean(),
  browserVisitorsAssigned:count.optional(),setupStartedAt:count.optional(),synced:z.boolean().optional(),omittedRequests:count.optional(),
  probeName:text.optional(),abortReason:text.optional(),
  ipModeRequested:z.enum(['auto','probe','ipv6','crowd']),ipModeUsed:z.enum(['probe','ipv6','crowd']),visitorsAssigned:count,protocolVisitorsAssigned:count,
  browserSessions:z.array(session).max(10000),screenshots:screenshots.optional(),
  protocol:z.object({iterations:count,requests:count,failed:count,bytes:count,htmlTtfbSamples:timing,requestTtfbSamples:timing,
    statusCounts:counters,errors,endpoints,visitorIds:z.array(count).optional(),completedVisitorIds:z.array(count).optional(),
    omittedRequests:count.optional(),htmlHistogram:z.record(z.string().regex(/^\d{1,7}$/),count).optional()}).nullable(),
  timeSeries:z.array(z.object({t:measure,active:count,browserActive:count.optional(),replayActive:count.optional(),inFlight:count.optional(),requests:count,errors:count,ttfb:timing})).max(4000),
  egress:z.array(z.object({source:text,verified:z.boolean(),region,observedIp:text.optional(),family:z.enum(['v4','v6']),role:z.enum(['probe','ipv6','crowd'])})).max(1000),
  target:z.object({url:text,finalUrl:text.optional(),host:text,addresses:z.array(text),hasIpv6:z.boolean()}),warnings:z.array(text),errors:z.array(text),
});
export function parseResult(raw:RawRunData, job:JobSpec, probeId:string, production:boolean) {
  const valid=resultSchema.safeParse(raw);
  if (!valid.success) {
    console.warn('[contracts] resultSchema failed:', JSON.stringify(valid.error.issues.slice(0, 3)));
    return false;
  }
  if (production && raw.schemaVersion!==2) { console.warn('[contracts] bad schemaVersion'); return false; }
  const r=valid.data;
  if (r.browserVisitorsAssigned!==undefined && r.browserVisitorsAssigned!==job.visitors) { console.warn('[contracts] browserVisitorsAssigned mismatch'); return false; }
  if (r.synced && (!job.startAt || Math.abs(job.startAt-r.startedAt)>250)) { console.warn('[contracts] synced startAt mismatch'); return false; }
  if(production && (r.finishedAt>Date.now()+5000 || r.startedAt<job.deadlineAt-7200000 || r.finishedAt>job.deadlineAt+10000)) { console.warn('[contracts] timestamp bounds failed', { finishedAt: r.finishedAt, now: Date.now(), startedAt: r.startedAt, deadlineAt: job.deadlineAt }); return false; }
  if(r.protocol?.htmlHistogram && (Object.keys(r.protocol.htmlHistogram).length>3000 ||
    Object.values(r.protocol.htmlHistogram).reduce((a,b)=>a+b,0)>r.protocol.requests)) { console.warn('[contracts] histogram failed'); return false; }
  if (r.jobId!==job.jobId || r.region!==job.region || r.probeId!==probeId || r.startedAt>r.finishedAt ||
      r.target.url!==job.targetUrl || r.target.host!==new URL(job.targetUrl).hostname ||
      r.visitorsAssigned!==job.visitors+job.protocolVisitors || r.protocolVisitorsAssigned!==job.protocolVisitors ||
      !!r.protocol && (!job.protocolVisitors || r.protocol.failed>r.protocol.requests) ||
      r.ipModeRequested!==job.ipMode) { console.warn('[contracts] metadata mismatch'); return false; }
  const ids=new Set<string>();
  for (const s of r.browserSessions) {
    if (ids.has(s.id) || s.region!==r.region || s.visitorIndex<job.visitorStart || s.visitorIndex>=job.visitorStart+job.visitors) { console.warn('[contracts] session identity mismatch'); return false; }
    ids.add(s.id);
  }
  // The parsed copy drops all unrecognised worker fields before storage.
  return r;
}
