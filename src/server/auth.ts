import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { BRAND } from '../core/brand.js';
import { newId, randomToken, sha256Hex } from '../core/format.js';
import type { UserPublic } from '../core/types.js';
import type { Config } from './config.js';
import { createUser, type Db, type ProbeRow, type TokenRow, type UserRow } from './db.js';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function hmac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function signSession(userId: string, secret: string, now = Date.now()): string {
  const exp = now + SESSION_TTL_MS;
  const payload = `${userId}.${exp}`;
  return `${payload}.${hmac(secret, payload)}`;
}

export function verifySession(cookie: string, secret: string, now = Date.now()): { userId: string } | null {
  const parts = cookie.split('.');
  if (parts.length !== 3) return null;
  const [userId, expStr, sig] = parts as [string, string, string];
  const exp = Number(expStr);
  if (!userId || !Number.isFinite(exp) || exp <= now) return null;
  const expected = hmac(secret, `${userId}.${expStr}`);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { userId };
}

export function setSessionCookie(c: Context, userId: string, config: Config, db?: Db): void {
  const secret = config.sessionSecret;
  const value = db ? randomToken(32) : signSession(userId, secret);
  db?.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hmac(secret, value), userId, Date.now()+SESSION_TTL_MS);
  const secure = config.publicUrl.startsWith('https://');
  c.header(
    'Set-Cookie',
    `${BRAND.sessionCookie}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`,
    { append: true },
  );
}

export function clearSessionCookie(c: Context, config: Config, db?: Db): void {
  const raw = parseCookies(c.req?.header?.('cookie'))[BRAND.sessionCookie];
  if (db && raw) db.prepare('DELETE FROM sessions WHERE digest=?').run(hmac(config.sessionSecret,raw));
  const secure = config.publicUrl.startsWith('https://');
  c.header(
    'Set-Cookie',
    `${BRAND.sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`,
    { append: true },
  );
}

export interface ResolvedAuth {
  user: UserRow | null;
  via: 'cookie' | 'token' | 'none';
  tokenId?: string;
}

/** Constant-time string comparison for access codes and tokens (compares HMAC-SHA256 digests). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'lp-compare').update(a).digest();
  const hb = createHmac('sha256', 'lp-compare').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** True when the user is allowed on this instance: everyone on a public instance, only OWNER_EMAIL on a private one. */
export function isOwnerUser(config: Config, user: Pick<UserRow, 'email'> | null | undefined): boolean {
  if (!user) return false;
  if (!config.privateMode && !config.ownerEmail) return true;
  return !!config.ownerEmail && user.email.toLowerCase() === config.ownerEmail;
}

export function resolveAuth(c: Context, db: Db, config: Config): ResolvedAuth {
  const authHeader = c.req.header('authorization') ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const raw = authHeader.slice(7).trim();
    if (raw.startsWith(BRAND.tokenPrefix)) {
      const hash = sha256Hex(raw);
      const row = db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').get(hash) as unknown as TokenRow | undefined;
      const method = c.req.method || 'GET';
      const path = c.req.path || '';
      const allowed = method === 'GET' ? !path.startsWith('/api/tokens') :
        row?.scope === 'run' && ((method === 'POST' && (/^\/api\/(quick-test|tests|demo|runs\/[^/]+\/abort)$/.test(path))) ||
        (method === 'DELETE' && path.startsWith('/api/intents/')));
      if (row && allowed && row.expires_at > Date.now()) {
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id) as unknown as UserRow | undefined;
        if (user && isOwnerUser(config, user)) {
          db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
          return { user, via: 'token', tokenId: row.id };
        }
      }
    }
    return { user: null, via: 'none' };
  }
  const cookies = parseCookies(c.req.header('cookie'));
  const raw = cookies[BRAND.sessionCookie];
  if (raw) {
    const session = db.prepare('SELECT user_id AS userId FROM sessions WHERE digest=? AND expires_at>?')
      .get(hmac(config.sessionSecret,raw), Date.now()) as {userId:string} | undefined;
    if (session) {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.userId) as unknown as UserRow | undefined;
      if (user && isOwnerUser(config, user)) return { user, via: 'cookie' };
    }
  }
  return { user: null, via: 'none' };
}

export function toUserPublic(row: UserRow): UserPublic {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: row.plan as UserPublic['plan'],
    createdAt: new Date(row.created_at).toISOString(),
    avatarUrl: row.avatar_url ?? undefined,
  };
}

export function devLogin(db: Db, input: { email?: string; name?: string }): UserRow {
  const email = (input.email ?? '').trim().toLowerCase();
  if (!email) throw new Error('Email is required');
  return createUser(db, { email, name: input.name });
}

