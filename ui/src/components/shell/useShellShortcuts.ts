import { useEffect } from 'react';

export interface ShellShortcutOptions {
  onPalette(): void;
  onNewChat(): void;
  onToggleSidebar(): void;
  onTogglePanel(): void;
  onSettings(): void;
  onSearch(): void;
  onComposer(): void;
  onShortcutHelp(): void;
  onEscape(): void;
  onExport(): void;
  onStop(): void;
  onUndo?(): void;
  onRedo?(): void;
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function dialogOpen(): boolean {
  return (
    document.querySelector('[role="dialog"]') !== null ||
    document.querySelector('[role="alertdialog"]') !== null
  );
}

/** A focused control's tooltip must not swallow the overlay-close Escape. */
function tooltipOpen(): boolean {
  return document.querySelector('[role="tooltip"][data-state="open"]') !== null;
}

/**
 * The shell's shortcuts (SPEC §9). Shortcuts are ignored while typing, except
 * Mod+K, Mod+N and Mod+, which are marked always.
 */
export function useShellShortcuts(options: ShellShortcutOptions): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key;
      const typing = isTyping(event.target);

      if (mod && !event.shiftKey && key.toLowerCase() === 'k') {
        event.preventDefault();
        options.onPalette();
        return;
      }
      if (mod && !event.shiftKey && key.toLowerCase() === 'n') {
        event.preventDefault();
        options.onNewChat();
        return;
      }
      if (mod && key === ',') {
        event.preventDefault();
        options.onSettings();
        return;
      }
      if (key === 'Escape') {
        if (event.defaultPrevented && !tooltipOpen()) return;
        if (dialogOpen()) return;
        options.onEscape();
        return;
      }
      // The agent remains reachable from a focused field without hijacking
      // ordinary text editing shortcuts.
      if (mod && event.shiftKey && !event.altKey && key.toLowerCase() === 'a') {
        if (dialogOpen()) return;
        event.preventDefault();
        options.onComposer();
        return;
      }
      if (typing || dialogOpen()) return;

      if (mod && !event.altKey && key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) options.onRedo?.();
        else options.onUndo?.();
        return;
      }

      if (mod && event.shiftKey && key.toLowerCase() === 'e') {
        event.preventDefault();
        options.onExport();
        return;
      }
      if (mod && event.shiftKey && key.toLowerCase() === 'f') {
        event.preventDefault();
        options.onSearch();
        return;
      }
      if (mod && key.toLowerCase() === '.') {
        event.preventDefault();
        options.onStop();
        return;
      }
      if (mod && !event.shiftKey && key.toLowerCase() === 'b') {
        event.preventDefault();
        options.onToggleSidebar();
        return;
      }
      if (mod && !event.shiftKey && key.toLowerCase() === 'j') {
        event.preventDefault();
        options.onTogglePanel();
        return;
      }
      if (mod && !event.shiftKey && key.toLowerCase() === 'f') {
        event.preventDefault();
        options.onSearch();
        return;
      }
      if (mod && !event.shiftKey && key.toLowerCase() === 'l') {
        event.preventDefault();
        options.onComposer();
        return;
      }
      if (!mod && key === '?') {
        event.preventDefault();
        options.onShortcutHelp();
      }
    };
    // Document (not window) so a focused control's React handler still runs
    // first (the 3D canvas may consume an Escape that cancels a measurement)
    // while a Radix tooltip cannot swallow the overlay-close Escape.
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [options]);
}
