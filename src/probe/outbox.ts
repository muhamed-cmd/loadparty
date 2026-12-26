import { createCipheriv,createDecipheriv,randomBytes,createHash } from 'node:crypto';
import { mkdirSync,openSync,closeSync,writeFileSync,readFileSync,renameSync,unlinkSync,existsSync,fsyncSync,lstatSync } from 'node:fs';
import { join,isAbsolute } from 'node:path';

type Upload = {url:string;headers:Record<string,string>;payload:unknown;label:string};
type Send = (item:Upload)=>Promise<boolean>;

/** One authenticated encrypted result per isolated single-job worker. The operator
 * owns the persistent directory and supplies a separate 32-byte key. Reconcile
 * before registration so that the original probe's credential is still valid. */
export function createOutbox(dir:string, keyHex:string, origin:string, name:string, send:Send) {
  if(!isAbsolute(dir) || !/^[0-9a-f]{64}$/i.test(keyHex)) throw Error('A private absolute upload directory and a 32-byte key are required.');
  const key=Buffer.from(keyHex,'hex');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const stat=lstatSync(dir);
  if(!stat.isDirectory() || (stat.mode & 0o077)!==0 || (process.getuid && stat.uid!==process.getuid()))
    throw Error('Worker outbox must be private and worker-owned.');
  const scope=Buffer.from(JSON.stringify([origin,name]));
  const file=join(dir,createHash('sha256').update(scope).digest('hex')+'.pending');
  function check(item:Upload) {
    const url=new URL(item.url);
    if(url.origin!==origin || url.username || url.password || url.search || url.hash ||
       !/^\/api\/probes\/jobs\/[a-zA-Z0-9_-]+\/(complete|fail)$/.test(url.pathname)) throw Error('Invalid upload destination');
  }
  async function flush() {
    if(!existsSync(file)) return;
    const packed=readFileSync(file);
    const decipher=createDecipheriv('aes-256-gcm',key,packed.subarray(0,12));
    decipher.setAAD(scope);
    decipher.setAuthTag(packed.subarray(12,28));
    const {item,expires}=JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)),decipher.final()]).toString());
    check(item);
    if(!Number.isSafeInteger(expires)||expires<=Date.now()){
      unlinkSync(file);
      throw Error('Upload expired without acknowledgement. Reconcile the failed worker before restarting.');
    }
    if(!await send(item)) throw Error('Upload not acknowledged. Pending result retained for bounded retry.');
    unlinkSync(file);
  }
  async function submit(item:Upload) {
    check(item);
    if(existsSync(file)) throw Error('Reconcile pending upload first.');
    const body=Buffer.from(JSON.stringify({item,expires:Date.now()+5*60000}));
    if(body.length>8*1024*1024+16384) throw Error('Worker upload exceeds size limit.');
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(scope);
    const data=Buffer.concat([cipher.update(body),cipher.final()]);
    const temp=file+'.writing';
    if(existsSync(temp)) unlinkSync(temp);
    const fd=openSync(temp,'wx',0o600);
    try {writeFileSync(fd,Buffer.concat([iv,cipher.getAuthTag(),data]));fsyncSync(fd);} finally{closeSync(fd);}
    renameSync(temp,file);
    await flush();
    return true;
  }
  return {flush,submit};
}
