import { useEffect, useState } from 'react';
import type { MetaResponse } from '@core/types';
import { api } from './api';

/** Loads `GET /api/meta` and refreshes on window focus so probe/preset state never stays stale. */
export function useMeta() {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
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
    };
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return { meta, loading, error };
}
