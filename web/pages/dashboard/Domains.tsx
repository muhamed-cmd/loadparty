import { useEffect, useState, type FormEvent } from 'react';
import type { DomainPublic } from '@core/types';
import { ChevronDown, Plus, Shield, Trash } from '../../components/Icons';
import { useToast } from '../../components/Toast';
import { Alert, Button, Card, EmptyState, Field, Modal, Pill, TextInput } from '../../components/ui';
import VerifyInstructions from '../../components/VerifyInstructions';
import { ApiError, api } from '../../lib/api';
import { formatDate, hostnameOf, normalizeHostname, normalizeUrl } from '../../lib/format';

export default function Domains({
  domains,
  loading,
  refreshDomains,
  prefill,
  onPrefillConsumed,
}: {
  domains: DomainPublic[];
  loading: boolean;
  refreshDomains: () => Promise<void>;
  prefill: string;
  onPrefillConsumed: () => void;
}) {
  const { toast } = useToast();
  const [input, setInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DomainPublic | null>(null);

  useEffect(() => {
    if (prefill) {
      setInput(prefill);
      onPrefillConsumed();
    }
  }, [prefill, onPrefillConsumed]);

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = input.trim();
    if (!trimmed) {
      setError('Enter a valid URL or hostname');
      return;
    }

    const hasExplicitUrlOrPort = trimmed.includes('://') || /:\d+/.test(trimmed) || trimmed.includes('/');
    let payload: { url?: string; hostname?: string };
    let displayHost: string;
    try {
      if (hasExplicitUrlOrPort) {
        const normalized = normalizeUrl(trimmed);
        displayHost = hostnameOf(normalized);
        if (!displayHost) throw new Error('Enter a valid URL like https://yoursite.com');
        payload = { url: normalized };
      } else {
        displayHost = normalizeHostname(trimmed);
        payload = { hostname: displayHost };
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Enter a valid hostname');
      return;
    }

    setAdding(true);
    try {
      await api.createDomain(payload);
      setInput('');
      await refreshDomains();
      toast(`Added ${displayHost} — verify ownership to unlock tests.`, 'info');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Failed to add domain');
    } finally {
      setAdding(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await api.deleteDomain(deleting.id);
      setDeleting(null);
      await refreshDomains();
      toast(`Removed ${deleting.hostname}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to remove domain', 'error');
      setDeleting(null);
    }
  }

  return (
    <div className="panel-main panel-main-full">
      <Card className="panel-card">
        <div className="panel-head">
          <div>
            <h1 className="panel-title">Domains</h1>
            <p className="panel-sub">
              Verify ownership before load-testing a site — it keeps LoadParty from being a DDoS tool.
            </p>
          </div>
        </div>

        <form className="domain-add" onSubmit={onAdd}>
          <Field label="Add a domain" htmlFor="domain-input" hint="Paste a URL or a bare hostname.">
            <TextInput
              id="domain-input"
              type="text"
              placeholder="yoursite.com"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            type="submit"
            loading={adding}
            icon={!adding ? <Plus size={15} /> : undefined}
          >
            Add domain
          </Button>
        </form>
        {error ? <Alert tone="error">{error}</Alert> : null}

        {loading ? (
          <div className="loading-block">Loading domains…</div>
        ) : domains.length === 0 ? (
          <EmptyState icon={<Shield size={22} />} title="No domains yet" action={null}>
            Add the site you're about to launch. Verification takes one DNS record, meta tag or well-known file.
          </EmptyState>
        ) : (
          <div className="domain-list">
            {domains.map((d) => (
              <article key={d.id} className="domain-card">
                <div className="domain-card-main">
                  <div className="domain-host-row">
                    <span className="domain-host">{d.hostname}</span>
                    <Pill tone={d.verified ? 'green' : 'amber'}>{d.verified ? 'Verified' : 'Unverified'}</Pill>
                    {d.verified && d.method ? <Pill tone="neutral">{d.method}</Pill> : null}
                  </div>
                  <div className="domain-meta">
                    <span className="domain-origin">{d.origin}</span>
                    {d.verifiedAt ? <span>Verified {formatDate(d.verifiedAt)}</span> : null}
                    {d.lastCheckedAt && !d.verified ? <span>Checked {formatDate(d.lastCheckedAt)}</span> : null}
                  </div>
                </div>
                <div className="domain-card-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ChevronDown size={14} className={expandedId === d.id ? 'rotate-180' : ''} />}
                    onClick={() => setExpandedId(expandedId === d.id ? null : d.id)}
                  >
                    {d.verified ? 'Details' : 'Verify'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="btn-danger-ghost"
                    icon={<Trash size={14} />}
                    onClick={() => setDeleting(d)}
                    aria-label={`Remove domain ${d.hostname}`}
                  />
                </div>
                {expandedId === d.id ? (
                  <div className="domain-expand">
                    <VerifyInstructions
                      domain={d}
                      onVerified={(nd) => {
                        void refreshDomains();
                        setExpandedId(nd.verified ? null : nd.id);
                      }}
                    />
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </Card>

      <Modal
        open={!!deleting}
        title="Remove this domain?"
        tone="danger"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="danger" size="md" onClick={() => void confirmDelete()}>
              Remove
            </Button>
          </>
        }
      >
        <p>Removing {deleting?.hostname} will block new tests against it until it's verified again.</p>
      </Modal>
    </div>
  );
}
