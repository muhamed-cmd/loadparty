# LoadParty 0.2 API contract

Use the instance origin. JSON errors have a stable code, message and request identifier. Ordinary JSON input is limited to 32 KiB. Progress and result payloads have separate limits of 3,200,000 and 8,388,608 bytes. Supply application/json. Mutating browser requests must use the configured origin. Never store a secret in a URL.

## Access and capability discovery

| Request | Behaviour |
|---|---|
| GET /api/health | Process liveness. Keep this route and worker heartbeats reachable while busy. |
| GET /readyz | Idle execution readiness. A 503 can indicate all workers are already reserved. Never restart a busy controller based on this endpoint alone. |
| GET /api/meta | Available regions, capacity, launch settings and auth capabilities |
| GET /api/auth/me | Authenticated account and calendar-month usage, or a null account |
| GET /api/auth/github | Starts OAuth. The callback checks state and a verified email. Provider subject is unique. |
| POST /api/auth/dev | Local sign-in or protected private owner sign-in only |
| POST /api/auth/logout | Invalidates the current database session and expires the cookie |
| GET /api/ip | Socket IP unless the peer is explicitly trusted under the configured proxy mode |
| GET, POST /api/tokens | Browser session only. Creation takes name and scope. Use read or run. The secret appears once and expires in 30 days. |
| DELETE /api/tokens/{id} | Revoke the account's own token from a browser session |

API clients send a bearer token in the Authorization header. The run scope adds creation and cancellation to read access. Token and account administration stay with the signed-in user. Rotate legacy tokens and sign in again after migration. Keep the controller behind a trusted ingress. Configure TRUSTED_PROXY_IPS with comma-separated peer IPs and choose an explicit TRUST_PROXY_MODE. Strip untrusted forwarding headers at the edge.

## Ownership and running a test

1. POST /api/domains with a clean URL, including its scheme and port. List registrations with GET /api/domains. Only one origin per account and hostname can be registered at once.
2. Follow the returned DNS, meta or well-known-file instructions. POST /api/domains/{id}/verify. Delete using DELETE /api/domains/{id}. Preview domains require ownership. A loopback-only development fixture can explicitly opt out.
3. Review the resolved workload. Supply a new Idempotency-Key of 16–96 letters, digits, underscores or hyphens on POST /api/quick-test and POST /api/tests. Reuse the same key and payload on retry. Production rejects missing keys. Keep the key until the result is known.
4. POST /api/quick-test accepts url and optional preset eu50. POST /api/tests accepts url, profile, visitors, rampSeconds, holdSeconds, regions, mobileShare, ipMode and label. Remove query strings, credentials and fragments. Runs start private. Every region must have suitable idle workers. No customer call can provision VMs.
5. GET /api/intents/{key} resolves an uncertain submission. DELETE on the same path persists cancellation even before creation. Continue polling the returned run until its terminal state.
6. GET /api/runs accepts limit 1–100 plus a cursor, returning runs, hasMore, nextCursor and previousCursor. An offset is supported for older clients. GET /api/runs/{id} returns owner details. GET /api/runs/{id}/report returns the final JSON. POST /api/runs/{id}/abort requests cancellation. DELETE /api/runs/{id} requires stopped work.
7. PATCH /api/runs/{id} with visibility public or private rotates the slug. Only a completed non-demo report can publish a summary. Private instances disallow publication. GET /r/{slug} serves the full report to its owner. A public visitor receives only verdict and session count for 24 hours. Old slugs cease working. A downloaded copy cannot be recalled.

POST /api/demo is limited to the built-in synthetic site. Its results are public on a public instance. Private installations require the owner even for the demo. Avoid personal information in labels and target paths. The owner report may contain screenshots and diagnostic text.

## Worker protocol

Production requires matching versions, an isolated worker, successful Chromium sandbox launch and explicit operator attestation. POST /api/probes/register uses a protected join token and returns a fresh worker ID and secret. Keep them out of source, logs and process arguments. Heartbeat and claim use POST under /api/probes. Send progress, abort-check, complete or fail under /api/probes/jobs/{jobId}. Use x-probe-id and x-probe-secret on each worker call. Schema version 2 binds completion to job, region, probe, target and assignments. A retry of the same accepted completion is idempotent. A rejected or expired lease ends authority to work.

## Storage and charges

Test allowances use UTC months. A queued reservation released before dispatch restores allowance. Dispatch consumes the allowance even if a test later aborts or fails. Deleting reports does not reset usage. The private owner and demo are exempt. No production charge path is enabled.

The watchdog expires non-demo shares after 24 hours, clears raw and live payloads after a day, removes demo runs after a day and failed runs after seven days. Other reports expire after 30 days for free accounts or 365 days for paid tiers, using the account plan at cleanup. Usage remains for 400 days or as long as a corresponding run exists. Controller cleanup does not delete separately retained backups. Configure backup expiry, deletion reconciliation and a tested recovery process before any customer use.

See [the test payment procedure](BILLING.md), [operations](OPERATIONS.md) and [measurement policy](METHODOLOGY.md).
