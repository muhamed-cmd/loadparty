import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, isWarming } from './api';
import type { Mode } from './review';

type Pending = { key: string; cancelling: boolean };
const storageKey = (userId: string) => 'lp.intent.' + userId;
function recover(userId: string): Pending | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null');
    return value && /^[a-f0-9-]{36}$/.test(value.key) ? value : null;
  } catch { return null; }
}

/** Only an explicit user action can POST. Refresh and retry reconcile the existing key. */
export function usePresetLaunch(userId: string, onRun: (id: string) => void) {
  const [pending, setPending] = useState<Pending | null>(() => recover(userId));
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const current = useRef(pending);
  const mounted = useRef(true);
  const notify = useRef(onRun);
  notify.current = onRun;
  const store = useCallback((value: Pending | null) => {
    const key = storageKey(userId);
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else if (recover(userId)?.key === current.current?.key) localStorage.removeItem(key);
    current.current = value;
    setPending(value);
  }, [userId]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const reconcile = async () => {
      if (stopped || current.current !== pending) return;
      try {
        const res = pending.cancelling ? await api.cancelIntent(pending.key) : await api.intent(pending.key);
        if (stopped || current.current !== pending) return;
        if (!pending.cancelling && !res.run?.id) throw new Error('Pending');
        if (pending.cancelling && res.run && ['queued','running','aggregating'].includes(res.run.status))
          throw new Error('Waiting for worker acknowledgement');
        store(null);
        if (res.run?.id) notify.current(res.run.id);
        else setError('Cancellation confirmed. No new test will start for this request.');
      } catch (e) {
        if (stopped || current.current !== pending) return;
        if (e instanceof ApiError && [401, 403].includes(e.status)) {
          setError('Sign in again to check the outstanding request.');
          return;
        }
        attempts++;
        if (attempts === 5) {
          setError('Awaiting confirmation. Check the existing request or cancel it before starting another test.');
          return;
        }
        timer = setTimeout(reconcile, Math.min(8000, 1000 * 2 ** attempts));
      }
    };
    timer = setTimeout(reconcile, pending.cancelling ? 0 : 1200);
    return () => { stopped = true; clearTimeout(timer); };
  }, [pending, retry, store]);

  const launch = async (target: string, mode: Mode) => {
    if (current.current) return;
    const existing = recover(userId);
    setError(null);
    if (existing) { store(existing); return; }
    let intent: Pending;
    try {
      intent = { key: crypto.randomUUID(), cancelling: false };
      store(intent);
    } catch {
      setError('Enable site storage and use HTTPS or localhost so this test can be recovered.');
      return;
    }
    try {
      const result = await api.quickTest(target, intent.key, mode === 'eu50' ? mode : undefined);
      if (!mounted.current || current.current !== intent || isWarming(result)) return;
      if (!result.run?.id) throw new Error('No run number was returned.');
      store(null);
      notify.current(result.run.id);
    } catch (e) {
      if (!mounted.current || current.current !== intent) return;
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== 'parse') {
        store(null);
        setError(e.message);
      } else setError('Connection interrupted. Checking whether your test started…');
    }
  };

  function cancel() {
    if (!current.current || current.current.cancelling) return;
    setError(null);
    try { store({ ...current.current, cancelling: true }); }
    catch { setError('Could not save your stop request. Check Runs for the latest status.'); }
  }

  return { pending, error, launch, cancel, check: () => { setError(null); setRetry((r) => r + 1); } };
}
