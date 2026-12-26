// Evaluate independently obtained, timestamped observations from a receiver owned by the operator.
// Local smoke checks have no authority to certify public sources or hold duration.
import {isIP} from 'node:net';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
export function evaluate({runId,build,observations=[],minimumHeadroomPercent},mode) {
  if(!['exact','sustained','public-ip'].includes(mode)) throw Error('Select one acceptance mode');
  if(!runId || !build || !Array.isArray(observations) || observations.length!==40 ||
     !observations.every(o=>o.runId===runId && o.attempt===1 && o.success===true &&
        Number.isSafeInteger(o.visitor) && o.visitor>=0 && o.visitor<40) ||
     new Set(observations.map(o=>o.visitor)).size!==40) return false;
  if(mode==='sustained') {
    if(!Number.isFinite(minimumHeadroomPercent) || minimumHeadroomPercent<20) return false;
    if(!observations.every(o=>Number.isSafeInteger(o.startMs) && Number.isSafeInteger(o.endMs))) return false;
    return Math.min(...observations.map(o=>o.endMs))-Math.max(...observations.map(o=>o.startMs))>=5000;
  }
  if(mode==='public-ip') {
    const ips=observations.map(o=>o.receiverAddress);
    return new Set(ips).size===40 && observations.every(o=>{
      const ip=o.receiverAddress;
      if(isIP(ip)!==4 || o.publicRouteConfirmed!==true) return false;
      const [a,b]=ip.split('.').map(Number);
      return a>0 && a<224 && ![10,127].includes(a) && !(a===100&&b>=64&&b<=127) &&
        !(a===169&&b===254) && !(a===172&&b>=16&&b<=31) &&
        !(a===192&&[0,88,168].includes(b)) && !(a===198&&[18,19,51].includes(b)) && !(a===203&&b===0);
    });
  }
  return true;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,file]=process.argv.slice(2);
  const accepted=evaluate(JSON.parse(readFileSync(file,'utf8')),mode);
  console.log(JSON.stringify({mode,accepted,scope:'supplied evidence only'}));
  process.exitCode=accepted?0:1;
}
