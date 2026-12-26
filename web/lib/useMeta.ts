import { useCallback, useEffect, useRef, useState } from 'react';
import type { MetaResponse } from '@core/types';
import { api } from './api';

export function useMeta() {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const n = ++sequence.current;
    try {
      const next = await api.meta();
      if (!next?.auth || !next.demo || !next.defaults || !Array.isArray(next.plans)) throw new Error('Invalid server settings.');
      if (n !== sequence.current) return null;
      setMeta(next);
      setError(null);
      return next;
    } catch {
      if (n === sequence.current) { setMeta(null); setError('Cannot confirm service settings. Check the connection and retry.'); }
      return null;
    } finally { if (n === sequence.current) setLoading(false); }
  }, []);
  useEffect(() => {
    void reload();
    window.addEventListener('focus', reload);
    return () => { ++sequence.current; window.removeEventListener('focus', reload); };
  }, [reload]);
  return { meta, loading, error, reload };
}
