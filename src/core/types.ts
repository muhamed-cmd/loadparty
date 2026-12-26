/**
 * Shared contracts between the control plane, probe engine, CLI, report renderer and web UI.
 * Keep this file dependency-light: it is imported everywhere.
 */

export type PlanName = 'free' | 'pro' | 'agency';
export type ProfileName = 'launch' | 'scale' | 'crowd';
export type TestMode = 'browser' | 'hybrid' | 'http' | 'crowd';
export type IpMode = 'auto' | 'probe' | 'ipv6' | 'crowd' | 'byop';
export type IpModeUsed = 'probe' | 'ipv6' | 'crowd' | 'byop';
export type DeviceClass = 'desktop' | 'mobile';
export type Cohort = 'cold' | 'warm';
export type RunStatus = 'queued' | 'running' | 'aggregating' | 'completed' | 'failed' | 'aborted';
export type Verdict = 'pass' | 'caveats' | 'fail' | 'inconclusive';
export type Severity = 'high' | 'medium' | 'low';
export type Visibility = 'private' | 'public';

export interface AbortPolicy {
  /** Abort when the rolling request error rate exceeds this fraction (0..1). */
  errorRate: number;
  /** Abort when rolling p95 TTFB exceeds this in ms. */
  p95TtfbMs: number;
  /** Rolling window in seconds. */
  windowSeconds: number;
}

export interface ResolvedProfile {
  name: ProfileName;
  mode: TestMode;
  /** Target number shown to the user (browser + protocol visitors). */
  visitors: number;
  browserVisitors: number;
  protocolVisitors: number;
  rampSeconds: number;
  holdSeconds: number;
  downSeconds: number;
  mobileShare: number;
  coldCohort: number;
  dwellSeconds: number;
  thinkMinSeconds: number;
  thinkMaxSeconds: number;
  ipMode: IpMode;
  abort: AbortPolicy;
  /** Max duration for a single browser session (navigation + dwell + interactions). */
  sessionTimeoutMs: number;
  /**
   * When set, each browser visitor runs at most this many sessions (e.g. 1 = exactly one page view per
   * visitor, so a 50-visitor preset produces exactly 50 views). Unset = loop until the hold window ends.
   */
  maxSessionsPerVisitor?: number;
  /** Retry a session once when its main navigation fails with a transient network/timeout error. */
  retryTransient?: boolean;
}

export interface PlanLimits {
  name: PlanName;
  label: string;
  priceMonthly: number | null;
  priceLabel: string;
  maxVisitors: number;
  maxHoldSeconds: number;
  maxRampSeconds: number;
  maxRegions: number;
  maxTestsPerMonth: number;
  allowCrowd: boolean;
  allowScale: boolean;
  allowCustomIpMode: boolean;
  retentionDays: number;
  blurb: string;
}

export interface ProbeCapabilities {
  ipv4?: string;
  ipv6Prefix?: string;
  egressSources?: string[];
  maxBrowsers?: number;
  regions?: string[];
}

/** Job dispatched from the control plane to a probe. */
export interface JobSpec {
  jobId: string;
  runId: string;
  targetUrl: string;
  profile: ResolvedProfile;
  region: string;
  /** Global index of the first browser visitor assigned to this probe. */
  visitorStart: number;
  /** Number of real-browser visitors assigned to this probe. */
  visitors: number;
  /** Number of protocol (HTTP replay) visitors assigned to this probe. */
  protocolVisitors: number;
  /** How many of this probe's sessions belong to the cold cohort. */
  coldSessions: number;
  mobileShare: number;
  ipMode: IpMode;
  proxyUrls?: string[];
  /** URL the probe calls through each egress path to prove the source IP. */
  echoUrl: string;
  /** Optional per-job egress override (used for the built-in demo so loopback sources never affect real targets). */
  egressSources?: string[];
  /** Dev/local only: allow private & loopback targets. Never enable on public hosted. */
  allowPrivateTargets?: boolean;
  /** Allow public-to-public cross-site redirects (still 100% SSRF-guarded against private IPs). */
  allowCrossSiteRedirects?: boolean;
  /** Optional synchronized start (epoch ms). */
  startAt?: number;
  /** Hard deadline for the probe job (epoch ms). */
  deadlineAt: number;
  abortPolicy: AbortPolicy;
}

