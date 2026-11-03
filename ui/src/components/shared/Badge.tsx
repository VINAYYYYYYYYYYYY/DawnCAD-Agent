import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: LucideIcon;
  /** The word is required: colour alone never carries a state. */
  children: ReactNode;
  title?: string;
}

export function Badge({ tone = 'neutral', icon: Icon, children, title }: BadgeProps) {
  return (
    <span className={`badge badge--${tone}`} title={title}>
      {Icon ? <Icon className="badge__icon" size={12} strokeWidth={1.5} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
