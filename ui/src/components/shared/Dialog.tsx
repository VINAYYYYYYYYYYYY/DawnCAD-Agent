import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { IconButton } from './IconButton';

export interface DialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
  showClose?: boolean;
  /** Render the title for assistive technology only. */
  hideTitle?: boolean;
  /** `alertdialog` for a destructive confirmation, `dialog` otherwise. */
  role?: 'dialog' | 'alertdialog';
}

/**
 * Radix dialog: focus is trapped at once, Escape closes it, focus returns to
 * the trigger (SPEC §3.8).
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width,
  className,
  showClose = true,
  hideTitle = false,
  role = 'dialog',
}: DialogProps) {
  const restoreRef = useRef<HTMLElement | null>(null);
  const firstOpen = useRef(true);

  // Capture the opener during render, before Radix moves focus into the
  // portal. This also covers dialogs that mount already open.
  if (open && firstOpen.current) {
    firstOpen.current = false;
    restoreRef.current =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }
  if (!open) firstOpen.current = true;

  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current) {
      const target = restoreRef.current;
      restoreRef.current = null;
      if (target?.isConnected) {
        window.requestAnimationFrame(() => target.focus({ preventScroll: true }));
      }
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          role={role}
          className={['dialog-content', className ?? ''].filter(Boolean).join(' ')}
          style={width === undefined ? undefined : { width }}
        >
          <DialogPrimitive.Title className={hideTitle ? 'visually-hidden' : 'dialog-title'}>
            {title}
          </DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className="dialog-description">
              {description}
            </DialogPrimitive.Description>
          ) : null}
          {children ? <div className="dialog-body">{children}</div> : null}
          {footer ? <div className="dialog-footer">{footer}</div> : null}
          {showClose ? (
            <div className="dialog-close">
              <DialogPrimitive.Close asChild>
                <IconButton label="Close" icon={X} size="sm" />
              </DialogPrimitive.Close>
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
