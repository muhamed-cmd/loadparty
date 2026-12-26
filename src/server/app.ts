import { checkout, credits, sandboxConfig, settle } from './billing.js';
import { statfsSync } from 'node:fs';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { apiBodies } from './contracts.js';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { BRAND } from '../core/brand.js';
import { escapeHtml, formatPercent } from '../core/format.js';
import { PLANS } from '../core/profiles.js';
import type {
  ClaimJobResponse,
  CreateDomainInput,
  CreateTestInput,
  JobProgressPayload,
  MeResponse,
  QuickTestWarmingResponse,
  RawRunData,
  RunDetailResponse,
  Visibility,
} from '../core/types.js';
import { renderReportHTML } from '../report/index.js';
import {
  authenticateProbe,
  clearOauthStateCookie,
  clearSessionCookie,
  createApiToken,
  devLogin,
  githubAuthorizeUrl,
  githubExchange,
  githubUser,
  isOwnerUser,
  listApiTokens,
  oauthStateCookie,
  parseCookies,
  randomState,
  resolveAuth,
  revokeApiToken,
  safeEqual,
  setSessionCookie,
  toUserPublic,
} from './auth.js';
import type { Config } from './config.js';
import { createUser, type UserRow } from './db.js';
import { DEMO_LIMITS, findDomainByHostname, handleDemoAvailability, serveDemoHtml } from './demo.js';
import { rateLimit, SafetyError, validateTarget, verifyDomain } from './safety.js';
import {
  abortCheck,
  abortRun,
  addDomain,
  buildRunDetail,
  claimJob,
  completeJob,
  createRun,
  deleteDomain,
  deleteRun,
  demoRateCheck,
  failJob,
  finalizeRun,
  getMeta,
  getRunById,
  getRunBySlug,
  heartbeatProbe,
  listDomains,
  listRuns,
  presetStatus,
  quickTestRateCheck,
  recordProgress,
  quota, activeProbes, toRunPublic,decodeCursor,encodeCursor,
  registerProbe,
  SchedulerError,
  toDomainPublic,
  updateRunVisibility,
  verifyDomainById,
  watchdog,
  type SchedulerContext,
} from './scheduler.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function normalizeIp(raw: string | undefined | null): string {
  let ip = (raw ?? '').trim();
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4;
  }
  if (ip === '::1') return '::1';
  return ip;
}

export interface AppContext extends SchedulerContext {
  rootDir: string;
}

export function clientIp(c: Context, config: Config): string {
  let peer='';
  try { peer=normalizeIp(getConnInfo(c)?.remote?.address); } catch { /* in-process request */ }
  peer ||= normalizeIp((c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress);
  if(config.trustProxy && config.trustedProxyIps?.includes(peer)){
    const parts=(c.req.header('x-forwarded-for')??'').split(',').map(p=>normalizeIp(p));
    const mode=config.trustProxyMode;
    const ip=mode==='cloudflare'?normalizeIp(c.req.header('cf-connecting-ip')):
      mode==='gcp-lb'?parts.at(-2):mode==='xff-rightmost'?parts.at(-1):undefined;
    if(ip && isIP(ip)) return ip;
    throw new SchedulerError('INVALID_PROXY','Missing or invalid trusted client address.',400);
  }
  return isIP(peer)?peer:'127.0.0.1';
}

function ipFamily(ip: string): 'v4' | 'v6' {
  return ip.includes(':') ? 'v6' : 'v4';
}

function errorJson(c: Context, status: number, code: string, message: string, details?: unknown) {
  return c.json({ requestId:c.res.headers.get('X-Request-ID'), error: code, message, ...(details !== undefined ? { details } : {}) }, status as 400);
}

/**
 * Block cross-site browser requests against cookie-authenticated state-changing endpoints.
 * Non-browser CLI/Action requests (using Bearer tokens or omitting Origin/Sec-Fetch-Site)
 * remain unaffected.
 */
function checkSameOriginCsrf(c: Context, config: Config): Response | null {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (c.req.path.startsWith('/api/probes/')) return null;
  const authHeader = c.req.header('authorization') ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) return null;

  const secFetchSite = (c.req.header('sec-fetch-site') ?? '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return errorJson(c, 403, 'CSRF_BLOCKED', 'Cross-site state-changing requests are not allowed.');
  }

  const originHeader = c.req.header('origin');
  if(config.isProd && c.req.header('cookie') && !originHeader && secFetchSite!=='same-origin')
    return errorJson(c,403,'CSRF_BLOCKED','Missing same-origin evidence.');
  if (originHeader !== undefined) {
    const trimmed = originHeader.trim().toLowerCase();
    if (!trimmed || trimmed === 'null') {
      return errorJson(c, 403, 'CSRF_BLOCKED', 'Missing or opaque request Origin.');
    }
    const allowed = new Set<string>();
    try {
      allowed.add(new URL(config.publicUrl).origin.toLowerCase());
    } catch {
      /* ignore */
    }
    const hostHeader = (c.req.header('host') ?? '').trim().toLowerCase();
    if (hostHeader && !config.isProd) {
      allowed.add(`http://${hostHeader}`);
      allowed.add(`https://${hostHeader}`);
    }
    if (!allowed.has(trimmed)) {
      return errorJson(c, 403, 'CSRF_BLOCKED', 'Request Origin does not match this LoadParty instance.');
    }
  }
  return null;
}

