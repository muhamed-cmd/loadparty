import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { MeResponse, UserPublic, UsagePublic } from '@core/types';
import { useToast } from '../components/Toast';
import { api } from './api';
import { useRouter } from './router';

interface AuthContextValue {
  me: MeResponse | null;
  loading: boolean;
  error: string | null;
  user: UserPublic | null;
  usage: UsagePublic | null;
  refresh: () => Promise<MeResponse | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { navigate } = useRouter();
  const { toast } = useToast();

  const refresh = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const data = await api.me();
      setMe(data);
      setError(null);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load account');
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api.me();
        if (!cancelled) {
          setMe(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load account');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'lp.logout') window.location.replace('/');
    };
    const recheck = () => { void refresh(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', recheck);
    };
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      if (!(await api.logout()).ok) throw new Error('Pending logout');
    } catch {
      toast('Sign-out could not be confirmed. Check your connection and retry before leaving this device.', 'error');
      return;
    }
    try { localStorage.setItem('lp.logout', String(Date.now())); } catch { /* Revalidate on focus. */ }
    setMe(null);
    navigate('/');
  }, [navigate, toast]);

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      loading,
      error,
      user: me?.user ?? null,
      usage: me?.usage ?? null,
      refresh,
      logout,
    }),
    [me, loading, error, refresh, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
