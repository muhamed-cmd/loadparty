# LoadParty release verification

**Decision on 26/12/2026 — HOLD.** Use the accompanying re-audit and logs for the current candidate. Earlier screenshots and readiness claims are historical. The local run could not start a TCP listener, complete browser launch, build a fresh dependency tree from the registry or connect to a container runtime. The real provider, remote worker and payment paths were not exercised.

## Repeat the review

Use an isolated, newly provisioned test environment, a fresh database and the pinned tools. Keep the candidate tarball and every result for this release together. The release reviewer reads evidence only. It never schedules a delivery, executes a workload or deploys.

1. Run the commands in README. Preserve Vitest results as all.json using the JSON reporter. Record the separate Node delivery suite as ops.log. Use the same versioned source and environment for every check.
2. Run scripts/collect-release.sh in an isolated checkout with a new output directory. Its commands generate local logs and return a non-zero exit on missing evidence. The collector does not install dependencies, access a cloud account, create a payment or start a seven-day trial. It does exercise the local-only E2E fixtures. Supply fresh-install proof in the review environment only after an independent frozen install succeeded.
3. For each hosted gate, retain a file named G01.evidence through G12.evidence with observations, timestamps and redacted logs. Evidence must relate to the exact candidate package. Never include API keys, real customer URL parameters or payment credentials.
4. Save observations.json with independently collected receiver data for the exact and sustained 40-visitor checks. Use scripts/load-evidence.mjs for the schema. Attach separate evidence of the EU 50 and 12 plus 188 profiles. Retain the independent region and address mapping. Use provider records to check costs.
5. Set LOADPARTY_BUILD_SHA256 to the SHA-256 of candidate.tgz and confirm the same version is running on the controller and workers. Collect soak-summary.json from a completed seven-day window, plus receipts from an independent monitor. Reconcile every time slot, alert, planned outage and VM-hour. A short synthetic fixture only tests the acceptance rules.
6. Have a reviewer verify each external result against the independent source. Only then record the build SHA-256 and per-gate reviewer, decision and evidence SHA-256 in review.json. The script checks bindings. It cannot authenticate reviewer identities or judge the contents of a file. Store originals in access-controlled, immutable storage.

```sh
node scripts/release-check.mjs /path/to/evidence
```

The reviewer reads verify.log and e2e.log as command name and exit code pairs. An external clean-install job must append a fresh result with its actual exit code. The local script leaves this missing when it cannot prove the clean install. It also checks the candidate package, recorded test results, and available independent measurements. It can recommend release review only. The production owner must independently approve deployment and rollback. This candidate supports test-mode billing only. Even a clean review cannot authorise live payments.

## Evidence required

| Gate | Decisive check |
|---|---|
| G01 Authorisation | Deny anonymous, stale and cross-account requests. Prove one approved intent creates one job and one debit. |
| G02 Isolation | Verify the sandbox, identifiers, private-network denial and an excluded second origin at the receiver. |
| G03 Cancellation | Stop every sibling and show the final receiver timestamp within the agreed deadline. |
| G04 Recovery | Interrupt a worker and controller, replace the worker and retry an upload. Produce one immutable report. |
| G05 Measurement | Fail incomplete work and independently reconcile totals, percentiles and verdicts across outputs. |
| G06 Workload | Independently measure sustained 40 visitors, exact EU 50 and hybrid delivery. |
| G07 Geography | Reconcile source addresses with receiver and infrastructure records. |
| G08 Privacy | Repeat sharing, revocation, deletion, expiry and offline restore with two users. |
| G09 Compatibility | Clean dependency installation, package, browser, mobile, Action, container and end-to-end paths. Require zero skips. |
| G10 Operations | Simulate partial failure, restore off-host data and time rollback to a compatible digest. Reconcile provider charges. |
| G11 Commercial | Complete test checkout, failure, cancellation, refund, retry, entitlement and accounting checks with the payment provider. |
| G12 Soak | Reconcile seven real days of independent observations. |

## Rollback

Close admission and sharing. Confirm worker termination and reconcile outstanding allowances and VM activity. Preserve incident evidence and the current database. Roll back to the last compatible image using the staged recovery process in docs/OPERATIONS.md. Never switch to a stale snapshot until deletions, authorisations, credits and privacy restrictions have been reconciled. Recheck liveness, isolated execution, billing and a known private report before reopening.
