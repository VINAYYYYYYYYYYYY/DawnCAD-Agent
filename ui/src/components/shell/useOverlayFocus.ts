import { useEffect } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      !element.hasAttribute('hidden') &&
      element.getAttribute('aria-hidden') !== 'true' &&
      element.offsetParent !== null,
  );
}

/**
 * Make a narrow overlay (the result panel or the sidebar) a real keyboard
 * layer: focus moves inside, Tab cycles, and the previously focused control is
 * restored when the overlay closes. The shell's Escape shortcut stays with
 * the shell; this hook never consumes keys other than Tab.
 */
export function useOverlayFocus({
  active,
  selector,
  initialSelector,
  restoreSelector,
}: {
  active: boolean;
  selector: string;
  initialSelector?: string | undefined;
  restoreSelector?: string | undefined;
}): void {
  useEffect(() => {
    if (!active) return;
    const container = document.querySelector<HTMLElement>(selector);
    if (!container) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initial =
      (initialSelector ? container.querySelector<HTMLElement>(initialSelector) : null) ??
      focusableIn(container)[0] ??
      container;
    if (!container.contains(document.activeElement)) {
      initial.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const items = focusableIn(container);
      if (items.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === container)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      } else if (!container.contains(document.activeElement)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    container.addEventListener('keydown', onKeyDown);
    return () => {
      container.removeEventListener('keydown', onKeyDown);
      if (previous && previous.isConnected) {
        previous.focus({ preventScroll: true });
        return;
      }
      if (restoreSelector) {
        document.querySelector<HTMLElement>(restoreSelector)?.focus({ preventScroll: true });
      }
    };
  }, [active, selector, initialSelector, restoreSelector]);
}

/**
 * Keep everything behind a narrow overlay out of the tab order and the
 * accessibility tree. The overlay itself is never inert.
 */
export function useOverlayInert({
  active,
  overlaySelector,
}: {
  active: boolean;
  overlaySelector: string | null;
}): void {
  useEffect(() => {
    if (!active || !overlaySelector) return;
    const elements = [
      document.querySelector<HTMLElement>('.sidebar'),
      document.querySelector<HTMLElement>('.main-column'),
      document.querySelector<HTMLElement>('.result-region'),
      document.querySelector<HTMLElement>('.statusbar'),
    ].filter((element): element is HTMLElement => element !== null);
    const overlay = document.querySelector<HTMLElement>(overlaySelector);
    for (const element of elements) {
      if (element !== overlay) element.inert = true;
    }
    return () => {
      for (const element of elements) element.inert = false;
    };
  }, [active, overlaySelector]);
}
