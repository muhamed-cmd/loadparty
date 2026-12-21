import { useEffect } from 'react';
import { ToastProvider } from './components/Toast';
import { AuthProvider } from './lib/auth';
import { RouterProvider, useRouter } from './lib/router';
import Dashboard from './pages/Dashboard';
import Landing from './pages/Landing';
import LiveRun from './pages/LiveRun';
import Login from './pages/Login';
import NotFound from './pages/NotFound';
import Pricing from './pages/Pricing';

export function normalizeRoutePath(path: string): string {
  const queryIndex = path.indexOf('?');
  const rawPathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
  if (rawPathname.length > 1) return rawPathname.replace(/\/+$/, '') || '/';
  return rawPathname || '/';
}

function Routes() {
  const { path } = useRouter();
  const pathname = normalizeRoutePath(path);

  useEffect(() => {
    if (window.location.hash && window.location.hash.length > 1) {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);

  if (pathname === '/') return <Landing />;
  if (pathname === '/login') return <Login />;
  if (pathname === '/pricing') return <Pricing />;
  if (pathname === '/app') return <Dashboard />;

  if (pathname.startsWith('/app/runs/')) {
    const id = decodeURIComponent(pathname.slice('/app/runs/'.length));
    if (id && !id.includes('/')) return <LiveRun id={id} />;
  }

  return <NotFound />;
}

export default function App() {
  return (
    <RouterProvider>
      <ToastProvider>
        <AuthProvider>
          <Routes />
        </AuthProvider>
      </ToastProvider>
    </RouterProvider>
  );
}
