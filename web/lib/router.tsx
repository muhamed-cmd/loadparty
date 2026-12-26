import { safeDecode } from './review';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';

interface RouterContextValue {
  path: string;
  navigate: (to: string) => void;
  replace: (to: string) => void;
}

const RouterContext = createContext<RouterContextValue | null>(null);

function currentPath(): string {
  return window.location.pathname + window.location.search;
}

const STATIC_PUBLIC_PATHS = new Set([
  '/sample',
  '/sample/',
  '/demo-site',
  '/favicon.svg',
  '/sample-report.html',
  '/robots.txt',
  '/llms.txt',
]);

/**
 * Paths that the server renders or proxies. The SPA must never intercept them:
 * any navigation to these forces a full page load so the server can answer.
 */
export function isReservedPath(raw: string): boolean {
  const pathOnly = raw.split(/[?#]/)[0] || '/';
  return (
    STATIC_PUBLIC_PATHS.has(pathOnly) ||
    pathOnly.startsWith('/r/') ||
    pathOnly.startsWith('/demo-site/') ||
    pathOnly === '/api' ||
    pathOnly.startsWith('/api/') ||
    pathOnly.startsWith('/.well-known/')
  );
}

export function isExternal(href: string): boolean {
  return /^(https?:)?\/\//i.test(href) || href.startsWith('mailto:') || href.startsWith('tel:');
}

function scrollAfterNav(hash: string): void {
  if (hash && hash.length > 1) {
    const id = safeDecode(hash.slice(1));
    window.requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'auto' });
      else window.scrollTo({ top: 0, behavior: 'auto' });
    });
    return;
  }
  window.scrollTo({ top: 0, behavior: 'auto' });
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [path, setPath] = useState<string>(() => currentPath());

  useEffect(() => {
    const onPop = () => setPath(currentPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string) => {
    if (isExternal(to) || isReservedPath(to)) {
      window.location.href = to;
      return;
    }
    if (to.startsWith('#')) {
      window.history.pushState({}, '', to);
      scrollAfterNav(to);
      return;
    }
    const hashIdx = to.indexOf('#');
    const hash = hashIdx >= 0 ? to.slice(hashIdx) : '';
    const withoutHash = hashIdx >= 0 ? to.slice(0, hashIdx) : to;
    const target = withoutHash.startsWith('/') ? withoutHash : `/${withoutHash}`;
    if (target === currentPath()) {
      if (hash) window.history.pushState({}, '', `${target}${hash}`);
      setPath(target);
      scrollAfterNav(hash);
      return;
    }
    window.history.pushState({}, '', `${target}${hash}`);
    setPath(target);
    scrollAfterNav(hash);
  }, []);

  const replace = useCallback((to: string) => {
    if (isExternal(to) || isReservedPath(to)) {
      window.location.replace(to);
      return;
    }
    const hashIdx = to.indexOf('#');
    const hash = hashIdx >= 0 ? to.slice(hashIdx) : '';
    const withoutHash = hashIdx >= 0 ? to.slice(0, hashIdx) : to;
    const target = withoutHash.startsWith('/') ? withoutHash : `/${withoutHash}`;
    window.history.replaceState({}, '', `${target}${hash}`);
    setPath(target);
    scrollAfterNav(hash);
  }, []);

  const value = useMemo(() => ({ path, navigate, replace }), [path, navigate, replace]);

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used within RouterProvider');
  return ctx;
}

export function usePathname(): string {
  return useRouter().path;
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string;
  children: ReactNode;
}

/**
 * Client-side link for SPA routes only. Anything reserved (`/r/*`, `/sample`,
 * `/demo-site/*`, `/api/*`) or external falls through to native navigation.
 */
export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const { navigate } = useRouter();

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (rest.target && rest.target !== '_self') return;
    if (isExternal(to) || isReservedPath(to)) return;
    event.preventDefault();
    navigate(to);
  };

  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