export interface SessionError {
  atMs?: number;
  endpoint?: string;
  active?: number;
  kind: 'http' | 'js' | 'network' | 'timeout' | 'console';
  status?: number;
  url?: string;
  message?: string;
}

export interface ResourceItem {
  url: string;
  type: string;
  status: number;
  ms: number;
  bytes: number;
}

export interface BrowserSession {
  mobileControls?: { device: boolean; cpu: boolean; network: boolean };
  omittedRequests?: number;
  challengeConfirmed?: boolean;
  id: string;
  visitorIndex: number;
  sessionIndex: number;
  device: DeviceClass;
  cohort: Cohort;
  region: string;
  /** Epoch ms when navigation started. */
  startedAt: number;
  /** Seconds since the probe's test start. */
  startedSecond: number;
  durationMs: number;
  /** True when the main HTML document loaded (status < 400, no fatal error). */
  ok: boolean;
  /** HTTP status of the main document, if any. */
  status: number | null;
  finalUrl?: string;
  error?: string;
  egressIp?: string;
  egressSource?: string;
  /** Browser persona used for this session (locale / timezone / platform). */
  persona?: { locale: string; timezoneId: string; platform: string; viewport: string };
  /** Number of navigation attempts (2 = the first attempt hit a transient error and was retried). */
  attempts?: number;
  metrics: {
    ttfbMs?: number;
    fcpMs?: number;
    lcpMs?: number;
    cls?: number;
    tbtMs?: number;
    longTasks?: number;
    domContentLoadedMs?: number;
    loadMs?: number;
    lcpSizeBytes?: number;
  };
  lcpElement?: { tag: string; url?: string; text?: string; sizeBytes?: number; paintedArea?: number };
  requests: {
    total: number;
    failed: number;
    bytes: number;
    unknownBytes?: number;
    byType: Record<string, { count: number; bytes: number }>;
    endpoints: Record<string, { requests: number; failed: number; statuses: Record<string, number> }>;
    thirdParties: { domain: string; count: number; bytes: number; timeMs: number }[];
    slowest: ResourceItem[];
  };
  errors: SessionError[];
  cache: { html?: string | null; headers?: Record<string, string> };
  screenshot?: boolean;
}

export interface ProtocolSummary {
  visitorIds?: number[];
  completedVisitorIds?: number[];
  htmlHistogram?: Record<string, number>;
  omittedRequests?: number;
  iterations: number;
  requests: number;
  failed: number;
  bytes: number;
  htmlTtfbSamples: number[];
  requestTtfbSamples: number[];
  statusCounts: Record<string, number>;
  errors: SessionError[];
  endpoints: Record<string, { requests: number; failed: number; statuses: Record<string, number> }>;
}

export interface TimeBucket {
  browserActive?: number;
  replayActive?: number;
  inFlight?: number;
  /** Seconds since test start. */
  t: number;
  active: number;
  requests: number;
  errors: number;
  ttfb: number[];
}

export interface EgressInfo {
  source: string;
  family: 'v4' | 'v6';
  verified: boolean;
  observedIp?: string;
  region: string;
  role: 'probe' | 'ipv6' | 'crowd' | 'byop';
}

/** Raw output uploaded by a probe for one job. */
export interface RawRunData {
  schemaVersion?: 2;
  browserVisitorsAssigned?: number;
  setupStartedAt?: number;
  omittedRequests?: number;
  synced?: boolean;
  jobId: string;
  probeId: string;
  probeName?: string;
  region: string;
  startedAt: number;
  finishedAt: number;
  aborted: boolean;
  abortReason?: string;
  ipModeRequested: IpMode;
  ipModeUsed: IpModeUsed;
  /** Visitors assigned to this probe by the scheduler (browser + protocol). */
  visitorsAssigned?: number;
  protocolVisitorsAssigned?: number;
  browserSessions: BrowserSession[];
  protocol: ProtocolSummary | null;
  timeSeries: TimeBucket[];
  egress: EgressInfo[];
  screenshots?: { desktop?: string; mobile?: string };
  target: { url: string; finalUrl?: string; host: string; addresses: string[]; hasIpv6: boolean };
  warnings: string[];
  errors: string[];
}

