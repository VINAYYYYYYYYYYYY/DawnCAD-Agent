import { forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';

import { Tooltip } from './Tooltip';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required accessible name. */
  label: string;
  icon: LucideIcon;
  size?: 'sm' | 'md' | 'lg';
  active?: boolean;
  /** The tooltip text; defaults to the accessible name. */
  tooltip?: string;
  shortcut?: string;
}

/** Icon-only button: 32 × 32 with a 20 px glyph, aria-label and tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon: Icon, size = 'md', active = false, tooltip, shortcut, className, ...rest },
  ref,
) {
  const classes = [
    'icon-btn',
    size === 'sm' ? 'icon-btn--sm' : size === 'lg' ? 'icon-btn--lg' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const glyph = size === 'sm' ? 16 : 20;
  const tip = shortcut ? `${tooltip ?? label} (${shortcut})` : (tooltip ?? label);
  return (
    <Tooltip label={tip}>
      <button
        ref={ref}
        type="button"
        className={classes}
        aria-label={label}
        aria-pressed={active ? true : undefined}
        data-active={active ? 'true' : 'false'}
        {...rest}
      >
        <Icon size={glyph} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </Tooltip>
  );
});
