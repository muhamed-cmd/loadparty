# Contributing to LoadParty

Thanks for helping make launch-day testing available to everyone. Contributions of every size are welcome: bug reports, docs, report copy, error-explanation recipes, fixtures, provider modules, and core improvements.

## Quick start

Requirements: Node 22.5+ (24 recommended), pnpm 11+, Chromium for Playwright.

```bash
git clone https://github.com/muhamed-cmd/loadparty && cd loadparty
pnpm install
pnpm exec playwright install chromium
cp .env.example .env
pnpm run dev          # API on :4310 + Vite on :5173
# or a production build:
pnpm run build && pnpm start
```

Run a local test without an account:

```bash
pnpm cli test http://localhost:4310/demo-site/ --visitors 8 --hold 12 --i-own-this-site
```

## Before opening a PR

```bash
pnpm run typecheck
pnpm run test
pnpm run build
pnpm run test:e2e     # starts its own server + embedded probe; no external sites
```

- Keep changes focused; one problem per PR.
- Add or update tests for behavior changes. Engine/scheduler/verification changes need tests for caps, SSRF, and abort paths.
- Never load-test third-party sites in tests or demos. Use local fixtures or sites you own/are authorized to test.
- For UI changes, include a screenshot at 1280 and 390 widths.
- For new report findings, include the evidence, a concrete fix, and (if it makes sense) a copy-paste AI prompt.

## Where things live

| Path | What |
|---|---|
| `src/core/` | Shared types, profiles, stats, net-safety, report aggregation, diagnoses/verdicts |
| `src/engine/` | Playwright browser runner, egress proxy/IP allocation, protocol replay, abort logic |
| `src/probe/` | Probe daemon + one-shot worker |
| `src/server/` | Control plane: Hono API, SQLite, auth, verification, scheduler, demo site |
| `src/report/` | Server-rendered report HTML (shared by hosted reports and CLI) |
| `src/cli/` | `loadparty` CLI |
| `web/` | React dashboard + landing page |
| `public/demo/` | Built-in deliberately fragile demo target |
| `action/` | GitHub Action (triggers hosted tests; never generates load from runners) |
| `deploy/gcp/` | Google Cloud Compute Engine 24/7 1-week soak stack (`provision-gce.sh`, `startup.sh`, Compose) |
| `infra/` | Ephemeral 40-VM Crowd fleet helpers (`gcp-crowd.mjs` for GCE Spot VMs, `vultr-crowd.mjs`) |
| `tests/` | Unit, integration, engine, report, E2E |

## Safety rules for contributors

1. Only test sites you own or have written permission to test.
2. Keep ownership verification, caps, auto-abort, and SSRF guards intact.
3. No WAF-evasion or bot-detection bypass features.
4. Never bundle or resell residential proxies without written provider approval.
5. Do not make GitHub-hosted runners generate load; the Action triggers hosted/self-hosted probes.

## Commit style

Conventional-ish prefixes are appreciated (`feat:`, `fix:`, `docs:`, `test:`), but not required. Explain the why in the PR description.

## License

By contributing you agree your contributions are licensed under Apache-2.0.
