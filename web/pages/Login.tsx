import { useEffect, useState, type FormEvent } from 'react';
import type { MetaResponse } from '@core/types';
import { GitHub } from '../components/Icons';
import { Wordmark } from '../components/Logo';
import { MarketingHeader } from '../components/MarketingHeader';
import { Alert, Button, Field, TextInput } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useRouter } from '../lib/router';

/**
 * Only permit single-leading-slash relative paths on this origin.
 * Blocks protocol-relative (`//evil.com`), backslash (`/\evil.com`), and control chars.
 */
export function sanitizeNextPath(raw: string | null | undefined): string {
  if (!raw) return '/app';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return '/app';
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/app';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '/app';
  return trimmed;
}

export default function Login() {
  const { user, loading: authLoading, refresh } = useAuth();
  const { replace } = useRouter();
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const reason = new URLSearchParams(window.location.search).get('error');
    if (reason === 'not_allowed') return 'This account is not allowed on this private instance.';
    if (reason === 'state') return 'Sign-in expired — please try again.';
    if (reason === 'github') return 'GitHub sign-in failed. Please try again.';
    return null;
  });
  const [next] = useState(() => sanitizeNextPath(new URLSearchParams(window.location.search).get('next')));

  useEffect(() => {
    let cancelled = false;
    api
      .meta()
      .then((m) => {
        if (!cancelled) setMeta(m);
      })
      .catch(() => {
        /* meta is optional here */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Already logged in → straight to the app (honour `next` without leaving /login in Back history).
  useEffect(() => {
    if (!authLoading && user) replace(next);
  }, [authLoading, user, replace, next]);

  if (authLoading) {
    return (
      <div className="page page-auth">
        <MarketingHeader />
        <div className="auth-wrap">
          <div className="loading-block">Loading…</div>
        </div>
      </div>
    );
  }

  if (user) return null;

  const githubEnabled = meta?.auth.github ?? false;
  const devEnabled = meta?.auth.devAuth ?? true;
  const codeRequired = meta?.auth.devAuthCodeRequired ?? false;
  const privateMode = meta?.auth.privateMode ?? false;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address');
      return;
    }
    if (codeRequired && !code.trim()) {
      setError('Enter the access code for this private instance');
      return;
    }
    setSubmitting(true);
    try {
      await api.loginDev({
        email: email.trim(),
        name: name.trim() || undefined,
        code: codeRequired ? code.trim() : undefined,
      });
      await refresh();
      replace(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page page-auth">
      <MarketingHeader />
      <div className="auth-wrap">
        <div className="auth-card">
          <div className="auth-brand">
            <Wordmark />
          </div>
          <h1 className="auth-title">Sign in to LoadParty</h1>
          <p className="auth-sub">
            {privateMode
              ? 'This is a private instance. Sign in with the owner account to run tests and view reports.'
              : 'Run launch tests, verify your domains and keep your run history.'}
          </p>

          {error ? <Alert tone="error">{error}</Alert> : null}

          {githubEnabled ? (
            <>
              <a href="/api/auth/github" className="btn btn-github btn-lg btn-block">
                <GitHub size={17} /> Continue with GitHub
              </a>
              {devEnabled ? (
                <div className="auth-or">
                  <span>or</span>
                </div>
              ) : null}
            </>
          ) : null}

          {devEnabled ? (
            <form onSubmit={onSubmit} noValidate>
              <Field label="Email" htmlFor="login-email" required>
                <TextInput
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoFocus
                />
              </Field>
              <Field label="Name" htmlFor="login-name" hint="Optional — used in reports and share links.">
                <TextInput
                  id="login-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Ada Founder"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              {codeRequired ? (
                <Field label="Access code" htmlFor="login-code" required hint="Set by the instance owner (DEV_AUTH_CODE).">
                  <TextInput
                    id="login-code"
                    type="password"
                    autoComplete="current-password"
                    placeholder="Access code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                  />
                </Field>
              ) : null}
              <Button variant="primary" size="lg" block type="submit" loading={submitting}>
                Sign in
              </Button>
              <p className="auth-note">
                {privateMode
                  ? 'Private instance: only the owner email is accepted, and the access code is required. No email is sent.'
                  : 'This build uses a self-hosted dev email login — any email works and an account is created on first sign-in. No password, no email verification.'}
              </p>
            </form>
          ) : null}

          {!githubEnabled && !devEnabled ? (
            <Alert tone="warn">
              No sign-in method is configured on this server. Set <code>GITHUB_CLIENT_ID</code>/
              <code>GITHUB_CLIENT_SECRET</code> or leave <code>DEV_AUTH</code> enabled.
            </Alert>
          ) : null}

          <p className="auth-foot">Only test sites you own or are authorized to test.</p>
        </div>
      </div>
    </div>
  );
}
