import type { QuickPresetPublic } from '@core/types';
import { Globe, X } from './Icons';
import { Button } from './ui';

/** Picks the eu50 preset out of /api/meta (if the instance offers it). */
export function findPreset(presets: QuickPresetPublic[] | undefined, name = 'eu50'): QuickPresetPublic | undefined {
  return presets?.find((p) => p.name === name);
}

export function presetHint(p: QuickPresetPublic): string {
  if (!p.available) return p.reason ?? 'Not available right now.';
  if (p.ready) return 'EU probe online — starts instantly.';
  if (p.fleet === 'starting' || p.fleet === 'running') return 'EU probe is waking up…';
  return `EU probe sleeps when idle — first click wakes it (~${p.warmupSeconds}s).`;
}

export function PresetButton({
  preset,
  busy,
  disabled,
  onClick,
  size = 'lg',
}: {
  preset: QuickPresetPublic;
  busy: boolean;
  disabled?: boolean;
  onClick: () => void;
  size?: 'sm' | 'md' | 'lg';
}) {
  return (
    <Button
      variant="secondary"
      size={size}
      className="preset-btn"
      loading={busy}
      disabled={disabled || busy || !preset.available}
      icon={!busy ? <Globe size={16} /> : undefined}
      onClick={onClick}
      title={presetHint(preset)}
      data-testid="preset-eu50"
    >
      {preset.label || `${preset.visitors} EU visitors`}
    </Button>
  );
}

export function PresetProgress({
  message,
  elapsedSeconds,
  warmupSeconds,
  onCancel,
}: {
  message: string | null;
  elapsedSeconds: number;
  warmupSeconds: number;
  onCancel: () => void;
}) {
  const pct = warmupSeconds > 0 ? Math.min(95, Math.round((elapsedSeconds / warmupSeconds) * 100)) : 50;
  return (
    <div className="preset-progress" role="status" aria-live="polite" data-testid="preset-progress">
      <div className="preset-progress-row">
        <span className="preset-progress-msg">{message ?? 'Starting…'}</span>
        <span className="preset-progress-time">{elapsedSeconds}s</span>
        <button type="button" className="preset-progress-cancel" onClick={onCancel} aria-label="Cancel">
          <X size={14} />
        </button>
      </div>
      <div className="preset-progress-bar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
