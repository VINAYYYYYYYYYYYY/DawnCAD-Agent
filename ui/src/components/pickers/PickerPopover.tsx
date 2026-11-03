import { useCallback, useEffect, useId, useRef, useState } from 'react';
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
 * A small anchored dialog for the composer chips. It is deliberately not a
 * native select: each panel needs prose, status dots and a consent control.
 * Escape closes and returns focus to the chip; an outside pointer closes it.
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
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const closePanel = useCallback((): void => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (openToken === undefined || openToken === lastOpenToken.current) return;
    lastOpenToken.current = openToken;
    setOpen(true);
  }, [openToken]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    const focusTimer = setTimeout(() => firstFocusable(panelRef.current)?.focus(), 0);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      clearTimeout(focusTimer);
    };
  }, [open]);

  const buttonClasses = [
    'chat-chip',
    buttonClassName ?? '',
    open ? 'chat-chip--open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="chat-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={buttonClasses}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={buttonLabel}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        {buttonContent}
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={panelLabel}
          className={[
            'chat-popover',
            align === 'end' ? 'chat-popover--end' : '',
            panelClassName ?? '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {children(closePanel)}
        </div>
      ) : null}
    </div>
  );
}