async function readJson<T = Record<string, unknown>>(c: Context, _config: Config): Promise<T> {
  const path=c.req.path;
  const max=path.endsWith('/complete') ? 8*1024*1024 : path.endsWith('/progress') ? 3200000 : 32768;
  const tooLarge=()=>new SchedulerError('TOO_LARGE','Request exceeds the endpoint limit.',413);
  if(Number(c.req.header('content-length')||0)>max) throw tooLarge();
  const stream=c.req.raw.body?.getReader();
  const chunks:Buffer[]=[];
  let size=0;
  if(stream) {
    try {
      for (;;) {
        const part=await stream.read();
        if(part.done) break;
        size+=part.value.byteLength;
        if(size>max) { await stream.cancel().catch(()=>{});throw tooLarge(); }
        chunks.push(Buffer.from(part.value));
      }
    } finally {stream.releaseLock();}
  }
  if(size && c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json')
    throw new SchedulerError('UNSUPPORTED_MEDIA_TYPE','Use application/json.',415);
  let body:unknown;
  try {body=size?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))):{};}
  catch {throw new SchedulerError('INVALID_JSON','Malformed JSON.',400);}
  if(!body || typeof body!=='object' || Array.isArray(body)) throw new SchedulerError('INVALID_INPUT','Expected an object.',400);
  const schema=apiBodies[path];
  if(schema){
    const checked=schema.safeParse(body);
    if(!checked.success) throw new SchedulerError('INVALID_INPUT','Fields do not match this request.',400);
    return checked.data as T;
  }
  return body as T;
}

function intentKey(c:Context,ctx:AppContext) {
  const key=c.req.header('Idempotency-Key');
  if(!key && !ctx.config.isProd) return undefined;
  if(!key || !/^[a-zA-Z0-9_-]{16,96}$/.test(key)) throw new SchedulerError('INVALID_INTENT','Provide a unique Idempotency-Key.',400);
  return key;
}

function readiness(ctx:AppContext) {
  const {db,config}=ctx;
  let storage=false, database=false;
  try {
    const disk=statfsSync(config.dbPath===':memory:' ? '.' : config.dataDir);
    storage=disk.bavail*disk.bsize>=256*1024*1024;
    database=db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type=? AND name IN (?,?,?,?,?)')
      .get('table','users','runs','probes','jobs','usage_ledger')?.n===5;
    const capacity=activeProbes(ctx).length;
    const count=db.prepare("SELECT count(*) AS n,min(CASE WHEN status='queued' THEN created_at END) AS oldest FROM runs WHERE status IN ('queued','running','aggregating')").get()!;
    const queueAge=count.oldest?Date.now()-Number(count.oldest):0;
    const lastSuccess=db.prepare("SELECT MAX(finished_at) AS t FROM runs WHERE status='completed' AND verdict='pass'").get()?.t;
    const ok=storage && database && capacity>0 && queueAge<=30000 && Number(count.n)<config.maxActiveTests;
    return {ok,storage,database,capacity,queueAge,lastSuccess:lastSuccess??null};
  } catch { return {ok:false,storage,database:false,capacity:0}; }
}

function buildMe(ctx: SchedulerContext, user: UserRow | null): MeResponse {
  let usage: MeResponse['usage'];
  if (user) {
    const d = new Date();
    const monthStart = Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);
    const used = ctx.db
      .prepare('SELECT COUNT(*) AS c FROM usage_ledger WHERE user_id = ? AND state != \'refunded\' AND created_at >= ?')
      .get(user.id, monthStart) as { c: number };
    const active = ctx.db
      .prepare("SELECT COUNT(*) AS c FROM runs WHERE user_id = ? AND status IN ('queued','running','aggregating')")
      .get(user.id) as { c: number };
    const plan = PLANS.find((p) => p.name === user.plan) ?? PLANS[0]!;
    const limit = ctx.config.privateMode && isOwnerUser(ctx.config, user) ? Math.max(plan.maxTestsPerMonth, 10_000) : plan.maxTestsPerMonth;
    usage = { testsThisMonth: used.c, testsLimit: limit, activeRuns: active.c };
  }
  return {
    user: user ? toUserPublic(user) : null,
    usage,
    auth: {
      devAuth: ctx.config.devAuth,
      github: ctx.config.github.enabled,
      privateMode: ctx.config.privateMode,
      devAuthCodeRequired: !!ctx.config.devAuthCode,
    },
    brand: { name: BRAND.name, tagline: BRAND.tagline, version: BRAND.version, repo: BRAND.repo },
  };
}

