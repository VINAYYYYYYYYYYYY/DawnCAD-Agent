import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { describe, expect, it } from 'vitest';

const srcRoot = join(process.cwd(), 'src');

function collectCss(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...collectCss(path));
    else if (entry.endsWith('.css')) files.push(path);
  }
  return files;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const RAW_HEX = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
const NAMED_COLOURS =
  /(?<![\w-])(?:white|black|gray|grey|red|green|blue|yellow|orange|purple|silver|maroon|navy|teal|aqua|lime|fuchsia|olive|pink|brown|gold|beige|ivory|khaki|coral)(?![\w-])/gi;

describe('stylesheet colour discipline', () => {
  const cssFiles = collectCss(srcRoot);

  it('finds the stylesheets', () => {
    expect(cssFiles.length).toBeGreaterThanOrEqual(4);
    expect(cssFiles.some((file) => basename(file) === 'tokens.css')).toBe(true);
  });

  it.each(cssFiles.filter((file) => basename(file) !== 'tokens.css'))(
    '%s contains no raw colour',
    (file) => {
      const css = stripComments(readFileSync(file, 'utf8'));
      const relative = file.slice(srcRoot.length + 1);
      const hex = css.match(RAW_HEX) ?? [];
      const functions = css.match(COLOUR_FUNCTION) ?? [];
      const names = css.match(NAMED_COLOURS) ?? [];
      expect({ file: relative, hex, functions, names }).toEqual({
        file: relative,
        hex: [],
        functions: [],
        names: [],
      });
    },
  );
});

/** The exact values of SPEC §2.2 and §2.3, per theme. */
const CORE_LIGHT: Record<string, string> = {
  '--sheet': '#f6f3eb',
  '--margin': '#efece4',
  '--panel': '#efece4',
  '--card': '#faf8f2',
  '--ink': '#23211e',
  '--construction': '#645f55',
  '--hairline': '#c8c2b6',
  '--grid-major': '#dfdbd0',
  '--grid-minor': '#eae6dc',
  '--redline': '#c84b31',
  '--redline-ink': '#b8432b',
  '--prussian': '#2b5b84',
  '--stamp': '#2a6b4c',
  '--boxwood': '#e8e1ce',
  '--boxwood-border': '#bdaf95',
  '--error': '#ba1a1a',
  '--backdrop': 'rgba(35,33,30,0.38)',
  '--focus-ring': 'var(--prussian)',
  '--drafting-pencil-face': '#f1ead9',
  '--drafting-pencil-shade': '#e4dcc7',
  '--drafting-clay-face': '#c98f6b',
  '--drafting-clay-shade': '#a96b4b',
  '--drafting-hatch': '#23211e',
};

const CORE_DARK: Record<string, string> = {
  '--sheet': '#0a0a0b',
  '--margin': '#121214',
  '--panel': '#121214',
  '--card': '#161619',
  '--ink': '#f5f5f7',
  '--construction': '#8e8d94',
  '--hairline': '#26262a',
  '--grid-major': '#232326',
  '--grid-minor': '#1a1a1e',
  '--redline': '#dd5a3e',
  '--redline-ink': '#dd5a3e',
  '--prussian': '#9ecbfa',
  '--stamp': '#10b981',
  '--boxwood': '#1a1a1e',
  '--boxwood-border': '#323238',
  '--error': '#ff8f8f',
  '--backdrop': 'rgba(0,0,0,0.64)',
  '--focus-ring': '#9ecbfa',
  '--drafting-pencil-face': '#1a1a1e',
  '--drafting-pencil-shade': '#232328',
  '--drafting-clay-face': '#7d4d36',
  '--drafting-clay-shade': '#613a29',
  '--drafting-hatch': '#f5f5f7',
};

function declarations(block: string): Record<string, string> {
  const values: Record<string, string> = {};
  const pattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const match of block.matchAll(pattern)) {
    const name = match[1];
    const value = match[2];
    if (!name || !value) continue;
    values[name] = value.replace(/\s+/g, '').toLowerCase();
  }
  return values;
}

function expectTokens(declared: Record<string, string>, expected: Record<string, string>): void {
  for (const [token, value] of Object.entries(expected)) {
    expect(declared[token], `${token} in tokens.css`).toBe(value);
  }
}

describe('tokens.css', () => {
  const text = readFileSync(join(srcRoot, 'styles/tokens.css'), 'utf8');
  const lightStart = text.indexOf(":root[data-theme='light']");
  const darkStart = text.indexOf(":root[data-theme='dark']");
  const roleStart = text.indexOf('/* Role map');
  const light = declarations(text.slice(lightStart, darkStart));
  const dark = declarations(text.slice(darkStart, roleStart));

  it('defines every light core and drafting token exactly', () => {
    expectTokens(light, CORE_LIGHT);
  });

  it('defines every dark core and drafting token exactly', () => {
    expectTokens(dark, CORE_DARK);
  });

  it('defines the §2.5 role variables', () => {
    for (const role of [
      '--surface-app',
      '--surface-sidebar',
      '--surface-content',
      '--surface-card',
      '--surface-popover',
      '--surface-dialog',
      '--border-quiet',
      '--border-strong',
      '--divider',
      '--text-primary',
      '--text-secondary',
      '--text-muted',
      '--text-on-accent',
      '--accent',
      '--accent-hover',
      '--accent-pressed',
      '--selection-bg',
      '--row-selected',
      '--row-hover',
      '--success',
      '--warning',
      '--danger',
      '--info',
      '--surface-code',
      '--surface-table-head',
      '--surface-table-stripe',
      '--scrollbar-thumb',
      '--scrollbar-thumb-hover',
      '--hlr-visible',
      '--hlr-hidden',
      '--dimension-line',
      '--dimension-text',
      '--section-hatch',
    ]) {
      expect(text, `${role} is declared`).toContain(`${role}:`);
    }
  });

  it('defines the §3 scales and §8.2 motion tokens', () => {
    for (const token of [
      '--text-2xs',
      '--text-xs',
      '--text-sm',
      '--text-base',
      '--text-lg',
      '--text-xl',
      '--text-2xl',
      '--space-0',
      '--space-12',
      '--radius-xs',
      '--radius-sm',
      '--radius-md',
      '--radius-lg',
      '--radius-xl',
      '--radius-full',
      '--shadow-popover',
      '--shadow-card',
      '--shadow-modal',
      '--shadow-toast',
      '--motion-instant',
      '--motion-fast',
      '--motion-base',
      '--motion-panel',
      '--motion-slow',
      '--ease-standard',
      '--ease-enter',
      '--ease-exit',
    ]) {
      expect(text, `${token} is declared`).toContain(`${token}:`);
    }
  });
});
