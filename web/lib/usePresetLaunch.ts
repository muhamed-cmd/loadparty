import { useCallback, useEffect, useRef, useState } from 'react';
import type { QuickPresetName } from '@core/types';
import { api, ApiError, isWarming } from './api';

/** Give up waiting for an on-demand probe after this long (boot + image sync worst case). */
export const PRESET_MAX_WAIT_MS = 6 * 60_000;

/** Server errors that mean "the probe is still coming online" rather than a real failure. */
const TRANSIENT_CODES = new Set(['PRESET_REGION_OFFLINE', 'CAPACITY', 'RATE_LIMITED', 'BUSY', 'network']);

export type PresetPhase = 'idle' | 'warming' | 'starting';

export interface PresetLaunchState {
  phase: PresetPhase;
  message: string | null;
  elapsedSeconds: number;
  error: string | null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

/**
 * One-click preset launcher. Keeps calling POST /api/quick-test while the server says the
 * on-demand probe is warming (202) and returns the run id once the run is created.
 */
export function usePresetLaunch() {
  const [state, setState] = useState<PresetLaunchState>({
    phase: 'idle',
    message: null,
    elapsedSeconds: 0,
    error: null,
  });
  const ctrl = useRef<AbortController | null>(null);
  const startedAt = useRef(0);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTicker = () => {
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
  };

  useEffect(
    () => () => {
      ctrl.current?.abort();
      stopTicker();
    },
    [],
  );

  const cancel = useCallback(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    stopTicker();
    setState({ phase: 'idle', message: null, elapsedSeconds: 0, error: null });
  }, []);

  const launch = useCallback(async (url: string, preset: QuickPresetName): Promise<string | null> => {
    ctrl.current?.abort();
    const ac = new AbortController();
    ctrl.current = ac;
    startedAt.current = Date.now();
    stopTicker();
    ticker.current = setInterval(() => {
      setState((s) => ({ ...s, elapsedSeconds: Math.round((Date.now() - startedAt.current) / 1000) }));
    }, 1000);
    setState({ phase: 'starting', message: 'Starting…', elapsedSeconds: 0, error: null });

    try {
      for (;;) {
        if (Date.now() - startedAt.current > PRESET_MAX_WAIT_MS) {
          throw new ApiError(504, 'WARMUP_TIMEOUT', 'The EU probe did not come online in time. Please try again.');
        }
        let waitSeconds = 3;
        try {
          const res = await api.quickTest(url, preset);
          if (ac.signal.aborted) return null;
          if (!isWarming(res)) {
            stopTicker();
            setState({ phase: 'idle', message: null, elapsedSeconds: 0, error: null });
            return res.run.id;
          }
          waitSeconds = res.retryAfterSeconds;
          setState((s) => ({ ...s, phase: 'warming', message: res.message }));
        } catch (err) {
          if (!(err instanceof ApiError) || !TRANSIENT_CODES.has(err.code)) throw err;
          const details = err.details as { retryAfterSeconds?: number } | undefined;
          waitSeconds = details?.retryAfterSeconds ?? 4;
          setState((s) => ({ ...s, phase: 'warming', message: err.message }));
        }
        await sleep(Math.min(15, Math.max(2, waitSeconds)) * 1000, ac.signal);
      }
    } catch (err) {
      stopTicker();
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      if (err instanceof ApiError && err.code === 'aborted') return null;
      const msg = err instanceof Error ? err.message : 'Could not start the test.';
      setState({ phase: 'idle', message: null, elapsedSeconds: 0, error: msg });
      return null;
    } finally {
      if (ctrl.current === ac) ctrl.current = null;
    }
  }, []);

  const clearError = useCallback(() => setState((s) => (s.error ? { ...s, error: null } : s)), []);

  return { ...state, busy: state.phase !== 'idle', launch, cancel, clearError };
}