export interface ScenarioRequest {
  url: string;
  method: string;
  resourceType: string;
  headers: Record<string, string>;
  postData?: string;
  startOffsetMs: number;
}

export interface Scenario {
  targetUrl: string;
  recordedAt: string;
  durationMs: number;
  requests: ScenarioRequest[];
  htmlBytes?: number;
  note?: string;
  /** Chromium version that recorded the scenario (keeps replay UA consistent). */
  browserVersion?: string;
}

// ---------------------------------------------------------------------------
// Report (built by the control plane / CLI from RawRunData)
// ---------------------------------------------------------------------------

export interface Percentiles {
  p50: number;
  p75: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  mean: number;
  count: number;
}

export interface ReportTimePoint {
  browserActive?: number;
  replayActive?: number;
  inFlight?: number;
  samples?: number;
  t: number;
  active: number;
  rps: number;
  p95TtfbMs: number | null;
  errorRate: number;
}

export interface RegionReport {
  browserAssigned?: number;
  replayAssigned?: number;
  browserCompleted?: number;
  replayCompleted?: number;
  region: string;
  visitors: number;
  sessions: number;
  pageSuccessRate: number;
  p95TtfbMs: number | null;
  p75LcpMobileMs: number | null;
  p75LcpDesktopMs: number | null;
  p95Ttfb?: Percentiles | null;
  failedRequests: number;
  requests: number;
  requestFailureRate: number;
  ips: string[];
}

export interface DeviceReport {
  sessions: number;
  visitors: number;
  lcp: Percentiles | null;
  cls: Percentiles | null;
  tbt: Percentiles | null;
  ttfb: Percentiles | null;
  pageSuccessRate: number;
  requestFailureRate: number;
}

export interface CohortReport {
  strata?: { region:string;device:DeviceClass;sessions:number;p95Ms:number|null }[];
  sessions: number;
  ttfb: Percentiles | null;
  lcp: Percentiles | null;
  requestFailureRate: number;
}

export interface ErrorBreakdownItem {
  label: string;
  status?: number;
  count: number;
  detail?: string;
}

export interface EndpointReport {
  affectedRegions?: string[];
  affectedBrowserVisitors?: number;
  endpoint: string;
  requests: number;
  failures: number;
  failureRate: number;
  statuses: Record<string, number>;
}

export interface Finding {
  id: string;
  severity: Severity;
  category: 'availability' | 'api' | 'frontend' | 'caching' | 'capacity' | 'region' | 'third-party' | 'blocked';
  title: string;
  body: string;
  evidence: string[];
  fix: string;
  prompt: string;
  expected?: string;
  effort?: string;
  owner?: string;
}

export interface CheckResult {
  name: string;
  status: 'pass' | 'warn' | 'fail' | 'info';
  value: string;
  detail?: string;
}

export interface EgressReportItem {
  ip: string;
  source?: string;
  family: 'v4' | 'v6';
  verified: boolean;
  regions: string[];
  role: 'probe' | 'ipv6' | 'crowd' | 'byop';
  sessions: number;
}

export interface Provenance {
  ipMode: IpMode;
  ipModeUsed: IpModeUsed;
  requestedVisitors: number;
  browserVisitors: number;
  protocolVisitors: number;
  uniqueIps: number;
  verifiedIps: number;
  ipFamilies: { v4: number; v6: number };
  ips: EgressReportItem[];
  regions: string[];
  mobileShare: number;
  coldCohort: number;
  throttling: string;
  cacheNote: string;
  notes: string[];
}

export interface ReportRunInfo {
  id: string;
  slug: string;
  url: string;
  host: string;
  label?: string;
  profile: ProfileName;
  mode: TestMode;
  verdict: Verdict;
  status: RunStatus;
  visibility: Visibility;
  sandbox: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  regionLabels: string[];
  aborted: boolean;
  abortReason?: string;
  isDemo?: boolean;
}

