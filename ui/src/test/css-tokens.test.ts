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

  it('does not use display: revert in layout.css', () => {
    const css = stripComments(readFileSync(join(srcRoot, 'styles/layout.css'), 'utf8'));
    expect(css).not.toMatch(/display\s*:\s*revert\b/);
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

/** Dawn architectural studio palette (First Light & Last Light). */
const CORE_LIGHT: Record<string, string> = {
  '--sheet': '#fbfaf7',
  '--margin': '#f2f0e9',
  '--panel': '#ece9e0',
  '--card': '#ffffff',
  '--ink': '#12171b',
  '--construction': '#4e5a61',
  '--hairline': '#dbd6ca',
  '--grid-major': '#e1dcd0',
  '--grid-minor': '#ede9df',
  '--redline': '#c9402a',
  '--redline-ink': '#b23622',
  '--prussian': '#1f667a',
  '--sunrise': '#c84718',
  '--sunrise-strong': '#ab3910',
  '--amber': '#9c5905',
  '--stamp': '#1d734c',
  '--boxwood': '#ece8de',
  '--boxwood-border': '#d6d0c3',
  '--error': '#c42828',
  '--backdrop': 'rgba(18,23,27,0.36)',
  '--focus-ring': 'var(--sunrise)',
  '--drafting-pencil-face': '#f2ede3',
  '--drafting-pencil-shade': '#e4ddd0',
  '--drafting-clay-face': '#e5844c',
  '--drafting-clay-shade': '#c46235',
  '--drafting-hatch': '#12171b',
};

const CORE_DARK: Record<string, string> = {
  '--sheet': '#111317',
  '--margin': '#16191f',
  '--panel': '#090a0d',
  '--card': '#1b1f27',
  '--ink': '#f3f4f6',
  '--construction': '#9aa3b2',
  '--hairline': '#232832',
  '--grid-major': '#232833',
  '--grid-minor': '#191d25',
  '--redline': '#ea5b43',
  '--redline-ink': '#f47b32',
  '--prussian': '#65b4cf',
  '--sunrise': '#f07c3e',
  '--sunrise-strong': '#ff9458',
  '--amber': '#eab348',
  '--stamp': '#2dd49a',
  '--boxwood': '#1c212a',
  '--boxwood-border': '#2e3542',
  '--error': '#f87171',
  '--backdrop': 'rgba(0,0,0,0.72)',
  '--focus-ring': '#f07c3e',
  '--drafting-pencil-face': '#232832',
  '--drafting-pencil-shade': '#2e3542',
  '--drafting-clay-face': '#c46134',
  '--drafting-clay-shade': '#964420',
  '--drafting-hatch': '#f3f4f6',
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
