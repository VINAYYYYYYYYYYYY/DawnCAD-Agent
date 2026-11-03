export interface KeyHintProps {
  /** `mod+k`, `mod+shift+e`, `mod+,`, `2` … */
  keys: string;
  platform?: 'mac' | 'other';
  className?: string;
}

const MAC_SYMBOLS: Record<string, string> = {
  mod: '⌘',
  shift: '⇧',
  alt: '⌥',
  ctrl: '⌃',
  enter: '↩',
  escape: 'Esc',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  tab: '⇥',
  space: 'Space',
};

const OTHER_NAMES: Record<string, string> = {
  mod: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  ctrl: 'Ctrl',
  enter: 'Enter',
  escape: 'Esc',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  tab: 'Tab',
  space: 'Space',
};

function detectPlatform(): 'mac' | 'other' {
  if (typeof navigator === 'undefined') return 'other';
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? 'mac' : 'other';
}

/** The display tokens of a shortcut, e.g. `['⌘','K']` or `['Ctrl','K']`. */
export function shortcutTokens(keys: string, platform: 'mac' | 'other' = detectPlatform()): string[] {
  if (keys.trim().length === 0) return [];
  return keys
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const lower = part.toLowerCase();
      const table = platform === 'mac' ? MAC_SYMBOLS : OTHER_NAMES;
      const named = table[lower];
      if (named) return named;
      return part.length === 1 ? part.toUpperCase() : part;
    });
}

/** A compact keyboard hint built from token chips. */
export function KeyHint({ keys, platform, className }: KeyHintProps) {
  const tokens = shortcutTokens(keys, platform);
  return (
    <span className={['key-hint', className ?? ''].filter(Boolean).join(' ')}>
      {tokens.map((token, index) => (
        <kbd className="key-hint__key" key={`${token}-${index}`}>
          {token}
        </kbd>
      ))}
    </span>
  );
}