export function createApiToken(
  db: Db,
  userId: string,
  name: string,
  scope: 'read' | 'run' = 'run',
) {
  const expiresAt = Date.now()+30*86400000;
  const clean = name.trim().slice(0, 60) || 'CLI token';
  const token = `${BRAND.tokenPrefix}${randomToken(24)}`;
  const id = newId('tok');
  const prefix = token.slice(0, 10);
  const now = Date.now();
  db.prepare('INSERT INTO api_tokens(id, user_id, name, prefix, token_hash, created_at,scope,expires_at) VALUES (?,?,?,?,?,?,?,?)').run(
    id,
    userId,
    clean,
    prefix,
    sha256Hex(token),
    now, scope, expiresAt,
  );
  return { token, tokenInfo: { id, scope, expiresAt:new Date(expiresAt).toISOString(), name: clean, prefix, createdAt: new Date(now).toISOString() } };
}

export function listApiTokens(db: Db, userId: string) {
  const rows = db.prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC').all(userId) as unknown as TokenRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scope:r.scope, expiresAt:new Date(r.expires_at).toISOString(),
    createdAt: new Date(r.created_at).toISOString(),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : undefined,
  }));
}

export function revokeApiToken(db: Db, userId: string, tokenId: string): boolean {
  const res = db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(tokenId, userId);
  return Number(res.changes) > 0;
}

// ---------------------------------------------------------------------------
// GitHub OAuth
// ---------------------------------------------------------------------------

export function githubAuthorizeUrl(config: Config, state: string): string {
  const redirect = `${config.publicUrl}/api/auth/github/callback`;
  const params = new URLSearchParams({
    client_id: config.github.clientId ?? '',
    redirect_uri: redirect,
    scope: 'read:user user:email',
    state,
    allow_signup: 'true',
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

export function oauthStateCookie(c: Context, state: string, config: Config): void {
  const secure = config.publicUrl.startsWith('https://');
  c.header(
    'Set-Cookie',
    `lp_oauth_state=${encodeURIComponent(state)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`,
    { append: true },
  );
}

export function clearOauthStateCookie(c: Context, config: Config): void {
  const secure = config.publicUrl.startsWith('https://');
  c.header('Set-Cookie', `lp_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`, {
    append: true,
  });
}

export async function githubExchange(config: Config, code: string): Promise<{ accessToken: string }> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      code,
      redirect_uri: `${config.publicUrl}/api/auth/github/callback`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!data.access_token) throw new Error(data.error_description || data.error || 'GitHub OAuth exchange failed');
  return { accessToken: data.access_token };
}

export async function githubUser(
  accessToken: string,
  opts: { requireVerifiedEmail?: boolean } = {},
): Promise<{ id: number; login: string; name?: string; email?: string; avatar_url?: string }> {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/vnd.github+json',
    'user-agent': BRAND.botUa,
  };
  const res = await fetch('https://api.github.com/user', { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error('Could not fetch GitHub profile');
  const user = (await res.json()) as { id: number; login: string; name?: string; email?: string; avatar_url?: string };

  let verifiedEmail: string | undefined;
  try {
    const emailsRes = await fetch('https://api.github.com/user/emails', {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (emailsRes.ok) {
      const emails = (await emailsRes.json()) as { email: string; primary: boolean; verified: boolean }[];
      const verifiedList = emails.filter((e) => e.verified && e.email);
      if (user.email) {
        const match = verifiedList.find((e) => e.email.toLowerCase() === user.email!.toLowerCase());
        if (match) verifiedEmail = match.email;
      }
      if (!verifiedEmail) {
        const primary = verifiedList.find((e) => e.primary) ?? verifiedList[0];
        if (primary) verifiedEmail = primary.email;
      }
    }
  } catch {
    /* handled below */
  }

  if (verifiedEmail) {
    user.email = verifiedEmail;
  } else if (opts.requireVerifiedEmail) {
    throw new Error('GitHub account does not have a verified email address.');
  } else if (!user.email) {
    user.email = `${user.login}@users.noreply.github.com`;
  }
  return user;
}

// ---------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------

export function probeSecret(): string {
  return `${BRAND.probeTokenPrefix}${randomToken(24)}`;
}

export function authenticateProbe(c: Context, db: Db): ProbeRow | null {
  const id = c.req.header('x-probe-id');
  const secret = c.req.header('x-probe-secret');
  if (!id || !secret) return null;
  const row = db.prepare('SELECT * FROM probes WHERE id = ?').get(id) as unknown as ProbeRow | undefined;
  if (!row || !['active','stale'].includes(row.status)) return null;
  const hash = sha256Hex(secret);
  const a = Buffer.from(hash);
  const b = Buffer.from(row.secret_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return row;
}

export function randomState(): string {
  return randomBytes(16).toString('base64url');
}

export function ensureSessionSecret(config: Config, getSecret: () => string): void {
  if (!config.sessionSecret) config.sessionSecret = getSecret();
}