/** On a private instance the owner always gets OWNER_PLAN (default agency) so a week-long soak is never quota-blocked. */
function applyOwnerPlan(ctx: SchedulerContext, user: UserRow): UserRow {
  const { ownerEmail, ownerPlan } = ctx.config;
  if (ownerEmail && ownerPlan && user.email.toLowerCase() === ownerEmail && user.plan !== ownerPlan) {
    ctx.db.prepare('UPDATE users SET plan = ? WHERE id = ?').run(ownerPlan, user.id);
    return { ...user, plan: ownerPlan };
  }
  return user;
}

async function serveFile(
  c: Context,
  root: string,
  relPath: string,
  opts: { cache?: string; download?: boolean } = {},
): Promise<Response | null> {
  const safeRel = normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const abs = resolve(root, safeRel);
  if (!abs.startsWith(resolve(root) + sep) && abs !== resolve(root)) return null;
  try {
    const s = await stat(abs);
    if (!s.isFile()) return null;
    const data = await readFile(abs);
    const type = MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream';
    c.header('Content-Type', type);
    c.header('Content-Length', String(data.byteLength));
    if (opts.cache) c.header('Cache-Control', opts.cache);
    if (opts.download) c.header('Content-Disposition', `attachment; filename="${abs.split('/').pop()}"`);
    return c.body(data);
  } catch {
    return null;
  }
}

