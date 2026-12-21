# Spikes

Validation harnesses for the design assumptions in [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md). None of these are production code; they exist to de-risk the build and produce real numbers for the README/launch content.

## `browser-memory.mjs` — local Playwright concurrency harness

**What it does:** serves a synthetic ~2 MB page (1.5 MB hero image, 8M-iteration JS loop, CSS, text) from `127.0.0.1`, launches `N` headless Chromium contexts through Playwright, waits 4 s, and reports elapsed time, per-page JS heap, system `vm_stat` delta, and LCP.

**Run:**
```bash
node spikes/browser-memory.mjs 10
node spikes/browser-memory.mjs 20
```
Requires Playwright + Chromium installed in the workspace (`pnpm install && pnpm exec playwright install chromium`).

**What we observed (macOS laptop, Playwright 1.63, headless Chromium, 2026-12-18):**

| Contexts | Time to load all + 4 s | Avg JS heap / page | Notes |
|---:|---:|---:|---|
| 10 | ~4.6 s | 1.27 MB | LCP ~140 ms (local server) |
| 20 | ~5.0 s | 1.20 MB | LCP ~224 ms; no crashes |

**Honest limitations:**
- This was a **local macOS** run on a light synthetic page, not a Linux cloud VM. JS heap is a **lower bound** only; Chromium process RSS dominates (research estimates **120–250 MB/page** → 40 contexts ≈ 5–10 GB).
- The sandbox blocked `ps`, so process RSS could not be measured; `vm_stat` deltas were too noisy to trust. `sw_vers`/cgroup metrics on a real Linux VM are required.
- A synthetic page with a small JS heap understates real Next.js/analytics-heavy sites.

**What this spike does prove:** the Playwright harness, local fixture, and concurrent context model work; 20 contexts start and settle in ~5 s on a laptop.

## `egress-proxy-demo.mjs` — per-context source-IP proof (local loopback)

**What it does:** runs a tiny HTTP/CONNECT forward proxy per visitor and points each Playwright `BrowserContext` at a different proxy (`browser.newContext({ proxy })`). The proxy binds its outbound socket to a chosen source address; the target echoes the source it sees. This is the exact mechanism proposed for distributing 30–40 unique IPv6 `/64` addresses across browser contexts on a cloud probe.

**Run:**
```bash
node spikes/egress-proxy-demo.mjs
```

**Observed (macOS, 2026-12-18):**
```json
{
  "mechanism": "Playwright per-context proxy -> local CONNECT/HTTP proxy -> bind(localAddress)",
  "echoPerVisitor": [
    { "visitor": 1, "expected": "127.0.0.1", "echo": "::ffff:127.0.0.1" },
    { "visitor": 2, "expected": "::1", "echo": "::1" }
  ],
  "targetObservedSources": ["::ffff:127.0.0.1", "::1"],
  "uniqueCount": 2,
  "ok": true
}
```

**What this proves:** per-context proxies are honored; each context can egress from a different bound source address; the target sees distinct sources. The same proxy implements a CONNECT tunnel for HTTPS.

**Limitations / next:** macOS does not alias `127.0.0.2` by default (Linux does), so this local run uses IPv4 + IPv6 loopback sources. The remaining cloud spike is binding **40 public IPv6 addresses from one routed `/64`** (Hetzner/Vultr/Oracle) and confirming the target/echo sees 40 distinct addresses — plus the same for an owned IPv4 `/27` or Crowd fleet. Do that on Linux before committing the IP UI copy.

## Next spikes (must run on cloud VMs; see [../docs/MVP-ROADMAP.md](../docs/MVP-ROADMAP.md))

1. **IPv6 `/64` egress** — one Hetzner/Vultr/Oracle VM; bind 40 addresses; hit IP echo + target matrix.
2. **Per-context egress proxy** — 40 Playwright contexts each bound to a distinct IPv6; verify all 40 via echo.
3. **Browser density** — 40 contexts on 16 GB vs 20 on 8 GB vs 8–10 on 4 GB; measure cgroup RSS/CPU and p95 TTFB.
4. **Crowd fleet** — 40 Vultr 2 GB VMs from snapshot, 1 browser each, 40/40 unique IPv4s, boot time, destroy time, actual bill.
5. **Replay fidelity** — browser recording vs 10 protocol replays on Next.js/Vite fixtures.
6. **Target matrix** — Vercel (IPv4-only), Netlify, Cloudflare Pages, Lovable demo, VPS; fallback labels and WAF-block verdict.

Record results in this folder and replace estimates in the docs with measured values.
