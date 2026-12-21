import { useEffect, useState } from 'react';
import type { MetaResponse } from '@core/types';
import { api } from './api';

/** Loads `GET /api/meta` once. Never throws — surfaces an error flag for fallbacks. */
export function useMeta() {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .meta()
      .then((m) => {
        if (!cancelled) {
          setMeta(m);
          setError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load meta');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { meta, loading, error };
}
