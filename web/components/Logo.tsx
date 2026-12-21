import { useId } from 'react';

export function LogoMark({ size = 28 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden
      focusable={false}
      className="logo-mark"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6254f5" />
          <stop offset="1" stopColor="#9b90ff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
      <circle cx="11" cy="16" r="3" fill="#fff" />
      <circle cx="21" cy="11.5" r="3" fill="#fff" opacity="0.92" />
      <circle cx="21" cy="21.5" r="3" fill="#fff" opacity="0.72" />
    </svg>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`wordmark${compact ? ' wordmark-compact' : ''}`}>
      <LogoMark size={compact ? 24 : 28} />
      <span className="wordmark-text">LoadParty</span>
    </span>
  );
}