export interface ReportSummary {
  coverage?: {
    complete: boolean;
    reasons: string[];
    browserAssigned: number;
    replayAssigned: number;
    browserStarted: number;
    browserCompleted: number;
    replayStarted: number;
    replayCompleted: number;
    attempts: number;
    firstTrySuccesses: number;
    eventualSuccesses: number;
    logicalSessions: number;
    omittedRequests: number;
  };
  lowP95?: number | null;
  peakP95?: number | null;
  browserPeak?: number;
  replayPeak?: number;
  visitorsRequested: number;
  protocolIterations: number;
  protocolRequests: number;
  browserVisitors: number;
  protocolVisitors: number;
  sessions: number;
  pageSuccessRate: number;
  cleanSessions: number;
  requests: number;
  failedRequests: number;
  requestFailureRate: number;
  jsErrors: number;
  ttfb: Percentiles | null;
  protocolTtfb: Percentiles | null;
  lcpDesktop: Percentiles | null;
  lcpMobile: Percentiles | null;
  lcpAll: Percentiles | null;
  clsAll: Percentiles | null;
  clsDesktop: Percentiles | null;
  clsMobile: Percentiles | null;
  tbtDesktop: Percentiles | null;
  tbtMobile: Percentiles | null;
  bytesMedian: number;
  bytesP95: number;
  requestsPerSession: number;
  uniqueIps: number;
  verifiedIps: number;
  coldP95TtfbMs: number | null;
  warmP95TtfbMs: number | null;
  peakActive: number;
  concurrencyRise: number | null;
}

export interface ErrorReport {
  failedRequests: number;
  jsErrors: number;
  breakdown: ErrorBreakdownItem[];
  endpoints: EndpointReport[];
  jsSamples: { message: string; url?: string; count: number }[];
}

export interface ResourcesReport {
  mobileLcpElements?: { label: string; count: number; bytes?: number; tag?: string }[];
  byDevice?: Record<DeviceClass, { bytesMedian: number | null; mediansByType: Record<string, number | null> }>;
  unknownSizes?: number;
  byType: { type: string; count: number; bytes: number }[];
  thirdParties: { domain: string; count: number; bytes: number; timeMs: number }[];
  slowest: ResourceItem[];
  lcpElements: { label: string; count: number; bytes?: number; tag?: string }[];
  cacheStatuses: { label: string; count: number }[];
  pageWeightLabel: string;
}

export interface MethodReport {
  toolVersion: string;
  profileName: ProfileName;
  rampSeconds: number;
  holdSeconds: number;
  downSeconds: number;
  startedAt: string;
  finishedAt: string;
  totalDurationMs: number;
  abortReason?: string;
  targetUrl: string;
  targetAddresses: string[];
  hasIpv6: boolean;
  probeRegions: string[];
  notes: string[];
}

export interface RunReport {
  version: string;
  generatedAt: string;
  run: ReportRunInfo;
  summary: ReportSummary;
  timeSeries: ReportTimePoint[];
  regions: RegionReport[];
  devices: { desktop: DeviceReport; mobile: DeviceReport };
  cohorts: { cold: CohortReport; warm: CohortReport };
  errors: ErrorReport;
  resources: ResourcesReport;
  findings: Finding[];
  checks: CheckResult[];
  provenance: Provenance;
  method: MethodReport;
  screenshots: { desktop?: string; mobile?: string };
  warnings: string[];
}

// ---------------------------------------------------------------------------
// API request/response types (shared with web UI)
// ---------------------------------------------------------------------------

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  plan: PlanName;
  createdAt: string;
  avatarUrl?: string;
  isDemo?: boolean;
}

export interface UsagePublic {
  testsThisMonth: number;
  testsLimit: number;
  activeRuns: number;
}

export interface MeResponse {
  user: UserPublic | null;
  usage?: UsagePublic;
  auth: { devAuth: boolean; github: boolean; privateMode?: boolean; devAuthCodeRequired?: boolean };
  brand: { name: string; tagline: string; version: string; repo: string };
}

