import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Key, Trash, X } from '../../components/Icons';
import { useToast } from '../../components/Toast';
import { Alert, Button, Card, EmptyState, Field, Modal, TextInput } from '../../components/ui';
import { ApiError, api, type ApiToken } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { formatDate, relativeTime } from '../../lib/format';

export default function Tokens() {
  const { toast } = useToast();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [plaintext, setPlaintext] = useState<string | null>(null);
  const [scope, setScope] = useState<'read' | 'run'>('read');
  const [createdId, setCreatedId] = useState('');
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState<ApiToken | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.tokens();
      setTokens(res.tokens);
      setLoadError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load tokens';
      setLoadError(msg);
      toast(msg, 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!plaintext) return;
    const hide = () => { if (document.hidden) setPlaintext(null); };
    const timer = window.setTimeout(() => setPlaintext(null), 60000);
    document.addEventListener('visibilitychange', hide);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', hide); };
  }, [plaintext]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await api.createToken(name.trim(), scope);
      setCreatedId(res.tokenInfo.id);
      setPlaintext(res.token);
      setCopied(false);
      setName('');
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Failed to create token', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function copyPlaintext() {
    if (!plaintext) return;
    const ok = await copyToClipboard(plaintext);
    if (ok) {
      setPlaintext(null);
      toast('Copied. Store this token in a secret manager.', 'success');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      toast('Could not copy automatically — select the token and copy manually.', 'error');
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await api.deleteToken(deleting.id);
      if (deleting.id === createdId) setPlaintext(null);
      setDeleting(null);
      await load();
      toast('Token revoked', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to revoke token', 'error');
      setDeleting(null);
    }
  }

  return (
    <div className="panel-main panel-main-full">
      <Card className="panel-card">
        <div className="panel-head">
          <div>
            <h1 className="panel-title">API tokens</h1>
            <p className="panel-sub">For the CLI and CI. Tokens scope to your account.</p>
          </div>
        </div>

        <form className="token-create" onSubmit={onCreate}>
          <Field label="Token name" htmlFor="token-name">
            <TextInput
              id="token-name"
              type="text"
              required maxLength={60}
              placeholder="GitHub Action"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Permissions" htmlFor="token-scope">
            <select id="token-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value === 'run' ? 'run' : 'read')}>
              <option value="read">Read reports</option>
              <option value="run">Read and run tests</option>
            </select>
          </Field>
          <Button variant="primary" size="md" type="submit" loading={creating} disabled={!!plaintext}>
            Create token
          </Button>
        </form>

        {plaintext ? (
          <div className="token-plaintext" role="alert">
            <div className="token-plaintext-head">
              <strong>Copy once. This value disappears after copying, leaving this tab or 60 seconds.</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={copied ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => void copyPlaintext()}
                >
                  {copied ? 'Copied' : 'Copy'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<X size={14} />}
                  aria-label="Dismiss new token banner"
                  onClick={() => setPlaintext(null)}
                >
                  Done
                </Button>
              </div>
            </div>
            <code className="token-value">{plaintext}</code>
            <p className="token-usage">
              Store privately as LOADPARTY_API_KEY. Never paste the value directly into a command.
            </p>
          </div>
        ) : null}

        {loadError && tokens === null ? (
          <div className="panel-error">
            <span>{loadError}</span>{' '}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : tokens === null ? (
          <div className="loading-block">Loading tokens…</div>
        ) : tokens.length === 0 ? (
          <EmptyState icon={<Key size={22} />} title="No API tokens">
            Create one to run <code>loadparty test</code> from the CLI or a GitHub Action.
          </EmptyState>
        ) : (
          <div className="token-list">
            {tokens.map((t) => (
              <article key={t.id} className="token-card">
                <div className="token-card-main">
                  <span className="token-name">{t.name}</span>
                  <code className="token-prefix">{t.prefix}…</code>
                </div>
                <div className="token-card-meta">
                  <span>{t.scope === 'run' ? 'Read and run' : 'Read only'}</span>
                  <span>Created {formatDate(t.createdAt)}</span>
                  <span>{t.expiresAt && Date.parse(t.expiresAt) <= Date.now() ? 'Expired' : 'Expires'} {formatDate(t.expiresAt)}</span>
                  {t.lastUsedAt ? <span>Last used {relativeTime(t.lastUsedAt)}</span> : <span>Never used</span>}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-danger-ghost"
                  icon={<Trash size={14} />}
                  onClick={() => setDeleting(t)}
                  aria-label={`Revoke token ${t.name}`}
                >
                  Revoke
                </Button>
              </article>
            ))}
          </div>
        )}

        <Alert tone="info" title="Example">
          Inject <code>LOADPARTY_API_KEY</code> through your secret manager. Replace RUN_ID with the identifier from a run you own.
          <pre><code>loadparty report RUN_ID --api-url {window.location.origin}</code></pre>
        </Alert>
      </Card>

      <Modal
        open={!!deleting}
        title="Revoke this token?"
        tone="danger"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="danger" size="md" onClick={() => void confirmDelete()}>
              Revoke
            </Button>
          </>
        }
      >
        <p>
          Anything using <code>{deleting?.name}</code> will stop working immediately.
        </p>
      </Modal>
    </div>
  );
}
