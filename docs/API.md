# LoadParty API contract (v1)

Base URL: same origin, `/api`. JSON in/out. Errors: `{ "error": "code", "message": "human readable", "details"?: any }` with 4xx/5xx.

Auth: session cookie `lp_session` (HttpOnly, SameSite=Lax) for the web app; API tokens via `Authorization: Bearer lp_...` for CLI/CI. Probe calls use headers `x-probe-id` + `x-probe-secret`. Requests without auth get 401. Demo runs are public.

## Public / meta

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/health` | — | `{ ok: true, version, time }` |
| GET | `/api/meta` | — | `MetaResponse` — brand, available regions, plans, defaults, auth flags, demo config |
| GET | `/api/auth/me` | — | `MeResponse` — `{ user, usage?, auth, brand }` (200 even when logged out) |
| POST | `/api/auth/dev` | `{ email, name? }` | `MeResponse` + sets cookie. Only when dev auth enabled; 404 otherwise |
| GET | `/api/auth/github` | — | 302 to GitHub (only when configured) |
| GET | `/api/auth/github/callback` | `?code&state` | 302 to `/app` + sets cookie |
| POST | `/api/auth/logout` | — | `{ ok: true }`, clears cookie |
| GET | `/api/ip` | — | `{ ip, family }` — echo endpoint used by probes; honours `cf-connecting-ip` / `x-forwarded-for` / socket |
| PATCH | `/api/me/plan` | `{ plan: 'free'\|'pro'\|'agency' }` | `MeResponse`; only when dev auth enabled (testing/demo convenience) |

## Demo (no auth)

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/demo` | optional `{ visitors?, holdSeconds?, rampSeconds? }` (clamped) | `CreateTestResponse`; rate-limited per IP; target is the built-in demo site |

## Domains

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/domains` | — | `{ domains: DomainPublic[] }` |
| POST | `/api/domains` | `{ url }` or `{ hostname }` | `{ domain: DomainPublic }` (idempotent per hostname) |
| POST | `/api/domains/:id/verify` | — | `{ domain: DomainPublic }` — checks DNS TXT / meta tag / well-known file |
| DELETE | `/api/domains/:id` | — | `{ ok: true }` |

Verification methods (any one):
- DNS TXT `_loadparty.<hostname>` containing `loadparty-verification=<token>` or the raw token.
- HTML `<meta name="loadparty-site-verification" content="<token>">` on the origin root.
- File `https://<origin>/.well-known/loadparty.txt` containing `<token>`.

Preview hosts (`*.vercel.app`, `*.netlify.app`, `*.lovable.app`, `*.bolt.host`, `*.pages.dev`, etc.) may run a **sandbox** test unverified: max 5 visitors, 1 region, 30 s, private report. Verified custom domains unlock normal tests.

## API tokens

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/tokens` | — | `{ tokens: [{ id, name, prefix, createdAt, lastUsedAt? }] }` |
| POST | `/api/tokens` | `{ name }` | `{ token: "lp_…", tokenInfo: { id, name, prefix, createdAt } }` — plaintext shown once |
| DELETE | `/api/tokens/:id` | — | `{ ok: true }` |

## Runs

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | `/api/tests` | `CreateTestInput` (`{ url, profile: 'launch'\|'scale'\|'crowd', visitors?, holdSeconds?, rampSeconds?, regions?, ipMode?, mobileShare?, visibility?, label? }`) | `CreateTestResponse` — `{ run: TestRunPublic }`; 400 for validation / unverified domain / limits; 409 if domain already running; 503 if no probes |
| GET | `/api/runs` | `?limit=50` | `{ runs: TestRunPublic[] }` (own runs; API token scoped to user) |
| GET | `/api/runs/:id` | — | `RunDetailResponse` = `{ run, report?, reportHtml?, progressHistory?, jobs? }`; public for demo runs; owner or API token otherwise; report included when complete |
| GET | `/api/runs/:id/report` | — | `{ report: RunReport }`; owner/API token; demo public |
| POST | `/api/runs/:id/abort` | — | `{ run: TestRunPublic }`; owner; sets abort request |
| PATCH | `/api/runs/:id` | `{ visibility: 'private'\|'public' }` | `{ run: TestRunPublic }`; owner |
| DELETE | `/api/runs/:id` | — | `{ ok: true }`; owner |

Report HTML: `GET /r/:slug` (server-rendered). Public if `run.visibility === 'public'` or `isDemo`; private runs require the owner's session cookie, otherwise a friendly 404/403 page. Share URL: `${origin}/r/${slug}`.

Provenance: `run.sandbox`, `run.isDemo`; `run.reportUrl` = `/r/${slug}` when available.

## Probe protocol (remote probes; embedded probe uses the same API)

Join token: `PROBE_JOIN_TOKEN` env (header `x-probe-join-token` or `{ joinToken }` body).

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/api/probes/register` | join token | `CreateProbeInput` `{ name, region, ipv4?, ipv6Prefix?, egressSources?, maxBrowsers?, version? }` | `RegisterProbeResponse` `{ probeId, secret, heartbeatSeconds }` |
| POST | `/api/probes/heartbeat` | probe id+secret | `{ load?, currentJobId? }` | `{ ok: true, abortAll?: boolean }` |
| POST | `/api/probes/claim` | probe id+secret | — | `ClaimJobResponse` `{ job: JobSpec \| null }` (long-poll optional `?wait=20`) |
| POST | `/api/probes/jobs/:jobId/progress` | probe | `JobProgressPayload` | `{ ok: true, abort?: boolean }` |
| POST | `/api/probes/jobs/:jobId/abort-check` | probe | — | `{ abort: boolean, reason?: string }` |
| POST | `/api/probes/jobs/:jobId/complete` | probe | `{ result: RawRunData, status: 'completed'\|'aborted' }` | `{ ok: true }` |
| POST | `/api/probes/jobs/:jobId/fail` | probe | `{ error: string }` | `{ ok: true }` |

Probe headers: `x-probe-id`, `x-probe-secret`. Scheduler assigns one job per selected probe. When all jobs finish (or fail/abort), the control plane aggregates `RawRunData[]` into a `RunReport`, marks the run completed/failed/aborted, and serves it at `/r/:slug`.

## Web routes (served by the app)

- `/` landing; `/login`; `/app` dashboard (new test, runs, domains, tokens); `/app/runs/:id` live run; `/pricing`; `/sample` (standalone sample report); `/r/:slug` report; `/demo-site/*` built-in demo target. Unknown non-API routes fall back to the SPA.