function pendingReportPage(host: string): string {
  const safeHost = escapeHtml(host);
  const safeBrand = escapeHtml(BRAND.name);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test in progress · ${safeBrand}</title><meta http-equiv="refresh" content="3"><style>body{margin:0;background:#f4f5f9;color:#0d1526;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;display:grid;place-items:center;min-height:100vh}.box{background:#fff;border:1px solid #e5e8ef;border-radius:18px;padding:32px 34px;max-width:480px;text-align:center;box-shadow:0 10px 30px rgba(13,21,38,.06)}.dot{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#6254f5,#9b90ff);margin:0 auto 14px;display:grid;place-items:center;color:#fff;font-weight:800}h1{font-size:22px;letter-spacing:-.02em;margin:0 0 8px}p{color:#5d6879;margin:0 0 12px}a{color:#6254f5;font-weight:650;text-decoration:none}</style></head><body><div class="box"><div class="dot">LP</div><h1>Your crowd is on its way</h1><p>The test for <b>${safeHost}</b> is still running. This page refreshes automatically when the report is ready.</p><p><a href="/">Back to ${safeBrand}</a></p></div></body></html>`;
}

function errorPage(title: string, message: string, _status = 404): string {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeBrand = escapeHtml(BRAND.name);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle} · ${safeBrand}</title><style>body{margin:0;background:#f4f5f9;color:#0d1526;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;display:grid;place-items:center;min-height:100vh}.box{background:#fff;border:1px solid #e5e8ef;border-radius:18px;padding:32px 34px;max-width:480px;text-align:center;box-shadow:0 10px 30px rgba(13,21,38,.06)}.dot{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#6254f5,#9b90ff);margin:0 auto 14px;display:grid;place-items:center;color:#fff;font-weight:800}h1{font-size:22px;letter-spacing:-.02em;margin:0 0 8px}p{color:#5d6879;margin:0 0 12px}a{color:#6254f5;font-weight:650;text-decoration:none}</style></head><body><div class="box"><div class="dot">LP</div><h1>${safeTitle}</h1><p>${safeMessage}</p><p><a href="/">Back to ${safeBrand}</a></p></div></body></html>`;
}

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();
  const { config, db } = ctx;

  app.onError((err, c) => {
    if (err instanceof SchedulerError) {
      return errorJson(c, err.status, err.code, err.message, err.details);
    }
    if (err instanceof SafetyError) {
      return errorJson(c, err.status, err.code, err.message);
    }
    const message = 'Unexpected error';
    console.error('[loadparty] request failed',c.res.headers.get('X-Request-ID'));
    if (c.req.path.startsWith('/api/')) return errorJson(c, 500, 'INTERNAL', message);
    return c.text(`Internal error: ${message}`, 500);
  });

  app.use('*', async (c, next) => {
    c.header('X-Request-ID',randomUUID());
    if(c.req.path.startsWith('/api/') || c.req.path.startsWith('/r/')) c.header('Cache-Control','private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "frame-ancestors 'none'");
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.publicUrl.startsWith('https://')) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (c.req.path.startsWith('/api/')) {
      const csrfErr = checkSameOriginCsrf(c, config);
      if (csrfErr) return csrfErr;
      if (!['GET','HEAD'].includes(c.req.method) && !c.req.path.startsWith('/api/probes/')) {
        const ip=clientIp(c,config);
        if (!quota(ctx,'mutation:'+ip,120,60000).allowed) return errorJson(c,429,'RATE_LIMITED','Try again later.');
      }
    }
    await next();
  });

  const billing=sandboxConfig();
  app.get('/api/billing/config', c=>{
    const auth=resolveAuth(c,db,config);
    if (!billing || config.privateMode || auth.via!=='cookie' || auth.user?.plan!=='free') return c.json({sandbox:false,credits:0});
    return c.json({sandbox:true,credits:credits(db,auth.user.id)});
  });
  app.post('/api/billing/checkout', async c=>{
    if(!billing || config.privateMode) return errorJson(c,404,'DISABLED','Payments are disabled.');
    const auth=resolveAuth(c,db,config);
    if(auth.via!=='cookie'||auth.user?.plan!=='free') return errorJson(c,403,'FORBIDDEN','Free account sign-in required.');
    const key=intentKey(c,ctx);
    if(!key) return errorJson(c,400,'INVALID_INTENT','Checkout requires an idempotency key.');
    if(!quota(ctx,'checkout:'+auth.user.id,5,60000).allowed) return errorJson(c,429,'RATE_LIMITED','Wait before retrying.');
    try {return c.json(await checkout(db,billing,auth.user.id,key,config.publicUrl));}
    catch {return errorJson(c,502,'CHECKOUT_FAILED','Sandbox checkout unavailable.');}
  });
  app.post('/api/billing/webhook',async c=>{
    if(!billing || config.privateMode) return errorJson(c,404,'DISABLED','Payments are disabled.');
    const reader=c.req.raw.body?.getReader();
    if(!reader) return errorJson(c,400,'INVALID_EVENT','Missing payload.');
    const chunks:Buffer[]=[];let n=0;
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      n+=value.length;
      if(n>256000){await reader.cancel();return errorJson(c,413,'TOO_LARGE','Event too large.');}
      chunks.push(Buffer.from(value));
    }
    try{return c.json({result:settle(db,billing,Buffer.concat(chunks),c.req.header('stripe-signature')||'')});}
    catch {return errorJson(c,400,'INVALID_EVENT','Event could not be verified or matched.');}
  });

  app.get('/readyz',c=>{
    const report=readiness(ctx);
    return c.json(report,report.ok?200:503,{'Cache-Control':'no-store'});
  });

  app.get('/api/health', (c) => c.json({ ok: true, version: BRAND.version, time: new Date().toISOString() }));

  app.get('/api/ip', (c) => {
    const ip = clientIp(c, config);
    return c.json({ ip, family: ipFamily(ip) }, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/meta', (c) => c.json(getMeta(ctx), 200, { 'Cache-Control': 'no-store' }));

  app.get('/api/auth/me', (c) => {
    const auth = resolveAuth(c, db, config);
    return c.json(buildMe(ctx, auth.user), 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/auth/dev', async (c) => {
    if (!config.devAuth) return errorJson(c, 404, 'DEV_AUTH_DISABLED', 'Email sign-in is disabled on this instance.');
    const ip = clientIp(c, config);
    const rl = quota(ctx,`auth-dev:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))));
      return errorJson(c, 429, 'RATE_LIMITED', 'Too many sign-in attempts. Please wait a minute and try again.');
    }
    const body = await readJson<{ email?: string; name?: string; code?: string }>(c, config);
    if (!body.email) return errorJson(c, 400, 'INVALID_INPUT', 'Email is required.');
    if (config.devAuthCode) {
      if (!body.code || !safeEqual(String(body.code), config.devAuthCode)) {
        return errorJson(c, 401, 'INVALID_CODE', 'Enter the access code for this private instance.');
      }
    }
    if (config.ownerEmail && body.email.trim().toLowerCase() !== config.ownerEmail) {
      return errorJson(c, 403, 'NOT_ALLOWED', 'This is a private instance. Sign in with the owner email.');
    }
    try {
      const user = applyOwnerPlan(ctx, devLogin(db, { email: body.email, name: body.name }));
      setSessionCookie(c, user.id, config, db);
      return c.json(buildMe(ctx, user));
    } catch (err) {
      return errorJson(c, 400, 'INVALID_INPUT', err instanceof Error ? err.message : 'Could not sign in.');
    }
  });

  app.get('/api/auth/github', (c) => {
    if (!config.github.enabled) {
      return errorJson(c, 404, 'GITHUB_DISABLED', 'GitHub sign-in is not configured on this instance.');
    }
    const state = randomState();
    oauthStateCookie(c, state, config);
    return c.redirect(githubAuthorizeUrl(config, state));
  });

  app.get('/api/auth/github/callback', async (c) => {
    if (!config.github.enabled) return errorJson(c, 404, 'GITHUB_DISABLED', 'GitHub sign-in is not configured.');
    const cookies = parseCookies(c.req.header('cookie'));
    const state = c.req.query('state');
    const code = c.req.query('code');
    if (!state || !code || !cookies.lp_oauth_state || !safeEqual(state, cookies.lp_oauth_state)) {
      return c.redirect('/login?error=state');
    }
    try {
      const { accessToken } = await githubExchange(config, code);
      const gh = await githubUser(accessToken, { requireVerifiedEmail: true });
      if (config.ownerEmail && (gh.email ?? '').trim().toLowerCase() !== config.ownerEmail) {
        clearOauthStateCookie(c, config);
        return c.redirect('/login?error=not_allowed');
      }
      const user = applyOwnerPlan(
        ctx,
        createUser(db, {
          email: gh.email!,
          name: gh.name || gh.login,
          avatarUrl: gh.avatar_url,
          githubId: gh.id,
        }),
      );
      clearOauthStateCookie(c, config);
      setSessionCookie(c, user.id, config, db);
      return c.redirect('/app');
    } catch (err) {
      console.error('[loadparty] GitHub OAuth failed');
      clearOauthStateCookie(c, config);
      return c.redirect('/login?error=github');
    }
  });

  app.post('/api/auth/logout', (c) => {
    clearSessionCookie(c, config, db);
    return c.json({ ok: true });
  });

  app.patch('/api/me/plan', async (c) => {
    if (!config.devAuth || config.privateMode || config.isProd) {
      return errorJson(c, 404, 'NOT_AVAILABLE', 'Plan switching is only available in local dev mode.');
    }
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const body = await readJson<{ plan?: string }>(c, config);
    if (!body.plan || !['free', 'pro', 'agency'].includes(body.plan)) {
      return errorJson(c, 400, 'INVALID_INPUT', 'Plan must be free, pro or agency.');
    }
    db.prepare('UPDATE users SET plan = ? WHERE id = ?').run(body.plan, auth.user.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id) as unknown as UserRow;
    return c.json(buildMe(ctx, user));
  });

  app.get('/api/domains', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    if (auth.via==='token') return errorJson(c,403,'FORBIDDEN','Use a browser session to manage verification.');
    return c.json({ domains: listDomains(ctx, auth.user.id).map(toDomainPublic) });
  });

  app.post('/api/domains', async (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const body = await readJson<CreateDomainInput>(c, config);
    try {
      const row = addDomain(ctx, auth.user.id, body);
      return c.json({ domain: toDomainPublic(row) }, 201);
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message, err.details);
      throw err;
    }
  });

  app.post('/api/domains/:id/verify', async (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    try {
      const row = await verifyDomainById(ctx, auth.user.id, c.req.param('id'));
      return c.json({ domain: toDomainPublic(row) });
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message, err.details);
      if (err instanceof SafetyError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.delete('/api/domains/:id', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    deleteDomain(ctx, auth.user.id, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/tokens', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    return c.json({ tokens: listApiTokens(db, auth.user.id) });
  });

  app.post('/api/tokens', async (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const body = await readJson<{ name?: string; scope?: 'read'|'run' }>(c, config);
    const result = createApiToken(db, auth.user.id, body.name || 'CLI token',body.scope);
    return c.json(result, 201);
  });

  app.delete('/api/tokens/:id', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const ok = revokeApiToken(db, auth.user.id, c.req.param('id'));
    if (!ok) return errorJson(c, 404, 'NOT_FOUND', 'Token not found.');
    return c.json({ ok: true });
  });

  // ---- Probes ----
  app.post('/api/probes/register', async (c) => {
    const ip = clientIp(c, config);
    const body = await readJson<{
      joinToken?: string;
      name?: string;
      region?: string;
      ipv4?: string;
      ipv6Prefix?: string;
      egressSources?: string[];
      maxBrowsers?: number;
      version?: string; attested?:boolean; canary?:boolean;
    }>(c, config);
    const token = c.req.header('x-probe-join-token') || body.joinToken || '';
    if (!token || !safeEqual(token, config.probeJoinToken)) {
      const rl = quota(ctx,`probe-reg-fail:${ip}`, 15, 60_000);
      if (!rl.allowed) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))));
        return errorJson(c, 429, 'RATE_LIMITED', 'Too many failed probe registration attempts.');
      }
      return errorJson(c, 401, 'BAD_JOIN_TOKEN', 'Invalid probe join token.');
    }
    const reg = registerProbe(ctx, {
      name: body.name,
      region: body.region,
      ipv4: body.ipv4,
      ipv6Prefix: body.ipv6Prefix,
      egressSources: body.egressSources,
      maxBrowsers: body.maxBrowsers,
      version: body.version, attested:body.attested,canary:body.canary,
    });
    return c.json(reg, 201);
  });

  app.post('/api/probes/heartbeat', async (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    const body = await readJson<{ load?: number; currentJobId?: string | null }>(c, config);
    return c.json(heartbeatProbe(ctx, probe.id, body));
  });

  app.post('/api/probes/claim', (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    const res = claimJob(ctx, probe);
    return c.json(res as ClaimJobResponse);
  });

  app.post('/api/probes/jobs/:jobId/progress', async (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    const body = await readJson<JobProgressPayload>(c, config);
    try {
      return c.json(recordProgress(ctx, probe, c.req.param('jobId'), body));
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.post('/api/probes/jobs/:jobId/abort-check', (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    return c.json(abortCheck(ctx, probe, c.req.param('jobId')));
  });

  app.post('/api/probes/jobs/:jobId/complete', async (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    const body = await readJson<{ result: RawRunData; status?: 'completed' | 'aborted' }>(c, config);
    if ((body.status!==undefined && !['completed','aborted'].includes(body.status)) || !body.result || !Array.isArray(body.result.browserSessions)) {
      return errorJson(c, 400, 'INVALID_RESULT', 'A result with browserSessions is required.');
    }
    try {
      const res = completeJob(ctx, probe, c.req.param('jobId'), body);
      return c.json(res);
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.post('/api/probes/jobs/:jobId/fail', async (c) => {
    const probe = authenticateProbe(c, db);
    if (!probe) return errorJson(c, 401, 'UNAUTHORIZED', 'Invalid probe credentials.');
    const body = await readJson<{ error?: string }>(c, config);
    try {
      const res = failJob(ctx, probe, c.req.param('jobId'), body.error || 'Probe job failed');
      return c.json(res);
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  // ---- Demo ----
  app.post('/api/demo', async (c) => {
    if(config.isProd && !readiness(ctx).ok) return errorJson(c,503,'NOT_READY','Execution is unavailable.');
    if (!config.demoEnabled) return errorJson(c, 404, 'DEMO_DISABLED', 'Demo runs are disabled on this instance.');
    if (config.privateMode) {
      // On a private instance even the demo requires the owner; nothing is anonymous app-side.
      const auth = resolveAuth(c, db, config);
      if (!auth.user) {
        return errorJson(c, 401, 'PRIVATE_INSTANCE', 'This is a private LoadParty instance. Sign in to run the demo.');
      }
    }
    const ip = clientIp(c, config);
    const rl = demoRateCheck(ctx, ip);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSeconds));
      return errorJson(
        c,
        429,
        'DEMO_RATE_LIMITED',
        `The demo can run once every ${config.demoRateLimitSeconds}s. Try again in ${rl.retryAfterSeconds}s, or sign in to run your own site.`,
        { retryAfterSeconds: rl.retryAfterSeconds },
      );
    }
    const body = await readJson<{ visitors?: number; holdSeconds?: number; rampSeconds?: number }>(c, config);
    try {
      const result = await createRun({
        ctx,
        user: null,
        input: {
          url: `${config.publicUrl}/demo-site/`,
          profile: 'launch',
          visitors: body.visitors,
          holdSeconds: body.holdSeconds,
          rampSeconds: body.rampSeconds,
        },
        demo: true,
        clientIp: ip,
      });
      return c.json({ run: result.run }, 201);
    } catch (err) {
      if (err instanceof SchedulerError) {
        if (err.status === 429) c.header('Retry-After', '5');
        return errorJson(c, err.status, err.code, err.message, err.details);
      }
      throw err;
    }
  });

  // ---- Runs ----
  app.post('/api/quick-test', async (c) => {
    const auth = resolveAuth(c, db, config);
    const ip = clientIp(c, config);
    if (config.privateMode && !auth.user) {
      return errorJson(c, 401, 'PRIVATE_INSTANCE', 'Sign in with the owner account to run a test.');
    }
    if(!auth.user) return errorJson(c,401,'UNAUTHORIZED','Sign in to run a test.');
    const intent=intentKey(c,ctx);
    const body = await readJson<{ url?: string; preset?: string }>(c, config);
    const presetRaw = typeof body.preset === 'string' ? body.preset.trim().toLowerCase() : '';
    if (presetRaw && presetRaw !== 'eu50') {
      return errorJson(c, 400, 'INVALID_PRESET', 'Unknown preset. Supported: eu50.');
    }
    const preset = presetRaw === 'eu50' ? ('eu50' as const) : undefined;
    try {
      if(config.isProd) {
        const ready=readiness(ctx);
        if (!ready.storage || !ready.database) return errorJson(c,503,'NOT_READY','Storage is unavailable.');
      }
      const result = await createRun({
        ctx,
        user: auth.user,
        input: { url: String(body.url ?? ''), profile: 'launch' },
        quick: true,intent,
        preset,
        clientIp: ip,
      });
      return c.json({ run: result.run }, 201);
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message, err.details);
      if (err instanceof SafetyError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.post('/api/tests', async (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in to run a test.');
    const body = await readJson<CreateTestInput>(c, config);
    if (body.proxyUrls || body.ipMode === 'byop') {
      return errorJson(c, 400, 'BYOP_HOSTED', 'BYOP proxies are supported in the local CLI, not the hosted API.');
    }
    try {
      if(config.isProd) {
        const ready=readiness(ctx);
        if (!ready.storage || !ready.database) return errorJson(c,503,'NOT_READY','Storage is unavailable.');
      }
      const result = await createRun({ ctx, user: auth.user, input: body, intent:intentKey(c,ctx) });
      return c.json({ run: result.run }, 201);
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message, err.details);
      if (err instanceof SafetyError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.on(['GET','DELETE'],'/api/intents/:key',(c)=>{
    const auth=resolveAuth(c,db,config);
    if(!auth.user) return errorJson(c,401,'UNAUTHORIZED','Sign in first.');
    const key=c.req.param('key')!;
    if(!/^[a-zA-Z0-9_-]{16,96}$/.test(key)) return errorJson(c,400,'INVALID_INTENT','Invalid key.');
    const uid=auth.user.id;
    const cancelling=c.req.method==='DELETE';
    if(cancelling) db.prepare(`INSERT INTO intents(user_id,intent,fingerprint,cancelled,created_at) VALUES(?,?,'',1,?)
      ON CONFLICT(user_id,intent) DO UPDATE SET cancelled=1`).run(uid,key,Date.now());
    const row=db.prepare('SELECT * FROM intents WHERE user_id=? AND intent=?').get(uid,key);
    if(!row) return errorJson(c,404,'NOT_FOUND','No such intent.');
    const run=row.run_id?getRunById(ctx,String(row.run_id)):undefined;
    if(!run || run.user_id!==uid) return cancelling ? c.json({ok:true,cancelled:true,run:null}) : errorJson(c,410,'INTENT_GONE','No active intent.');
    const current=cancelling?abortRun(ctx,uid,run.id):toRunPublic(run);
    return c.json({ok:true,run:current,cancelled:!!row.cancelled,pending:['running','queued','aggregating'].includes(current.status)});
  });

  app.get('/api/runs', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const limit = Number(c.req.query('limit') || 50);
    const offset=Number(c.req.query('offset')||0);
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>1000000)
      return errorJson(c,400,'INVALID_PAGE','Invalid limit or offset.');
    const value=c.req.query('cursor');
    const cursor=value?decodeCursor(value):undefined;
    const page=listRuns(ctx,auth.user.id,limit+1,offset,cursor);
    const runs=page.slice(0,limit);
    if(cursor?.newer) runs.reverse();
    const hasMore=cursor?.newer ? !!runs.length : page.length>limit;
    const hasPrevious=cursor?.newer ? page.length>limit : !!cursor || offset>0;
    return c.json({runs,hasMore,nextCursor:hasMore&&runs.length?encodeCursor(runs[runs.length-1]):undefined,
      previousCursor:hasPrevious&&runs.length?encodeCursor(runs[0],true):undefined});
  });

  app.get('/api/runs/:id', (c) => {
    const run = getRunById(ctx, c.req.param('id'));
    if (!run) return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
    const auth = resolveAuth(c, db, config);
    if (config.privateMode) {
      if (!auth.user || (!run.is_demo && auth.user.id !== run.user_id)) {
        return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
      }
    } else if (!run.is_demo || run.visibility!=='public') {
      if (!auth.user || auth.user.id !== run.user_id) return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
    }
    return c.json(buildRunDetail(ctx, run) as RunDetailResponse);
  });

  app.get('/api/runs/:id/report', (c) => {
    const run = getRunById(ctx, c.req.param('id'));
    if (!run) return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
    const auth = resolveAuth(c, db, config);
    if (config.privateMode) {
      if (!auth.user || (!run.is_demo && auth.user.id !== run.user_id)) {
        return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
      }
    } else if (!run.is_demo || run.visibility!=='public') {
      if (!auth.user || auth.user.id !== run.user_id) return errorJson(c, 404, 'NOT_FOUND', 'Run not found.');
    }
    if (!run.report_json) {
      return errorJson(c, 409, 'NOT_READY', 'The report is not ready yet.', { status: run.status });
    }
    const report=JSON.parse(run.report_json);
    report.run.visibility=config.privateMode?'private':toRunPublic(run).visibility;
    report.run.slug=run.slug;
    return c.json({report});
  });

  app.post('/api/runs/:id/abort', (c) => {
    const auth = resolveAuth(c, db, config);
    if (config.privateMode && !auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    try {
      const run = abortRun(ctx, auth.user?.id ?? null, c.req.param('id'));
      return c.json({ run });
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.patch('/api/runs/:id', async (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    const body = await readJson<{ visibility?: Visibility }>(c, config);
    if (body.visibility !== 'public' && body.visibility !== 'private') {
      return errorJson(c, 400, 'INVALID_INPUT', 'visibility must be public or private.');
    }
    try {
      return c.json({ run: updateRunVisibility(ctx, auth.user.id, c.req.param('id'), body.visibility) });
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  app.delete('/api/runs/:id', (c) => {
    const auth = resolveAuth(c, db, config);
    if (!auth.user) return errorJson(c, 401, 'UNAUTHORIZED', 'Sign in first.');
    try {
      deleteRun(ctx, auth.user.id, c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof SchedulerError) return errorJson(c, err.status, err.code, err.message);
      throw err;
    }
  });

  // ---- Demo site ----
  app.get('/demo-site', (c) => c.redirect('/demo-site/'));
  app.get('/demo-site/', (c) => serveDemoHtml(c, config, db, ctx.rootDir));
  app.get('/demo-site/api/availability', (c) => handleDemoAvailability(c, db));
  app.get('/demo-site/*', async (c) => {
    const rel = c.req.path.replace(/^\/demo-site\//, '');
    const res = await serveFile(c, join(ctx.rootDir, 'public/demo'), rel, {
      cache: rel.endsWith('hero.png') ? 'public, max-age=3600' : 'no-store',
    });
    return res ?? c.text('Not found', 404);
  });

  // ---- Dev-only ownership verification helpers ----
  app.get('/.well-known/loadparty.txt', (c) => {
    if (!config.allowPrivateTargets) return c.text('Not found', 404);
    const host = (c.req.header('host') ?? '').split(':')[0]?.toLowerCase() ?? '';
    const row = findDomainByHostname(db, host) ?? findDomainByHostname(db, 'localhost');
    // Only already-verified localhost domains can be re-checked through the dev helper.
    if (!row || !row.verified) return c.text('Not found', 404);
    c.header('Cache-Control', 'no-store');
    return c.text(row.token);
  });

  // ---- Report & sample pages ----
  app.get('/r/:slug', async (c) => {
    const run = getRunBySlug(ctx, c.req.param('slug'));
    if (!run) return c.html(errorPage('Report not found', 'This report does not exist or was deleted.'), 404);
    const auth = resolveAuth(c, db, config);
    const shared=!config.privateMode && !!run.user_id && run.visibility==='public' && (run.share_until??0)>Date.now();
    const authorized = config.privateMode
      ? !!auth.user && (!!run.is_demo || auth.user.id === run.user_id)
      : (!!run.is_demo && run.visibility==='public') || shared || (!!auth.user && auth.user.id === run.user_id);
    if (!authorized) {
      if (config.privateMode && !auth.user) {
        return c.html(
          errorPage('This is a private instance', 'Sign in with the owner account to view reports.', 401),
          401,
        );
      }
      return c.html(errorPage('This report is private', 'The owner has not made this report public.', 404), 404);
    }
    if (!run.report_json) {
      if (run.status === 'failed') {
        return c.html(errorPage('The test failed', run.error || 'The probes could not complete this run.'), 500);
      }
      if (run.status === 'aborted') {
        return c.html(
          errorPage(
            'The test was aborted',
            run.abort_reason || 'This run was stopped before a report could be produced.',
          ),
          200,
        );
      }
      c.header('Cache-Control', 'no-store');
      return c.html(pendingReportPage(run.host));
    }
    try {
      const report = JSON.parse(run.report_json);
      report.run.visibility=config.privateMode?'private':toRunPublic(run).visibility;
      report.run.slug=run.slug;
      if(shared && auth.user?.id!==run.user_id){
        const outcome=escapeHtml(String(report.run.verdict).toUpperCase());
        const count=Number(report.summary.sessions)||0;
        return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>LoadParty · Shared summary</title><style>body{font:18px/1.6 system-ui;color:#162037;background:#f6f7fb;max-width:38em;margin:12vh auto;padding:24px}h1{font-size:2.6rem;letter-spacing:-.04em}b{color:#4b38ba}</style><main><b>LoadParty · Shared summary</b><h1>${outcome}</h1><p>${count} recorded browser sessions</p><p>Target details, screenshots and request logs are private.</p><p>Expires ${new Date(run.share_until!).toISOString()}.</p></main></html>`);
      }
      const html = renderReportHTML(report, {
        shareUrl: `${config.publicUrl}/r/${run.slug}`,
        siteUrl: config.publicUrl,
      });
      c.header(
        'Cache-Control',
        'private, no-store',
      );
      return c.html(html);
    } catch (err) {
      console.error('[loadparty] report render failed');
      return c.html(errorPage('Could not render report', 'Something went wrong while building this report.'), 500);
    }
  });

  app.get('/sample', async (c) => {
    const res = await serveFile(c, join(ctx.rootDir, 'public'), 'sample-report.html', { cache: 'public, max-age=300' });
    if (res) return res;
    return c.redirect('/');
  });

  // ---- Static files from public/ ----
  const publicFiles = new Set(['favicon.svg', 'sample-report.html', 'robots.txt', 'llms.txt']);
  app.get('/:file', async (c, next) => {
    const file = c.req.param('file');
    if (publicFiles.has(file)) {
      const res = await serveFile(c, join(ctx.rootDir, 'public'), file, {
        cache: 'public, max-age=300',
      });
      if (res) return res;
    }
    return next();
  });

  // ---- SPA fallback ----
  app.get('/assets/*', async (c) => {
    const rel = c.req.path.replace(/^\/assets\//, '');
    const res = await serveFile(c, join(ctx.rootDir, 'dist/web/assets'), rel, {
      cache: 'public, max-age=31536000, immutable',
    });
    return res ?? c.text('Not found', 404);
  });

  app.get('*', async (c, next) => {
    if (c.req.path.startsWith('/api/')) return next();
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const accept = c.req.header('accept') ?? '';
    if (!accept.includes('text/html') && accept !== '*/*') return next();
    const res = await serveFile(c, join(ctx.rootDir, 'dist/web'), 'index.html', { cache: 'no-store' });
    if (res) return res;
    return c.html(
      `<!doctype html><html><body style="font-family:system-ui;padding:40px;max-width:640px;margin:auto"><h1>${escapeHtml(BRAND.name)} API is running</h1><p>The web UI has not been built yet. Run <code>pnpm run build:web</code> and restart, or use the API at <code>/api/health</code>.</p></body></html>`,
    );
  });

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) return errorJson(c, 404, 'NOT_FOUND', 'Endpoint not found.');
    return c.text('Not found', 404);
  });

  return app;
}

export { DEMO_LIMITS, finalizeRun, formatPercent, validateTarget, verifyDomain, watchdog };
