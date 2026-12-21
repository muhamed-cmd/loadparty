# Security & abuse policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Email `security@loadparty.dev` (or use GitHub's private vulnerability reporting on the repository) with:

- A description and impact
- Steps to reproduce (a proof of concept if possible)
- Affected version/commit and configuration

We aim to acknowledge within 48 hours and ship a fix or mitigation within 7 days for high-severity issues. We'll credit reporters unless you prefer otherwise.

## In scope

- Hosted control plane (`/api/*`, auth, domains, runs, probes)
- Verification/authorization bypass (running a test against a domain you do not control)
- SSRF (private/metadata targets, redirects, DNS rebinding)
- Probe job-token / probe-credential forgery
- Stored XSS in reports, dashboard, or share pages
- Leaking other users' runs, tokens, domains, or report contents
- Abuse of the hosted demo or Crowd fleet (quota bypass, resource exhaustion)

## Out of scope

- Self-hosted instances configured with `ALLOW_PRIVATE_TARGETS=true` and `DEV_AUTH=true`: these are explicitly development/demo settings.
- Load-testing a site you do not own. See the abuse policy below.
- Denial of service against LoadParty itself without a meaningful bypass (rate limits are expected).

## Abuse policy

LoadParty exists for founders to test **their own** sites before launch. It must not become a DDoS/stresser.

- Hosted runs require domain ownership verification (DNS TXT, meta tag, or `/.well-known/loadparty.txt`) re-checked at dispatch. Unverified preview hosts get a 5-visitor, 1-region, 30-second sandbox.
- Hard limits: visitor caps by plan, ramp-up by default, one active test per domain, global concurrency limits, auto-abort on error/timeout spikes, SSRF guard, identifiable bot UA and `X-LoadParty-Run` header.
- Report abuse to `abuse@loadparty.dev` with the target URL, approximate time, and evidence. We will suspend accounts, block targets, and preserve logs.
- Self-hosters are responsible for their deployment. Do not remove verification and caps on a public instance.

We do not attempt to evade WAFs or bot protection. If a target blocks the test, the report says so; allowlist `LoadPartyBot` and `X-LoadParty-Run` if you want the measurement.

## Supported versions

Security fixes land on `main` and the latest minor release. This project is pre-1.0; always run the latest release.
