/** Test-mode, one-off retest credits. Never accepts live credentials or events. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import { sha256Hex } from '../core/format.js';
import { z } from 'zod';

export function setupBilling(db:Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS checkout_orders(
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
      currency TEXT NOT NULL, session_id TEXT UNIQUE, payment_id TEXT UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('pending','failed','paid','refunded','cancelled')),
      run_id TEXT UNIQUE, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS order_account ON checkout_orders(user_id,state);
    CREATE TABLE IF NOT EXISTS billing_events(event_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL, received_at INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS release_unused_pack AFTER UPDATE OF state ON usage_ledger
      WHEN NEW.state='refunded' BEGIN UPDATE checkout_orders SET run_id=NULL WHERE run_id=NEW.run_id; END;
  `);
}
export interface BillingTestConfig { key:string; webhook:string; currency:string; amount:number }
export function sandboxConfig(env=process.env):BillingTestConfig|undefined {
  if(env.LOADPARTY_BILLING!=='stripe-test') return;
  const { STRIPE_TEST_KEY:key, STRIPE_TEST_WEBHOOK_SECRET:webhook, RETEST_CURRENCY:currency }=env;
  const amount=Number(env.RETEST_AMOUNT_MINOR);
  if(!key?.startsWith('sk_test_') || !webhook?.startsWith('whsec_') || !currency || !['eur','usd','gbp'].includes(currency) ||
     !Number.isSafeInteger(amount) || amount<=0 || amount>99999999) throw new Error('Invalid sandbox checkout configuration');
  return {key,webhook,currency,amount};
}
export function credits(db:Db,userId:string) {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM checkout_orders WHERE user_id=? AND state='paid' AND run_id IS NULL").get(userId)?.n);
}
export function reserveCredit(db:Db,uid:string,run:string) {
  const change=db.prepare(`UPDATE checkout_orders SET run_id=? WHERE id=(SELECT id FROM checkout_orders WHERE user_id=?
    AND state='paid' AND run_id IS NULL ORDER BY created_at,id LIMIT 1) AND run_id IS NULL`).run(run,uid);
  if(!change.changes) throw new Error('No unused retest credits');
}

export async function checkout(db:Db,cfg:BillingTestConfig,uid:string,intent:string,origin:string,send=fetch) {
  if(!cfg.key.startsWith('sk_test_')) throw new Error('Test mode only');
  const id='order_'+sha256Hex(uid+'/'+intent);
  db.prepare("INSERT OR IGNORE INTO checkout_orders(id,user_id,amount,currency,state,created_at) VALUES(?,?,?,?,'pending',?)")
    .run(id,uid,cfg.amount,cfg.currency,Date.now());
  const order=db.prepare('SELECT * FROM checkout_orders WHERE id=?').get(id)!;
  if(order.state!=='pending'||Date.now()-Number(order.created_at)>3600000 || order.amount!==cfg.amount || order.currency!==cfg.currency)
    throw new Error('Start a new checkout');
  const params=new URLSearchParams({
    mode:'payment', client_reference_id:id, 'metadata[order]':id,'payment_intent_data[metadata][order]':id,
    'line_items[0][price_data][product_data][name]':'LoadParty sandbox · one retest',
    'line_items[0][price_data][currency]':cfg.currency,'line_items[0][price_data][unit_amount]':String(cfg.amount),
    'line_items[0][quantity]':'1',success_url:origin+'/pricing?checkout=return',cancel_url:origin+'/pricing?checkout=cancel',
  });
  const reply=await send('https://api.stripe.com/v1/checkout/sessions',{method:'POST',redirect:'error',
    headers:{authorization:'Bearer '+cfg.key,'idempotency-key':id,'content-type':'application/x-www-form-urlencoded'},body:params,signal:AbortSignal.timeout(10000)});
  if(!reply.ok) throw new Error('Checkout unavailable');
  const session=z.object({id:z.string().startsWith('cs_test_'),url:z.string().url(),livemode:z.literal(false)}).parse(await reply.json());
  if(new URL(session.url).origin!=='https://checkout.stripe.com') throw new Error('Unexpected checkout host');
  const update=db.prepare("UPDATE checkout_orders SET session_id=? WHERE id=? AND state='pending' AND (session_id IS NULL OR session_id=?)")
    .run(session.id,id,session.id);
  if (!update.changes) throw new Error('Session conflict');
  return {url:session.url};
}

const eventSchema=z.object({id:z.string().min(1),livemode:z.literal(false),type:z.string(),data:z.object({object:z.object({
  id:z.string(),metadata:z.record(z.string()).nullish(),payment_intent:z.string().nullish(),payment_status:z.string().optional(),
  amount_total:z.number().int().nullish(),amount_refunded:z.number().int().optional(),currency:z.string().nullish()
})})});
export function settle(db:Db,cfg:BillingTestConfig,bytes:Buffer,signature:string,now=Date.now()) {
  const fields=signature.split(',').map(p=>p.trim().split('='));
  const stamp=fields.find(([k])=>k==='t')?.[1]??'';
  if(!/^\d+$/.test(stamp) || Math.abs(now-Number(stamp)*1000)>300000) throw new Error('Event expiry');
  const expected=createHmac('sha256',cfg.webhook).update(stamp+'.').update(bytes).digest();
  if(!fields.some(([k,v])=>k==='v1' && /^[a-f0-9]{64}$/.test(v) && timingSafeEqual(expected,Buffer.from(v,'hex'))))
    throw new Error('Event signature');
  const event=eventSchema.parse(JSON.parse(bytes.toString('utf8')));
  const o=event.data.object, orderId=o.metadata?.order;
  if(!orderId || !orderId.startsWith('order_')) return 'ignored';
  const refund=event.type==='charge.refunded';
  const failure=event.type==='checkout.session.async_payment_failed';
  const cancelled=event.type==='checkout.session.expired';
  const paid=['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type) && o.payment_status==='paid';
  if(!refund && !paid && !failure && !cancelled) return 'ignored';
  db.exec('BEGIN IMMEDIATE');
  try {
    const order=db.prepare('SELECT * FROM checkout_orders WHERE id=?').get(orderId);
    if(!order || (!refund && o.id!==order.session_id)) throw new Error('Order binding');
    if((paid||refund) && (!o.payment_intent || (order.payment_id && order.payment_id!==o.payment_intent) ||
      o.currency!==order.currency || (paid && o.amount_total!==order.amount) || (refund && !(Number(o.amount_refunded)>0)))) throw new Error('Settlement mismatch');
    const eventRow=db.prepare('INSERT OR IGNORE INTO billing_events VALUES(?,?,?,?)').run(event.id,orderId,event.type,now);
    if(eventRow.changes) {
      // A reversal wins even when delivered before the success notification.
      if(refund) db.prepare("UPDATE checkout_orders SET state='refunded',payment_id=? WHERE id=?").run(o.payment_intent!,orderId);
      else if(paid) db.prepare("UPDATE checkout_orders SET state='paid',payment_id=? WHERE id=? AND state='pending'").run(o.payment_intent!,orderId);
      else db.prepare("UPDATE checkout_orders SET state=? WHERE id=? AND state='pending'").run(failure?'failed':'cancelled',orderId);
    }
    db.exec('COMMIT');return eventRow.changes?'recorded':'duplicate';
  }catch(e){db.exec('ROLLBACK');throw e;}
}
