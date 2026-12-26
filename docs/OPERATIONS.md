# LoadParty 0.2.0 operations

**Release hold.** The source includes local checks and deployment templates. Keep external workloads disabled until an isolated staging deployment passes the tests below. A green developer test, process start, or supplied JSON file alone cannot authorise release. Only test systems under written authorisation.

## Local development

Use Node 24.24.0 and pnpm 11.9.0. Use a disposable clean checkout and a non-root account. Network access is required for uncached dependencies and browser installation.

```sh
npm install --global pnpm@11.9.0
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test:delivery
pnpm run build
pnpm exec playwright install chromium
pnpm run demo
```

The demo targets a bundled loopback fixture. The command forces diagnostic mode, limits the child environment and writes private files under demo-report. Use a free loopback port and an empty disposable data directory. On hosts that support Docker host networking, the separate developer Compose profile uses `docker compose up --build` and binds the UI to 127.0.0.1 on port 4310. Use a disposable host with Chromium sandbox support. Do not publish this development service through a reverse proxy.

`loadparty test` with `--local` accepts loopback fixtures only. Confirm ownership. Supply only clean target URLs without credentials, queries or fragments. The local ceilings are 500 visitors, 600 seconds hold and 120 seconds ramp. Invalid numbers or silent reductions cause a preflight error. The workload in local JSON includes requested and effective values. A requested visitor count does not prove simultaneous active browsers.

## Hosted clients and CI

Inject `LOADPARTY_API_URL` (an HTTPS controller origin) and a short-lived `LOADPARTY_API_KEY` through the job's secret store. Never paste the key into a command or log. Restrict CI to trusted branches, a verified owned fixture and read-only repository permissions. Never accept controller or target inputs from pull requests with access to secrets. Revoke the token after the job. Keep logs, JSON, HTML, and screenshots private. Audit older image layers, configuration files and job logs for historical exposure and rotate affected credentials.

The 0.2.0 CLI and Action default to `release`, which requires a completed PASS, complete coverage and measured request data. Required mobile LCP needs at least two mobile samples. An unavailable or malformed required budget fails. Failure rate budgets are percentages, while the Action output is a fraction. Use `--mode report-only` for diagnostics that accept completed negative verdicts. Explicit budgets still apply. The Action input is `mode`. Reports remain private.

```sh
loadparty test "$OWNED_FIXTURE" --mode release --budget-lcp-mobile 2500 --budget-error-rate 1
```

A successful hosted POST yields one ID. The CLI's `--no-wait --json` returns immediately with the ID and a detached marker. A waiting client uses the server deadline plus a reporting allowance, with a two-hour ceiling and a 30-minute fallback. The override is `--wait-seconds` or `wait_seconds` (1–7200). Timeout or repeated GET failures detach without cancelling. Check the dashboard and use `loadparty report RUN_ID` once finished. If a submission loses its response, check history before retrying.

CI exercises `uses: ./action` from the checked-out tree against a synthetic receiver. Verify both the expected pass and expected failure steps and review the job summary. Before publishing, verify a full commit SHA resolves from a clean consumer repository and repeat both cases against that exact SHA. No external Action release reference is certified here. Preserve the package checksum and test the installed CLI, server, landing page, static assets and shutdown outside the checkout.

## Protected deployment procedure

1. Provision machines and network policy independently. Allow controller HTTPS only from approved clients and workers. Block direct external traffic to 4310. Maintain a separate restricted administrative tunnel. Keep cloud metadata, private and link-local ranges and other tenants unreachable from workload processes. Use a dedicated worker identity without provider control or controller storage access. Require enforced egress restrictions and an operating Chromium sandbox. Independently validate browser and protocol destinations, DNS and redirects before attesting worker isolation. An environment variable alone cannot establish that boundary.
2. Build from the reviewed checkout. Inspect the build context and image layers using synthetic secret markers. Test and preload an immutable image for each role. Record source revision, image digest, protocol compatibility, schema, volume IDs, configuration version and the previous working pair in a protected rollback manifest. Reboot without network access and test rollback on a clone.
3. For each host set `LP_ENV_FILE` to an absolute, operator-owned 0600 file outside the repository. Set `LOADPARTY_IMAGE` to the approved digest reference in the parent environment. Disable implicit Compose env files using `COMPOSE_DISABLE_ENV_FILE=1`. Controller templates are in deploy/private and deploy/gcp. Use an HTTPS origin without a trailing slash, an owner email and independently generated strong secrets for owner code, session secret and probe join token. For a public service use configured OAuth with developer auth disabled. Keep ownership verification on, anonymous and private targets off, demo off and `PROBE_LOCAL=false`. Workers receive only their controller HTTPS origin in `LOADPARTY_API_URL`, registration secret and approved worker settings. Keep controller secrets and cloud credentials off workers.
4. On reviewed Linux hosts with the approved images already present, `bash deploy/gcp/startup.sh` selects the controller, `bash deploy/gcp/startup.sh probe` selects the worker. Use `bash deploy/gcp/startup.sh https` only for an explicitly approved edge with `LOADPARTY_DOMAIN` and preloaded immutable `CADDY_IMAGE`. GCP is a profile name. The scripts do not create or modify any provider resources. For a private-only network use the loopback host upstream through an existing protected HTTPS reverse proxy. The controller binds to 0.0.0.0 inside its dedicated bridge, mapped only to 127.0.0.1 on the host. Caddy uses app port 4310 on the bridge.
5. Check the exact worker registration, TLS hostname, authentication and owner denial paths. Verify direct external port 4310 is blocked. Require `/readyz` plus a completed controlled fixture with correct build, report, worker and visitor coverage. Keep the service on hold if a worker fails or evidence is stale. For an EU run, pass a trusted evidence file to `deploy/gcp/verify-eu50.sh` with `EXPECTED_BUILD`, `EXPECTED_RUN` and `EXPECTED_WORKER`. The evaluator checks the supplied fields only. Independently attest evidence provenance and freshness.

