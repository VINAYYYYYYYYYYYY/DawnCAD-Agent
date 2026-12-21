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

/** Dawn monochrome carbon wireframe + Signal Orange palette (First Light & Last Light). */
const CORE_LIGHT: Record<string, string> = {
  '--sheet': '#f8f8f7',
  '--margin': '#f8f8f7',
  '--panel': '#f2f2f0',
  '--card': '#ffffff',
  '--ink': '#111317',
  '--construction': '#52565e',
  '--hairline': '#c9cdd4',
  '--grid-major': '#d5d8de',
  '--grid-minor': '#e8eaee',
  '--redline': '#d9480f',
  '--redline-ink': '#c23e0a',
  '--prussian': '#2b6980',
  '--sunrise': '#e8560c',
  '--sunrise-strong': '#cc4706',
  '--amber': '#b46206',
  '--stamp': '#15734b',
  '--boxwood': '#f0f1f3',
  '--boxwood-border': '#c9cdd4',
  '--error': '#c82828',
  '--backdrop': 'rgba(17,19,23,0.42)',
  '--focus-ring': 'var(--sunrise)',
  '--drafting-pencil-face': '#eceef0',
  '--drafting-pencil-shade': '#dcdfe4',
  '--drafting-clay-face': '#ea6820',
  '--drafting-clay-shade': '#c44c0c',
  '--drafting-hatch': '#111317',
};

const CORE_DARK: Record<string, string> = {
  '--sheet': '#111317',
  '--margin': '#111317',
  '--panel': '#0e1013',
  '--card': '#16181d',
  '--ink': '#f3f4f6',
  '--construction': '#a6aab2',
  '--hairline': '#343840',
  '--grid-major': '#262a30',
  '--grid-minor': '#191c21',
  '--redline': '#ff6b1a',
  '--redline-ink': '#ff843d',
  '--prussian': '#7bb8cf',
  '--sunrise': '#ff6b1a',
  '--sunrise-strong': '#ff843d',
  '--amber': '#f59e0b',
  '--stamp': '#2dd49a',
  '--boxwood': '#17191f',
  '--boxwood-border': '#383d46',
  '--error': '#f87171',
  '--backdrop': 'rgba(0,0,0,0.78)',
  '--focus-ring': '#ff6b1a',
  '--drafting-pencil-face': '#22252b',
  '--drafting-pencil-shade': '#2e323a',
  '--drafting-clay-face': '#e86a24',
  '--drafting-clay-shade': '#b04810',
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
