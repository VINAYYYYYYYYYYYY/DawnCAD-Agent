import * as Popover from '@radix-ui/react-popover';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export interface PickerPopoverProps {
  /** The accessible name of the chip/trigger. */
  buttonLabel: string;
  buttonContent: ReactNode;
  buttonClassName?: string | undefined;
  panelLabel: string;
  panelClassName?: string | undefined;
  align?: 'start' | 'end';
  disabled?: boolean;
  /** Increment to open the panel from outside (for example the no-CAD hint). */
  openToken?: number | undefined;
  children: (close: () => void) => ReactNode;
}

function firstFocusable(panel: HTMLElement | null): HTMLElement | null {
  if (!panel) return null;
  return panel.querySelector<HTMLElement>(
    '[data-autofocus="true"], input:not([disabled]), button:not([disabled]), [tabindex="0"]',
  );
}

/**
 * Anchored floating dialog for composer pickers, backed by Radix Popover for
 * viewport collision avoidance, smooth motion, and accessible focus return.
 */
export function PickerPopover({
  buttonLabel,
  buttonContent,
  buttonClassName,
  panelLabel,
  panelClassName,
  align = 'start',
  disabled = false,
  openToken,
  children,
}: PickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const lastOpenToken = useRef(openToken);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const closePanel = useCallback((): void => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (openToken === undefined || openToken === lastOpenToken.current) return;
    lastOpenToken.current = openToken;
    setOpen(true);
  }, [openToken]);

  const buttonClasses = [
    'chat-chip',
    buttonClassName ?? '',
    open ? 'chat-chip--open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="chat-picker">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            ref={triggerRef}
            type="button"
            className={buttonClasses}
            aria-label={buttonLabel}
            disabled={disabled}
          >
            {buttonContent}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            ref={panelRef}
            role="dialog"
            aria-label={panelLabel}
            side="top"
            align={align}
            sideOffset={8}
            collisionPadding={12}
            className={[
              'chat-popover',
              align === 'end' ? 'chat-popover--end' : '',
              panelClassName ?? '',
            ]
              .filter(Boolean)
              .join(' ')}
            onOpenAutoFocus={(event) => {
              const target = firstFocusable(panelRef.current);
              if (target) {
                event.preventDefault();
                target.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus();
            }}
          >
            {children(closePanel)}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