## Fleet management is suspended

Cloud creation, start/stop and deletion are unavailable. Existing instances, addresses, disks and grants remain the operator's responsibility. Reconcile all projects and pages against authoritative provider billing and inventory. Escalate every unmatched resource. Before re-enabling automation require approved scoped identities, a durable creation journal, budget enforcement, an independent expiry reaper, failure compensation and verified cleanup of only the named batch.

```sh
node infra/gcp-crowd.mjs up --dry-run --project sandbox --batch trial --count 2
node infra/gcp-crowd.mjs status --project sandbox --batch trial --inventory protected-snapshot.json
```

Use the equivalent vultr-crowd.mjs entry for Vultr. The input file contains a manifest with provider, project, owner, batch, expiresAt, maximumCostCents, currency and unique resource IDs in resources. Pages contain provider, project, cursor, next and resources with id, owner and batch. First cursor and last next are null. A disconnected page chain fails. Inventory results distinguish residual, untracked and conflicting IDs. Confirmations are rejected. No preview contacts a provider.

## Backup and recovery

1. Use one database writer. Schedule the image's backup command on the controller, with its live data volume and a private writable backups directory. For the private Compose profile use `docker compose -f deploy/private/docker-compose.private.yml run --rm backup`. Use the same Compose project and file as the running controller. Monitor exit codes, available space and backups.jsonl. Legacy inline bucket uploads fail after local verification. Retain the SHA-256 manifest independently in an immutable trusted store.
2. Use a separate identity with read-only local access and a mounted, encrypted off-host destination. Check the mount's actual host and policy independently. Run `node deploy/private/mirror.mjs LOCAL_BACKUPS REMOTE_MOUNT` after backup and retry on outage. A distinct filesystem alone does not establish off-host storage. Alert externally on any error, missing daily schedule or latest remote verification older than 26 hours. Test disconnection, recovery and remote retention.
3. Stop writers, record the exact original volume and image and preserve them untouched. Select a verified older snapshot from the independent store. Check its digest against the trusted record. Run `node deploy/private/restore.mjs SNAPSHOT EXPECTED_SHA256 NEW_DIRECTORY OWNER_EMAIL KNOWN_RUN_ID`. A new directory is mandatory. A failed stage is never promoted.
4. Mount only the verified candidate into a new isolated instance with outbound work and workers blocked. Validate schema compatibility, owner login, known reports and row counts. Measure elapsed recovery time and lost work against approved objectives. Switch to the fresh volume only after acceptance. Roll back by stopping the candidate and reattaching the unchanged original to its matching previous image. Keep the original until the rollback rehearsal is complete.

## Soak and workload evidence

Use an operator-approved, bounded schedule, fresh private state directory and dedicated short-lived credentials. The protected configuration disables the demo. Use an authorised verified fixture in target mode only after isolation is established. Limit who can read SOAK_ENV_FILE. Arrange independent monitoring for a missing heartbeat. Keep restart disabled. The monitor polls `/api/health` during work. Before new work, `/readyz` must confirm spare capacity. Review JSONL, health checks, alerts and slot counts. Run `node deploy/private/soak-accept.mjs PATH_TO_SOAK_SUMMARY_JSON` independently. Any failed run, missed slot, interrupted window, delivery failure or restart blocks acceptance. A pipeline test alone cannot establish target performance.

`pnpm run test:load` is a loopback smoke test. For a controlled independent receiver preserve raw evidence per build. Evaluate it separately with `node scripts/load-evidence.mjs MODE FILE`. Each file contains build, runId and observations for visitors 0–39 with matching runId, visitor, success and attempt. Mode `exact` requires one successful first attempt per ID. Mode `sustained` additionally requires startMs and endMs demonstrating at least five seconds of simultaneous overlap and minimumHeadroomPercent of at least 20. Mode `public-ip` requires 40 distinct externally confirmed public IPv4 sources in receiverAddress with publicRouteConfirmed. These are acceptance criteria for supplied evidence. Validate the receiver, routing, clocks and capacity telemetry separately before making any claim.
