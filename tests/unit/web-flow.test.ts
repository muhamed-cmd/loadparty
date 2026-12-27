import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { reviewTarget, safeDecode, cleanTarget, safeDestination, nextPoll, checkoutUrl } from '../../web/lib/review';
import { api } from '../../web/lib/api';
import { PLANS } from '../../src/core/profiles';
import { openDb } from '../../src/server/db';
import { demoRunState, resetDemoState, demoState } from '../../src/server/demo';
import type { DomainPublic, MetaResponse } from '../../src/core/types';

const origin = 'https://example.test';
const domain = { origin, verified:true } as DomainPublic;
const settings = (capacity: number) => ({
  defaults: { mobileShare: 0.3 },
  quickTest: { enabled:capacity >= 20, requireDomainVerification:true, visitors:20, holdSeconds:15, rampSeconds:4,
    capacity, region:'eu', presets:[{name:'eu50', region:'eu', ready:true, available:true, visitors:50, holdSeconds:10, rampSeconds:5}] },
}) as unknown as MetaResponse;

describe('reviewing an authorised test', () => {
  it('uses the exact verified origin and actual capacity', () => {
    for (const count of [0,10]) expect(() => reviewTarget(origin, 'quick', settings(count), PLANS[0]!, [domain])).toThrow();
    expect(() => reviewTarget(origin + ':444', 'quick', settings(60), PLANS[0]!, [domain])).toThrow(/Verify/);
    expect(() => reviewTarget(origin, 'quick', settings(60), PLANS[0]!, [])).toThrow(/Verify/);
    expect(reviewTarget(origin, 'quick', settings(60), PLANS[0]!, [domain])).toMatchObject({visitors:20, seconds:19, mobile:30, verified:true, region:'eu'});
    expect(() => reviewTarget(origin, 'eu50', settings(60), PLANS[0]!, [domain])).toThrow();
    expect(reviewTarget(origin, 'eu50', settings(60), PLANS[1]!, [domain])).toMatchObject({visitors:50,seconds:15});
  });
  it('allows query/fragment targets, refuses credentials, and strips unapproved sign-in destinations', () => {
    expect(cleanTarget(origin+'?s=1').href).toBe(origin+'/?s=1');
    expect(cleanTarget(origin+'#section').href).toBe(origin+'/');
    for(const input of ['https://a:b@example.test/', 'ftp://example.test/']) expect(() => cleanTarget(input)).toThrow();
    expect(safeDestination('/app?tab=runs&offset=50')).toBe('/app?tab=runs&offset=50');
    expect(safeDestination('/app?url=private&preset=eu50')).toBe('/app');
    expect(safeDestination('/api/auth/github')).toBe('/app');
    expect(safeDecode('%E0%')).toBe('');
  });
  it('backs off transient errors and stops polling after permanent failures', () => {
    for(const code of [401,403,404,410]) expect(nextPoll(code,1)).toBeNull();
    expect(nextPoll(429,1)).toBe(5000);
    expect(nextPoll(500,2)).toBe(4000);
    expect(nextPoll(500,6)).toBeNull();
  });
  it('submits one explicit intent and reconciles by GET and DELETE only', async () => {
    const key = '92414401-d7aa-4073-8db9-0dee1337c756';
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', async (path:string, init:RequestInit) => {
      calls.push([path, init]);
      if(calls.length === 1) throw new Error('Lost result');
      return Response.json({run:{id:'r'}});
    });
    try {
      await expect(api.quickTest(origin, key)).rejects.toMatchObject({code:'network'});
      await api.intent(key);
      await api.cancelIntent(key);
      expect(calls.map(([path,req])=>[path,req.method || 'GET'])).toEqual([
        ['/api/quick-test','POST'], ['/api/intents/'+key,'GET'], ['/api/intents/'+key,'DELETE'],
      ]);
      expect(new Headers(calls[0]![1].headers).get('idempotency-key')).toBe(key);
    } finally { vi.unstubAllGlobals(); }
  });
  it('only accepts the exact HTTPS checkout service', () => {
    expect(checkoutUrl('https://checkout.stripe.com/test')).toBe('https://checkout.stripe.com/test');
    for (const link of ['http://checkout.stripe.com','https://checkout.stripe.com.example.test','https://a@checkout.stripe.com','/bad'])
      expect(() => checkoutUrl(link)).toThrow();
  });
  it('isolates active demo counters from manual traffic, resets and separate runs', () => {
    const db = openDb(':memory:');
    try {
      for (const id of ['one','two']) db.prepare("INSERT INTO runs(id,slug,url,host,profile,mode,status,is_demo,plan_json,created_at,deadline_at) VALUES(?,?,'http://127.0.0.1/','127.0.0.1','launch','browser','running',1,'{}',1,5)").run(id,id);
      const first=demoRunState(db, 'one');
      first.inFlight=2; first.total=9;
      const second=demoRunState(db, 'two');
      second.inFlight=1;
      demoState().total=100;
      resetDemoState();
      expect(demoRunState(db,'one')).toMatchObject({inFlight:2,total:9});
      expect(demoRunState(db,'two')).toMatchObject({inFlight:1,total:0});
      expect(demoRunState(db,'unknown')).toBe(demoState());
    } finally { db.close(); }
  });
  it('keeps core small text colours above 4.5 on page and card backgrounds', () => {
    const css = readFileSync('web/styles.css','utf8');
    const lum = (hex:string) => hex.match(/../g)!.reduce((sum,c,i) => {
      const t=parseInt(c,16)/255;
      return sum+[0.2126,0.7152,0.0722][i]!*(t<=.04045?t/12.92:((t+.055)/1.055)**2.4);
    },0);
    for (const token of ['faint','brand','green','amber','red','muted','blue']) {
      const hex = css.match(new RegExp('--'+token+': #([A-Fa-f0-9]{6})'))![1]!;
      for (const bg of ['ffffff','f4f5f9']) expect((lum(bg)+.05)/(lum(hex)+.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
