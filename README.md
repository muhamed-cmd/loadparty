# LoadParty 0.2.0

A self-hosted tool for authorised synthetic browser tests and diagnostic reports. This source is a **release candidate under review**. Keep public submissions, infrastructure provisioning and live payments off until the release record is complete.

## Try it locally

Use Node 24.24.0 and pnpm 11.9.0. In a clean checkout, use a dedicated development directory with no hosted credentials.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm run build
pnpm start
```

Open [the local dashboard](http://localhost:4310) and choose the built-in demo. The demo site is deliberately fragile. A reported failure on that fixture can be the correct result. Execution requires permission to listen on loopback and launch a sandboxed browser. The [illustrative report](public/sample-report.html) opens without a server and uses synthetic data.

For development, use pnpm dev. Development sign-in and local target exceptions are confined to loopback. Use a disposable database and explicitly configured credentials. Never forward a development listener to the internet.

## What this candidate supports

- Authenticated private runs against verified origins in an isolated configuration. No unverified external preview exception.
- The dashboard shows eligible quick-test and EU options. Links create drafts. Review and confirm before launch. The API and CLI expose additional profiles subject to the same plan and worker limits.
- A run needs evidence of the assigned workload before it can pass. Incomplete visits, missing replay records and unsynchronised workers can make the result inconclusive.
- Completed reports remain private unless an owner publishes an expiring summary. Shared summaries exclude screenshots, paths and diagnostics.
- The built-in checkout is test-mode only. No subscription or live transaction can be made from this build.
- The cloud lifecycle is manual. Customer traffic cannot automatically start or stop VMs.

## Before deployment

Read [operations](docs/OPERATIONS.md), [isolation and hosting](docs/HOSTING.md), [API and retention](docs/API.md), [measurement rules](docs/METHODOLOGY.md), [test payments](docs/BILLING.md) and [release verification](E2E-VERIFICATION.md).

Upgrade on a copy of the database. Drain active work first and reconcile saved jobs and quota. Migration expires legacy API tokens, invalidates earlier sessions and withdraws unbounded public sharing. Existing duplicate GitHub subjects block migration pending manual identity review. Historical documents in docs/design describe earlier proposals. Do not treat them as operational guidance.

## Verification

Run the offline checks first. Run the full suite on an isolated machine with a sandboxed browser and loopback sockets.

```sh
pnpm run typecheck
pnpm run test:delivery
pnpm run test
pnpm run build
pnpm run test:e2e
pnpm run test:integrations
pnpm run test:load
```

The tests use bundled fixtures. No local smoke test by itself proves public address diversity, an entire customer workload, billing settlement, or a seven-day production soak.

Licensed under [Apache 2.0](LICENSE).
