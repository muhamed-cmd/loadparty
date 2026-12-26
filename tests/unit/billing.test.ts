import {describe,it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {openDb,createUser} from '../../src/server/db.js';
import {loadConfig} from '../../src/server/config.js';
import {claimJob,createRun,registerProbe,abortRun,activeProbes,failJob} from '../../src/server/scheduler.js';
import {checkout,credits,settle,sandboxConfig} from '../../src/server/billing.js';
import {createApp} from '../../src/server/app.js';

const env={LOADPARTY_BILLING:'stripe-test',STRIPE_TEST_KEY:'sk_test_fixture',STRIPE_TEST_WEBHOOK_SECRET:'whsec_fixture',RETEST_CURRENCY:'eur',RETEST_AMOUNT_MINOR:'100'};
const cfg=sandboxConfig(env)!;
async function setup() {
  const db=openDb(':memory:');
  const user=createUser(db,{email:'test@example.test'});
  const config=loadConfig({requireDomainVerification:false,allowPrivateTargets:true,dbPath:':memory:',privateMode:false,isProd:false});
  const ctx={db,config};
  const replay=async()=>checkout(db,cfg,user.id,'test-key','http://localhost',async (url,req)=>{
    expect(String(url)).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(req?.method).toBe('POST');
    return Response.json({id:'cs_test_fixture',livemode:false,url:'https://checkout.stripe.com/c/pay/cs_test_fixture'});
  });
  await replay();
  const order=String(db.prepare('SELECT id FROM checkout_orders').get()?.id);
  function event(type:string,id:string,override:Record<string,unknown>={},badSignature=false,delay=0){
    const stamp=Math.floor(Date.now()/1000);
    const bytes=Buffer.from(JSON.stringify({id,livemode:false,type,data:{object:{
      id:'cs_test_fixture',payment_status:'paid',payment_intent:'pi_test',currency:'eur',amount_total:100,metadata:{order},...override
    }}}));
    const hash=createHmac('sha256',badSignature?'wrong':cfg.webhook).update(stamp+'.').update(bytes).digest('hex');
    return settle(db,cfg,bytes,'t='+stamp+',v1='+hash,Date.now()+delay);
  }
  return {db,ctx,user,event,replay};
}
const paid='checkout.session.completed';
describe('G11 commercial sandbox',()=>{
  it('disabled by default and rejects live keys',async()=>{
    expect(sandboxConfig({})).toBeUndefined();
    expect(()=>sandboxConfig({...env,STRIPE_TEST_KEY:'sk_live_invalid'})).toThrow();
    const {ctx}=await setup();
    const app=createApp({...ctx,rootDir:process.cwd()});
    const res=await app.request('/api/billing/checkout',{method:'POST'});
    expect(res.status).toBe(404);
  });
  it('settles valid payment once, validates signatures, time and amount, handles refund before or after',async()=>{
    const {db,user,event,replay}=await setup();
    await replay();
    expect(db.prepare('SELECT COUNT(*) n FROM checkout_orders').get()?.n).toBe(1);
    expect(()=>event(paid,'x',{},true)).toThrow();
    expect(()=>event(paid,'x',{},false,400000)).toThrow();
    expect(()=>event(paid,'x',{amount_total:0})).toThrow();
    expect(()=>event(paid,'x',{currency:'usd'})).toThrow();
    expect(credits(db,user.id)).toBe(0);
    expect(event(paid,'e1')).toBe('recorded');
    expect(event(paid,'e1')).toBe('duplicate');
    event(paid,'e2');expect(credits(db,user.id)).toBe(1);
    event('charge.refunded','e3',{amount_refunded:100});
    event(paid,'e4');expect(credits(db,user.id)).toBe(0);
    const second=await setup();
    second.event('charge.refunded','e5',{amount_refunded:100});
    second.event(paid,'e6');expect(credits(second.db,second.user.id)).toBe(0);
  });
  it.each(['checkout.session.expired','checkout.session.async_payment_failed'])('does not grant credit on %s',async type=>{
    const {db,event,user}=await setup();
    event(type,'e1'); event(paid,'e2');
    expect(credits(db,user.id)).toBe(0);
  });
  it('reserves one retest only after monthly quota, releases before dispatch and consumes exactly once',async()=>{
    const {ctx,db,user,event}=await setup();
    for(const [k,v] of Object.entries(env)) vi.stubEnv(k,v);
    try {
      event(paid,'e1'); registerProbe(ctx,{name:'test'});
      const probe=activeProbes(ctx)[0];
      for(let i=0;i<3;i++) db.prepare("INSERT INTO usage_ledger VALUES(?,?,?,'consumed')").run('seed'+i,user.id,Date.now());
      const create=(intent:string)=>createRun({ctx,user,input:{url:'http://127.0.0.1/',visitors:5},intent});
      const a=await create('a'); expect(credits(db,user.id)).toBe(0);
      abortRun(ctx,user.id,a.run.id);expect(credits(db,user.id)).toBe(1);
      const b=await create('b'); expect((await create('b')).run.id).toBe(b.run.id);
      const job=claimJob(ctx,probe).job!;
      failJob(ctx,probe,job.jobId,'after dispatch');
      expect(credits(db,user.id)).toBe(0); await expect(create('c')).rejects.toMatchObject({code:'QUOTA'});
      event('charge.refunded','rev',{amount_refunded:100});
      expect(db.prepare('SELECT state,run_id FROM checkout_orders').get()).toMatchObject({state:'refunded',run_id:b.run.id});
    } finally {vi.unstubAllEnvs();}
  });
});
