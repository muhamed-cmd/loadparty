import { describe, expect, it } from 'vitest';
import {
  clearSessionCookie,
  createApiToken,
  devLogin,
  githubAuthorizeUrl,
  isOwnerUser,
  listApiTokens,
  parseCookies,
  resolveAuth,
  revokeApiToken,
  safeEqual,
  setSessionCookie,
  signSession,
  verifySession,
  toUserPublic,
} from '../../src/server/auth.js';
import { openDb } from '../../src/server/db.js';
import { loadConfig, validatePrivateConfig } from '../../src/server/config.js';

const config = loadConfig({ sessionSecret: 'unit-test-secret', publicUrl: 'http://localhost:4310', devAuth: true });

describe('sessions', () => {
  it('signs and verifies a session; rejects tampering and expiry', () => {
    const cookie = signSession('usr_123', config.sessionSecret, 1_000_000);
    expect(verifySession(cookie, config.sessionSecret, 1_000_001)).toEqual({ userId: 'usr_123' });
    expect(verifySession(cookie + 'x', config.sessionSecret, 1_000_001)).toBeNull();
    expect(verifySession(cookie, 'other-secret', 1_000_001)).toBeNull();
    expect(verifySession(signSession('usr_123', config.sessionSecret, 0), config.sessionSecret, 31 * 24 * 60 * 60 * 1000)).toBeNull();
  });
  it('parses cookies robustly', () => {
    expect(parseCookies('a=1; lp_session=abc%2Edef; empty=')).toEqual({ a: '1', lp_session: 'abc.def', empty: '' });
    expect(parseCookies(undefined)).toEqual({});
  });
  it('sets HttpOnly session cookie and clears it', () => {
    const headers: string[] = [];
    const c = { header: (k: string, v: string) => headers.push(`${k}: ${v}`) } as any;
    setSessionCookie(c, 'usr_1', config);
    expect(headers[0]).toMatch(/^Set-Cookie: lp_session=.*HttpOnly; SameSite=Lax/);
    headers.length = 0;
    clearSessionCookie(c, config);
    expect(headers[0]).toContain('Max-Age=0');
  });
});

describe('GitHub OAuth URL', () => {
  it('builds a valid authorize URL with state and callback', () => {
    const url = new URL(githubAuthorizeUrl({ ...config, github: { enabled: true, clientId: 'cid', clientSecret: 'sec' } }, 'state123'));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('state')).toBe('state123');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4310/api/auth/github/callback');
    expect(url.searchParams.get('scope')).toContain('user:email');
  });
});

describe('API tokens & dev login', () => {
  it('creates, lists and revokes a hashed API token; authenticates a bearer request', () => {
    const db = openDb(':memory:');
    const user = devLogin(db, { email: 'Tokens@Example.test', name: 'Token Tester' });
    expect(user.email).toBe('tokens@example.test');
    expect(toUserPublic(user).plan).toBe('free');
    const { token, tokenInfo } = createApiToken(db, user.id, 'CI token');
    expect(token.startsWith('lp_')).toBe(true);
    expect(tokenInfo.prefix).toBe(token.slice(0, 10));
    // Stored hashed, never plaintext.
    const stored = db.prepare('SELECT token_hash FROM api_tokens WHERE id = ?').get(tokenInfo.id) as { token_hash: string };
    expect(stored.token_hash).not.toContain(token);
    expect(listApiTokens(db, user.id).map((t) => t.name)).toEqual(['CI token']);
    const fakeCtx = {
      req: { header: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined) },
    } as any;
    const auth = resolveAuth(fakeCtx, db, config);
    expect(auth.user?.id).toBe(user.id);
    expect(auth.via).toBe('token');
    expect(revokeApiToken(db, user.id, tokenInfo.id)).toBe(true);
    expect(resolveAuth(fakeCtx, db, config).user).toBeNull();
    db.close();
  });
});

describe('private single-owner mode', () => {
  const privateConfig = {
    ...config,
    privateMode: true,
    ownerEmail: 'owner@example.test',
    ownerPlan: 'agency' as const,
    devAuth: true,
    devAuthCode: 'correct-horse-battery-staple',
    probeJoinToken: 'unit-private-join-token-1',
  };

  it('compares access codes safely and allowlists only the owner', () => {
    expect(safeEqual('secret-code', 'secret-code')).toBe(true);
    expect(safeEqual('secret-code', 'secret-codf')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
    expect(isOwnerUser(privateConfig, { email: 'owner@example.test' })).toBe(true);
    expect(isOwnerUser(privateConfig, { email: 'OWNER@Example.Test' })).toBe(true);
    expect(isOwnerUser(privateConfig, { email: 'other@example.test' })).toBe(false);
    expect(isOwnerUser(privateConfig, null)).toBe(false);
    expect(isOwnerUser(config, { email: 'anyone@example.test' })).toBe(true);
  });

  it('fails closed on incomplete private configuration', () => {
    expect(() => validatePrivateConfig(privateConfig)).not.toThrow();
    expect(() => validatePrivateConfig({ ...config, privateMode: false })).not.toThrow();
    expect(() => validatePrivateConfig({ ...privateConfig, devAuthCode: undefined })).toThrow(/DEV_AUTH_CODE/);
    expect(() => validatePrivateConfig({ ...privateConfig, ownerEmail: undefined })).toThrow(/OWNER_EMAIL/);
    expect(() => validatePrivateConfig({ ...privateConfig, devAuthCode: 'replace-with-openssl-rand-hex-24' })).toThrow(/DEV_AUTH_CODE/);
    expect(() => validatePrivateConfig({ ...privateConfig, probeJoinToken: 'change-me' })).toThrow(/PROBE_JOIN_TOKEN/);
    expect(() => validatePrivateConfig({ ...privateConfig, devAuth: false, github: { enabled: false } })).toThrow(/sign-in method/);
    expect(() => validatePrivateConfig({ ...privateConfig, devAuth: false, github: { enabled: true, clientId: 'x', clientSecret: 'y' } })).not.toThrow();
  });

  it('rejects non-owner sessions and API tokens but accepts the owner', () => {
    const db = openDb(':memory:');
    const owner = devLogin(db, { email: 'owner@example.test', name: 'Owner' });
    const stranger = devLogin(db, { email: 'stranger@example.test', name: 'Stranger' });
    const ownerTok = createApiToken(db, owner.id, 'owner token').token;
    const strangerTok = createApiToken(db, stranger.id, 'stranger token').token;
    const bearer = (token: string) => ({ req: { header: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined) } }) as any;
    const cookieCtx = (uid:string)=>{
      let cookie='';
      setSessionCookie({header:(_name:string,value:string)=>{cookie=value.split(';')[0];}} as any,uid,privateConfig,db);
      return {req:{header:(name:string)=>name.toLowerCase()==='cookie'?cookie:undefined}} as any;
    };
    expect(resolveAuth(bearer(ownerTok), db, privateConfig).user?.email).toBe('owner@example.test');
    expect(resolveAuth(bearer(strangerTok), db, privateConfig).user).toBeNull();
    expect(resolveAuth(cookieCtx(owner.id), db, privateConfig).user?.email).toBe('owner@example.test');
    expect(resolveAuth(cookieCtx(stranger.id), db, privateConfig).user).toBeNull();
    // The same stranger credentials still work on a non-private instance.
    expect(resolveAuth(bearer(strangerTok), db, config).user?.email).toBe('stranger@example.test');
    db.close();
  });
});