export interface MetaResponse {
  brand: { name: string; tagline: string; description: string; version: string; repo: string; domain: string };
  regions: { region: string; probes: number; ipv4?: string }[];
  plans: PlanLimits[];
  defaults: {
    visitors: number;
    rampSeconds: number;
    holdSeconds: number;
    mobileShare: number;
    coldCohort: number;
  };
  auth: { devAuth: boolean; github: boolean; privateMode?: boolean; devAuthCodeRequired?: boolean };
  demo: { enabled: boolean; visitors: number; holdSeconds: number; url?: string };
  quickTest?: {
    region?: string;
    capacity?: number;
    enabled: boolean;
    requireDomainVerification: boolean;
    allowAnonymous: boolean;
    visitors: number;
    holdSeconds: number;
    rampSeconds: number;
    /** One-click presets (e.g. 50 EU visitors). */
    presets?: QuickPresetPublic[];
  };
  limits: { maxVisitorsGlobal: number; maxBodyBytes: number };
}

export type QuickPresetName = 'eu50';

export type FleetState = 'none' | 'unknown' | 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface QuickPresetPublic {
  rampSeconds?:number; holdSeconds?:number;
  name: QuickPresetName;
  label: string;
  region: string;
  visitors: number;
  /** True when the button can be clicked (probe online, or an on-demand fleet can be started). */
  available: boolean;
  /** True when a probe in the region is online right now with enough capacity (no warm-up needed). */
  ready: boolean;
  /** On-demand fleet state for the region ('none' when no on-demand VM is configured). */
  fleet: FleetState;
  /** Typical warm-up time when the fleet is stopped. */
  warmupSeconds: number;
  reason?: string;
}

/** 202 response from POST /api/quick-test while an on-demand probe fleet is starting. */
export interface QuickTestWarmingResponse {
  status: 'warming';
  preset: QuickPresetName;
  fleet: FleetState;
  retryAfterSeconds: number;
  message: string;
}

export interface DomainPublic {
  id: string;
  hostname: string;
  origin: string;
  verified: boolean;
  verifiedAt?: string;
  method?: string;
  token: string;
  instructions: {
    dnsTxt: { name: string; value: string };
    metaTag: string;
    wellKnown: { path: string; content: string };
  };
  lastCheckedAt?: string;
}

export interface CreateDomainInput {
  hostname?: string;
  url?: string;
}

export interface CreateTestInput {
  url: string;
  profile?: ProfileName;
  visitors?: number;
  holdSeconds?: number;
  rampSeconds?: number;
  regions?: string[];
  ipMode?: IpMode;
  mobileShare?: number;
  visibility?: Visibility;
  label?: string;
  /** Optional proxy list for CLI/BYOP only; ignored by hosted API. */
  proxyUrls?: string[];
  /** Internal: set for demo runs. */
  demo?: boolean;
}

export interface TestRunPublic {
  deadlineAt?: string;
  id: string;
  slug: string;
  url: string;
  host: string;
  label?: string;
  profile: ProfileName;
  mode: TestMode;
  status: RunStatus;
  verdict?: Verdict;
  visibility: Visibility;
  isDemo: boolean;
  sandbox: boolean;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  progress?: RunProgress | null;
  reportUrl?: string;
  abortReason?: string;
  error?: string;
}

export interface RunProgress {
  windowRequests?: number;
  windowErrors?: number;
  windowTtfb?: number[];
  t: number;
  active: number;
  rps: number;
  p95TtfbMs: number | null;
  errorRate: number;
  sessions: number;
  requests: number;
  updatedAt: number;
  screenshots?: { desktop?: string; mobile?: string };
}

export interface RunDetailResponse {
  run: TestRunPublic;
  report?: RunReport;
  reportHtml?: string;
  progressHistory?: RunProgress[];
  jobs?: { probeId: string; region: string; status: string; visitors: number }[];
}

export interface CreateTestResponse {
  run: TestRunPublic;
}

export interface CreateProbeInput {
  name: string;
  region: string;
  ipv4?: string;
  ipv6Prefix?: string;
  egressSources?: string[];
  maxBrowsers?: number;
  version?: string;
}

export interface RegisterProbeResponse {
  probeId: string;
  secret: string;
  heartbeatSeconds: number;
}

export interface ClaimJobResponse {
  job: JobSpec | null;
}

export interface JobProgressPayload {
  windowRequests?: number;
  windowErrors?: number;
  windowTtfb?: number[];
  t: number;
  active: number;
  rps: number;
  p95TtfbMs: number | null;
  errorRate: number;
  sessions: number;
  requests: number;
  screenshots?: { desktop?: string; mobile?: string };
}

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}
