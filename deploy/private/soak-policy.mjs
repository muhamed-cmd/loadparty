export const minimumSessions=(visitors,ratio)=>Math.max(1,Math.ceil(visitors*ratio));
export function accept(s, now=Date.now()) {
  const failures=[];
  if(s.status!=='complete'|| !s.expectedEndAt || Date.parse(s.expectedEndAt)>now || !Number.isFinite(Date.parse(s.expectedEndAt))) failures.push('incomplete window');
  if(!s.totals?.runs || s.totals.failed!==0 || s.totals.ok!==s.totals.runs) failures.push('pipeline errors');
  if(!s.health?.checks || s.health.failures!==0 || !(s.health.checks>=s.expected?.health)) failures.push('missing health checks');
  for(const name of ['small','medium','heavy']) {
    const expected=s.expected?.[name];
    if(!Number.isInteger(expected)||expected<0 || (s.byKind?.[name]?.ok ?? 0)<expected) failures.push('missing '+name+' checks');
  }
  if(s.restarts!==0 || s.deliveryErrors!==0) failures.push('restart or delivery failure');
  return {accepted:!failures.length,failures};
}

export async function checkController(origin,admission=false,send=fetch) {
  const path=admission?'/readyz':'/api/health';
  const response=await send(origin+path,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok || (await response.json()).ok!==true)
    throw Error(admission?'No idle execution capacity':'Controller liveness failed');
}
