/**
 * Shared run state: active concurrency, cumulative counters, per-second time
 * buckets, rolling windows for the 1Hz progress callback and auto-abort, and
 * the abort flag itself. One instance is shared across the browser loop,
 * protocol loop and the ticker (all on the single JS thread).
 */
import type { BrowserContext } from 'playwright';
import type { AbortPolicy, TimeBucket } from '../core/types.js';
import { p95 } from './support.js';

export type { TimeBucket };

export interface ProgressSample {
  windowRequests: number;
  windowErrors: number;
  windowTtfb: number[];
  t: number;
  active: number;
  rps: number;
  p95TtfbMs: number | null;
  errorRate: number;
  sessions: number;
  requests: number;
  screenshots?: { desktop?: string; mobile?: string };
}

interface WindowEvent {
  ts: number;
  err: boolean;
}
interface WindowTtfb {
  ts: number;
  ms: number;
}

export class RunState {
  t0: number;
  private readonly cancellation = new AbortController();
  get signal(): AbortSignal { return this.cancellation.signal; }
  replayActive = 0;
  inFlight = 0;
  omitted = 0;
  readonly deadlineAt: number;
  active = 0;
  browserSessions = 0;
  totalRequests = 0;
  totalErrors = 0;
  aborted = false;
  abortReason = '';
  buckets: TimeBucket[] = [];
  liveScreenshots: { desktop?: string; mobile?: string } = {};
  private pendingScreenshots: { desktop?: string; mobile?: string } | null = null;

  /** Live browser contexts, closed on abort to unblock in-flight sessions. */
  readonly activeContexts = new Set<BrowserContext>();
  /** Optional hook to close the shared browser on abort. */
  onForceAbort?: () => void;

  private readonly abortListeners = new Set<() => void>();
  private windowReq: WindowEvent[] = [];
  private windowTtfb: WindowTtfb[] = [];
  private lastSampleAt: number;
  private sinceReq = 0;
  private sinceErr = 0;
  private sinceTtfb: number[] = [];

  constructor(t0: number, deadlineAt: number) {
    this.t0 = t0;
    this.deadlineAt = deadlineAt;
    this.lastSampleAt = Date.now();
  }

  setScreenshot(device: 'desktop' | 'mobile', dataUrl: string): void {
    this.liveScreenshots[device] = dataUrl;
    if (!this.pendingScreenshots) this.pendingScreenshots = {};
    this.pendingScreenshots[device] = dataUrl;
  }

  startMeasurement(epoch: number): void {
    this.t0 = epoch;
    this.lastSampleAt = epoch;
  }

  beginSession(): void {
    this.active++;
  }

  endSession(): void {
    if (this.active > 0) this.active--;
  }

  /** Abort-aware sleep so dwell and think timers wake immediately on abort. */
  sleep(ms: number): Promise<void> {
    if (this.aborted || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        this.abortListeners.delete(onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        this.abortListeners.delete(onAbort);
        resolve();
      }, ms);
      this.abortListeners.add(onAbort);
    });
  }

  sleepUntil(ts: number): Promise<void> {
    return this.sleep(Math.max(0, ts - Date.now()));
  }

  /** Record a single request outcome (error or success). */
  recordRequest(err: boolean): void {
    this.totalRequests++;
    this.sinceReq++;
    if (err) {
      this.totalErrors++;
      this.sinceErr++;
    }
    this.windowReq.push({ ts: Date.now(), err });
  }

  /** Record an HTML document TTFB sample (browser main doc or protocol HTML). */
  recordHtmlTtfb(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.sinceTtfb.push(ms);
    this.windowTtfb.push({ ts: Date.now(), ms });
  }

  /** Snapshot current progress without mutating per-tick accumulators. */
  progress(now: number, policy: AbortPolicy): ProgressSample {
    const t = Math.max(0, Math.floor((now - this.t0) / 1000));
    const winMs = policy.windowSeconds * 1000;
    this.prune(now, winMs + 5000);
    const reqs = this.windowReq.filter((e) => now - e.ts <= winMs);
    const ttfb = this.windowTtfb.filter((e) => now - e.ts <= winMs).map((e) => e.ms);
    const errs = reqs.reduce((a, e) => a + (e.err ? 1 : 0), 0);
    const dtMs = now - this.lastSampleAt;
    let rps: number;
    if (dtMs >= 500) {
      rps = this.sinceReq / (dtMs / 1000);
    } else {
      const recentWinMs = Math.max(1000, Math.min(3000, Math.max(1000, now - this.t0)));
      const recentCount = this.windowReq.filter((e) => now - e.ts <= recentWinMs).length;
      rps = recentCount / (recentWinMs / 1000);
    }
    const shots = this.pendingScreenshots;
    this.pendingScreenshots = null;
    return {
      t,
      windowRequests:reqs.length, windowErrors:errs, windowTtfb:ttfb,
      active: this.active + this.replayActive,
      rps,
      p95TtfbMs: p95(ttfb),
      errorRate: reqs.length ? errs / reqs.length : 0,
      sessions: this.browserSessions,
      requests: this.totalRequests,
      ...(shots ? { screenshots: shots } : {}),
    };
  }

  /** Flush a one-second bucket and reset the per-tick accumulators. */
  sample(now: number): TimeBucket {
    const t = Math.max(0, Math.floor((now - this.t0) / 1000));
    const bucket: TimeBucket = {
      t,
      active: this.active + this.replayActive,
      browserActive: this.active, replayActive: this.replayActive, inFlight: this.inFlight,
      requests: this.sinceReq,
      errors: this.sinceErr,
      ttfb: [...this.sinceTtfb],
    };
    this.sinceReq = 0;
    this.sinceErr = 0;
    this.sinceTtfb = [];
    this.lastSampleAt = now;
    return bucket;
  }

  /** Evaluate the auto-abort policy against the rolling windows. */
  evaluateAbort(now: number, policy: AbortPolicy): string | null {
    const winMs = policy.windowSeconds * 1000;
    const reqs = this.windowReq.filter((e) => now - e.ts <= winMs);
    const ttfb = this.windowTtfb.filter((e) => now - e.ts <= winMs).map((e) => e.ms);
    const errs = reqs.reduce((a, e) => a + (e.err ? 1 : 0), 0);
    if (reqs.length >= 20 && errs / reqs.length > policy.errorRate) {
      return `auto-abort: error rate ${((errs / reqs.length) * 100).toFixed(1)}% over ${reqs.length} requests (limit ${Math.round(policy.errorRate * 100)}%)`;
    }
    if (ttfb.length >= 10) {
      const p = p95(ttfb);
      if (p != null && p > policy.p95TtfbMs) {
        return `auto-abort: p95 HTML TTFB ${Math.round(p)}ms over ${ttfb.length} samples (limit ${policy.p95TtfbMs}ms)`;
      }
    }
    return null;
  }

  abort(reason: string): void {
    if (this.aborted) return;
    this.aborted = true;
    this.cancellation.abort();
    this.abortReason = reason;
    for (const fn of [...this.abortListeners]) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    this.abortListeners.clear();
    // Unblock in-flight sessions promptly.
    for (const ctx of [...this.activeContexts]) {
      void ctx.close().catch(() => undefined);
    }
    this.activeContexts.clear();
    try {
      this.onForceAbort?.();
    } catch {
      /* ignore */
    }
  }

  private prune(now: number, keepMs: number): void {
    this.windowReq = this.windowReq.filter((e) => now - e.ts <= keepMs);
    this.windowTtfb = this.windowTtfb.filter((e) => now - e.ts <= keepMs);
  }
}
