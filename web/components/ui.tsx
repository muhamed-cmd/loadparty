import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import type { RunStatus, Verdict } from '@core/types';
import { copyToClipboard } from '../lib/clipboard';
import { Link } from '../lib/router';
import { AlertTriangle, Check, Copy, Info, Loader, X } from './Icons';

/* ---------------------------------- Button --------------------------------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ink' | 'light' | 'ghost-dark';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  block?: boolean;
  /** Render as a client-side SPA `<Link>` instead of nesting `<button>` inside `<a>`. */
  to?: string;
  /** Render as a plain `<a href>` anchor (external or server-rendered route). */
  href?: string;
  target?: string;
  rel?: string;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  block = false,
  className = '',
  children,
  disabled,
  type = 'button',
  to,
  href,
  target,
  rel,
  ...rest
}: ButtonProps) {
  const cls = ['btn', `btn-${variant}`, `btn-${size}`, block ? 'btn-block' : '', className].filter(Boolean).join(' ');
  const content = (
    <>
      {loading ? <Loader size={15} /> : icon}
      {children}
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={cls}
        target={target}
        rel={rel}
        aria-disabled={disabled || loading || undefined}
      >
        {content}
      </Link>
    );
  }

  if (href) {
    return (
      <a
        href={href}
        className={cls}
        target={target}
        rel={rel}
        aria-disabled={disabled || loading || undefined}
      >
        {content}
      </a>
    );
  }

  return (
    <button type={type} className={cls} disabled={disabled || loading} {...rest}>
      {content}
    </button>
  );
}

/* ----------------------------------- Pill ---------------------------------- */

export function Pill({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: 'green' | 'amber' | 'red' | 'neutral' | 'indigo';
  children: ReactNode;
  className?: string;
}) {
  return <span className={`pill pill-${tone} ${className}`}>{children}</span>;
}

const STATUS_MAP: Record<RunStatus, { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' | 'indigo' }> = {
  queued: { label: 'Queued', tone: 'neutral' },
  running: { label: 'Running', tone: 'indigo' },
  aggregating: { label: 'Aggregating', tone: 'amber' },
  completed: { label: 'Completed', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  aborted: { label: 'Aborted', tone: 'neutral' },
};

export function StatusPill({ status, className = '' }: { status: RunStatus; className?: string }) {
  const s = STATUS_MAP[status] ?? { label: status, tone: 'neutral' as const };
  return (
    <Pill tone={s.tone} className={className}>
      {s.label}
    </Pill>
  );
}

const VERDICT_MAP: Record<Verdict, { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' }> = {
  pass: { label: 'Pass', tone: 'green' },
  caveats: { label: 'Pass with caveats', tone: 'amber' },
  fail: { label: 'Fail', tone: 'red' },
  inconclusive: { label: 'Inconclusive', tone: 'neutral' },
};

export function VerdictPill({ verdict, className = '' }: { verdict?: Verdict; className?: string }) {
  if (!verdict) return null;
  const v = VERDICT_MAP[verdict] ?? { label: verdict, tone: 'neutral' as const };
  return (
    <Pill tone={v.tone} className={className}>
      {v.label}
    </Pill>
  );
}

/* ----------------------------------- Card ---------------------------------- */

export function Card({
  children,
  className = '',
  as: Tag = 'section',
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'article' | 'header';
}) {
  return <Tag className={`card ${className}`}>{children}</Tag>;
}

export function CardHead({
  kicker,
  title,
  sub,
  action,
}: {
  kicker?: string;
  title: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="card-head">
      <div className="card-head-copy">
        {kicker ? <p className="section-kicker">{kicker}</p> : null}
        <h2 className="card-title">{title}</h2>
        {sub ? <p className="card-sub">{sub}</p> : null}
      </div>
      {action ? <div className="card-head-action">{action}</div> : null}
    </div>
  );
}

/* --------------------------------- Spinner --------------------------------- */

export function Spinner({ label = 'Loading…', size = 20 }: { label?: string; size?: number }) {
  return (
    <span className="spinner" role="status" aria-live="polite">
      <Loader size={size} />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading-block">
      <Spinner label={label} size={22} />
      <span>{label}</span>
    </div>
  );
}

/* ----------------------------------- Field --------------------------------- */

interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  required?: boolean;
}

export function Field({ label, htmlFor, hint, error, children, required }: FieldProps) {
  const autoId = useId();
  const baseId = htmlFor ?? autoId;
  const errorId = `${baseId}-error`;
  const hintId = `${baseId}-hint`;
  const describedBy = error ? errorId : hint ? hintId : undefined;
  const enhancedChild = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true } : {}),
      })
    : children;

  return (
    <div className="field">
      <label className="label" htmlFor={htmlFor}>
        {label}
        {required ? (
          <span className="req" aria-hidden>
            {' '}
            *
          </span>
        ) : null}
      </label>
      {enhancedChild}
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {hint && !error ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className ?? ''}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input select ${props.className ?? ''}`} />;
}

/* ----------------------------------- Alert --------------------------------- */

export function Alert({
  tone = 'info',
  title,
  children,
  className = '',
}: {
  tone?: 'info' | 'warn' | 'error' | 'success';
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const Icon = tone === 'warn' || tone === 'error' ? AlertTriangle : Info;
  return (
    <div className={`alert alert-${tone} ${className}`} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="alert-icon">
        <Icon size={16} />
      </span>
      <div className="alert-body">
        {title ? <div className="alert-title">{title}</div> : null}
        {children ? <div className="alert-text">{children}</div> : null}
      </div>
    </div>
  );
}

/* ----------------------------------- Modal --------------------------------- */

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  tone = 'default',
}: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tone?: 'default' | 'danger';
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitial = () => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusable.length > 0) focusable[0]!.focus();
      else dialog.focus();
    };
    const raf = window.requestAnimationFrame(focusInitial);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusable.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`modal ${tone === 'danger' ? 'modal-danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id={titleId} className="modal-title">
            {title}
          </h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/* -------------------------------- EmptyState -------------------------------- */

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon ? <div className="empty-icon">{icon}</div> : null}
      <h3 className="empty-title">{title}</h3>
      {children ? <p className="empty-sub">{children}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

/* --------------------------------- CopyButton -------------------------------- */

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={copied ? <Check size={14} /> : <Copy size={14} />}
      onClick={() => {
        void copyToClipboard(value).then((ok) => {
          if (ok) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }
        });
      }}
    >
      {copied ? 'Copied' : label}
    </Button>
  );
}
