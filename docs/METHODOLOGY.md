# LoadParty measurement policy 2.0

A run is a synthetic observation of an authorised page. The verdict applies to the recorded attempts and workload. A single result cannot certify future capacity, audience geography, real-user experience or the cause of an outage.

## Measurement boundaries

The worker requires an explicit local loopback fixture or a separately isolated worker with operator attestation and public-address checks. The attestation flag is an operator assertion. Independent evidence of a sandboxed process, restricted network paths, resource limits and isolation from credentials is required before enabling external work. A software flag cannot supply that evidence.

Browser and replay requests identify themselves with LoadPartyBot and the public X-LoadParty-Run reference. Neither is proof of authorisation. Only same-origin HTTP(S) GET requests within the accepted scheme, host and port are in scope. Service workers and web sockets are blocked. The browser checks initial requests and redirect destinations. The replay engine stops at redirects, skips query-bearing assets, and omits interactive behaviour. Each replay iteration attempts at most one main document and 99 approved GET assets, serially, no earlier than the captured offsets. No assets follow a failed main document. Omitted resources can change layout and functionality. This makes the test unsuitable for predicting pages dependent on other origins or write operations.

## Visitors, attempts and time

The accepted profile defines separate browser and replay counts. A visitor is a logical worker. An attempt is a single navigation in a fresh browser context. A successful retry preserves its earlier failure. Request and page rates count attempts. The coverage ledger additionally reports logical sessions, first-try and eventual successes, and browser and replay workers started and completed. Completion means an observed outcome, including a failure. Browser attempts with no request outcome cannot establish delivery. Distinct addresses used for browser attempts are counted only when syntactically valid. An echo confirms a network observation at the echo service. Loopback observations apply only to local traffic. Confirm effective source addresses and identification using target logs.

Setup, capture and browser launch precede the measurement epoch. Setup is limited to 60 seconds or the remaining time before the planned workload must start. A shortened measurement window is rejected. Workers start across the planned ramp and stop accepting new iterations at the end of the hold. Existing work drains subject to the deadline. The legacy down setting is deadline headroom. There is no controlled ramp-down. A one-attempt profile may end earlier.

Time buckets use actual start time and elapsed seconds. Per-worker active samples include browser attempts plus replay iterations. In-flight requests are a separate gauge. Sampled peaks can miss sub-second events. Unconfirmed synchronisation or recorded cross-probe start spread over 250 ms prevents a conclusive multi-worker report. A common start instruction cannot itself prove clock accuracy. The report does not reconstruct missing data. Compare worker clock traces before relying on a combined curve.

The early cohort comprises the earliest first attempts across probes, ordered by observation time then visitor index, up to the configured cohort size. Later attempts form the comparison group. Retries are excluded from this split. The JSON includes device and region strata. Fresh contexts and routing affect caching. Unknown cache headers remain unknown. No cache purge or repeat-visit control is implied.

## Metrics

| Field | Observation |
|---|---|
| Browser TTFB | Wall time from initiating the navigation to receipt of the final document response headers, including browser overhead and redirects. Recorded before settle, scrolling and dwell. This is the headline and CI timing basis. |
| Replay TTFB | Single HTTP request through receipt of response headers. A separate count-preserving histogram uses 1 ms buckets up to 1,000 ms and approximately 1% upper bounds above that, plus rounding to the next millisecond. Bounded exemplars are diagnostic only. |
| Latency change | Pooled browser timings in active seconds at or below 35% of peak, with a minimum low cutoff of one, versus seconds at or above 70%. The renderer consumes the same pooled statistics as the verdict. The cohorts may overlap at very low concurrency. |
| Request failures | Approved response outcomes at HTTP 400 or above and network failures, plus unsupported replay redirects. Out-of-scope requests and intentional cancellations are excluded. Terminal browser outcomes are deduplicated by request object. Onset uses observed event timestamps. Missing onset remains unknown. |
| Progress | Worker windows contain actual request, error and browser timing samples. Rolling samples differ from whole-run distributions. Browser and replay rates use approved outcomes. |
| LCP | Separate device distributions. Strict mobile reporting requires successful device emulation, CPU slowdown and network setup, and at least two valid LCP samples. Failed controls are disclosed. Painted area and matched encoded resource bytes are independent fields. |
| CLS | Maximum sum of unexpected layout shifts in a burst with consecutive gaps under one second and duration under five seconds. |
| Blocking time | Sum of the portion of each observed long task beyond 50 ms, from navigation to collection. This is a lab observation-window proxy. |
| Page weight | Resource totals span all attempts. Device medians use attempts with known resource sizes. Missing encoded and transfer sizes are flagged. The third-party category covers all resource types. |

Percentiles use finite samples and nearest rank, with index ceil(q × count) minus one. Missing samples yield no distribution. P95 and p99 on small samples are highly sensitive to individual observations. Repeat under the same conditions before comparing versions. Confirm hypotheses against application, worker and network traces.

## Verdict precedence

The executable limits are in [policy.ts](../src/core/policy.ts) and [diagnoses.ts](../src/core/diagnoses.ts). [Policy fixtures](../tests/unit/core-v2.test.ts) exercise boundaries and missing observations.

1. Inconclusive applies to incomplete coverage, duplicate attempts or jobs, missing requested regions, unconfirmed cross-worker synchronisation, aborted or failed runs, missing usable data, or main-document denial or confirmed challenges in at least 20% of five or more attempts. HTTP 429 indicates throttling. Console text alone cannot establish blocking.
2. Fail applies if any eligible check fails. All endpoints are evaluated before presentation. The endpoint key includes the HTTP method, origin and path. Query strings and fragments are excluded.
3. Pass with caveats applies when any warning remains. Otherwise the verdict is pass. Informational checks carry no verdict weight. A required budget without sufficient samples must be rejected independently.

| Signal | Warning | Failure |
|---|---|---|
| Main-document availability | Below 99% | Below 95% |
| Request failure rate | Above 1% | Above 5% |
| Browser TTFB p95 | Above 1,200 ms | Above 2,500 ms |
| Mobile LCP p75, at least two qualified samples | Above 2,500 ms | Above 4,000 ms |
| Desktop LCP p75 | Above 2,000 ms | — |
| CLS p75 | Above 0.10 | — |
| Any endpoint with at least ten attempts | At least 25% failed | At least 80% failed and at least five failures |
| Peak to low latency ratio | At least 2.5× | — |
| Early versus later, two or more attempts per group | Early p95 above both 900 ms and 1.5× later p95 | — |
| Uncaught JavaScript errors | At least three | — |
| Scope or recording omissions | Any | — |

The sample report is generated by the production reducer from a dated synthetic trace. Historical reports retain their original semantics. Version 1 lacks the evidence needed to infer version 2 workload coverage.
