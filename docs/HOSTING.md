# Hosting status

The earlier public deployment procedure is withdrawn. Follow [operations](OPERATIONS.md) and [the API contract](API.md). Retain the release hold until all twelve gates have independent evidence.

An isolated worker operator may set LOADPARTY_ISOLATION_ATTESTED=1 only after validating the browser sandbox, outbound policy, metadata denial, filesystem and CPU limits, per-run credentials and destruction of temporary state. This flag records an operator assertion. It cannot verify the network boundary. A browser startup check alone cannot establish that boundary.

Public configuration requires HTTPS PUBLIC_URL, GitHub OAuth, a strong unique PROBE_JOIN_TOKEN, PROBE_LOCAL=false, ALLOW_PRIVATE_TARGETS=false, DEV_AUTH=false, REQUIRE_DOMAIN_VERIFICATION=true and ALLOW_ANONYMOUS_QUICK_TEST=false. Keep the controller's data mount, billing configuration and OAuth credentials away from worker containers. Keep ingress restricted and proxy trust explicit.

Use /api/health to decide process liveness and /readyz before admitting new work. Temporary exhaustion of available workers must never disconnect their active jobs.

Each attested worker also requires PROBE_OUTBOX_DIR on a private persistent mount and a dedicated PROBE_OUTBOX_KEY containing 32 random bytes encoded as 64 hex characters. Keep this key separate from the probe join secret. One process owns the worker name, region and outbox. The worker stores a single encrypted completion or failure until acknowledgement. Recovery uses the previous credential before re-registration. An unacknowledged result expires after five minutes and is removed on the next recovery attempt. Monitor failed workers, reconcile the controller record and destroy retired worker volumes and keys.
