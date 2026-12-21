import { useState } from 'react';
import type { DomainPublic } from '@core/types';
import { api } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { Check, Copy, Refresh } from './Icons';
import { useToast } from './Toast';
import { Button } from './ui';

function CopyLine({ label, value, display }: { label: string; value: string; display?: string }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  async function copy() {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      toast('Could not copy automatically — select the text and copy manually.', 'error');
    }
  }
  return (
    <div className="copy-line">
      <div className="copy-line-label">{label}</div>
      <code className="copy-line-value">{display ?? value}</code>
      <button type="button" className="icon-btn copy-btn" onClick={() => void copy()} aria-label={`Copy ${label}`}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

export default function VerifyInstructions({
  domain,
  onVerified,
}: {
  domain: DomainPublic;
  onVerified?: (d: DomainPublic) => void;
}) {
  const { toast } = useToast();
  const [checking, setChecking] = useState(false);
  const { dnsTxt, metaTag, wellKnown } = domain.instructions;

  async function check() {
    setChecking(true);
    try {
      const res = await api.verifyDomain(domain.id);
      onVerified?.(res.domain);
      if (res.domain.verified) toast('Domain verified ✓', 'success');
      else toast('Not verified yet — check the records are live and try again.', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Verification check failed', 'error');
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="verify-box">
      <p className="verify-intro">
        Prove you control <b>{domain.hostname}</b> with any one of these methods, then check:
      </p>
      <CopyLine label="DNS TXT host" value={dnsTxt.name} />
      <CopyLine label="DNS TXT value" value={dnsTxt.value} />
      <CopyLine label="HTML meta tag (in <head>)" value={metaTag} />
      <CopyLine label="Well-known file path" value={wellKnown.path} />
      <CopyLine label="Well-known file contents" value={wellKnown.content} />
      <div className="verify-actions">
        <Button
          variant="primary"
          size="md"
          loading={checking}
          icon={!checking ? <Refresh size={15} /> : undefined}
          onClick={() => void check()}
        >
          Check verification
        </Button>
      </div>
    </div>
  );
}
