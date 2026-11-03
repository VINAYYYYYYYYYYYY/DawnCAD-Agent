import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';

import { IconButton } from '../shared/IconButton';
import { Button } from '../shared/Button';

export type BannerTone = 'info' | 'warning' | 'error';

export interface BannerProps {
  tone?: BannerTone;
  message: ReactNode;
  actionLabel?: string;
  onAction?(): void;
  secondaryActionLabel?: string;
  onSecondaryAction?(): void;
  dismissible?: boolean;
  onDismiss?(): void;
}

const ICONS = {
  info: Info,
  warning: AlertTriangle,
  error: XCircle,
} as const;

/** A persistent state that changes what the app can do (SPEC §5.14). */
export function Banner({
  tone = 'info',
  message,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  dismissible = false,
  onDismiss,
}: BannerProps) {
  const Icon = ICONS[tone];
  return (
    <div className="banner" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon className="banner__icon" size={16} strokeWidth={1.5} aria-hidden="true" />
      <div className="banner__message">{message}</div>
      <div className="banner__actions">
        {actionLabel && onAction ? (
          <Button size="sm" onClick={onAction}>
            {actionLabel}
          </Button>
        ) : null}
        {secondaryActionLabel && onSecondaryAction ? (
          <Button size="sm" variant="ghost" onClick={onSecondaryAction}>
            {secondaryActionLabel}
          </Button>
        ) : null}
        {dismissible && onDismiss ? (
          <IconButton label="Dismiss banner" icon={X} size="sm" onClick={onDismiss} />
        ) : null}
      </div>
    </div>
  );
}
