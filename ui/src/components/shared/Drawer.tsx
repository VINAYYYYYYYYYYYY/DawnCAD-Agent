import { Drawer as VaulDrawer } from 'vaul';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

import { IconButton } from './IconButton';

export interface StudioDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string | undefined;
  direction?: 'right' | 'bottom';
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Tactile slide-over sheet backed by Vaul, sharing Dawn's architectural
 * surface tokens, crisp hairlines, and keyboard dismissal.
 */
export function StudioDrawer({
  open,
  onOpenChange,
  title,
  description,
  direction = 'right',
  className,
  children,
}: StudioDrawerProps) {
  return (
    <VaulDrawer.Root open={open} onOpenChange={onOpenChange} direction={direction}>
      <VaulDrawer.Portal>
        <VaulDrawer.Overlay className="drawer-overlay" />
        <VaulDrawer.Content
          className={['drawer-content', `drawer-content--${direction}`, className ?? '']
            .filter(Boolean)
            .join(' ')}
        >
          {direction === 'bottom' ? <div className="drawer-handle" aria-hidden="true" /> : null}
          <header className="drawer-header">
            <div className="drawer-header__text">
              <VaulDrawer.Title className="drawer-title">{title}</VaulDrawer.Title>
              {description ? (
                <VaulDrawer.Description className="drawer-description">
                  {description}
                </VaulDrawer.Description>
              ) : null}
            </div>
            <IconButton
              label="Close"
              icon={X}
              size="sm"
              className="drawer-close"
              onClick={() => onOpenChange(false)}
            />
          </header>
          <div className="drawer-body">{children}</div>
        </VaulDrawer.Content>
      </VaulDrawer.Portal>
    </VaulDrawer.Root>
  );
}
