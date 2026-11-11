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

/** The exact Dawn values (docs/brand.md §3): First Light and Last Light. */
const CORE_LIGHT: Record<string, string> = {
  '--sheet': '#faf7f1',
  '--margin': '#f3efe6',
  '--panel': '#f3efe6',
  '--card': '#ffffff',
  '--ink': '#1c2a2e',
  '--construction': '#5c6b70',
  '--hairline': '#e3ddd1',
  '--grid-major': '#e8e2d6',
  '--grid-minor': '#f0ebe1',
  '--redline': '#c9402a',
  '--redline-ink': '#b23a26',
  '--prussian': '#276c81',
  '--sunrise': '#c2461b',
  '--sunrise-strong': '#a83a14',
  '--amber': '#946000',
  '--stamp': '#2a6b4c',
  '--boxwood': '#f1ece2',
  '--boxwood-border': '#dcd4c4',
  '--error': '#ba1a1a',
  '--backdrop': 'rgba(28,42,46,0.32)',
  '--focus-ring': 'var(--sunrise)',
  '--drafting-pencil-face': '#f3eee4',
  '--drafting-pencil-shade': '#e6dfd1',
  '--drafting-clay-face': '#e98a52',
  '--drafting-clay-shade': '#c9663a',
  '--drafting-hatch': '#1c2a2e',
};

const CORE_DARK: Record<string, string> = {
  '--sheet': '#000000',
  '--margin': '#05090a',
  '--panel': '#070b0c',
  '--card': '#0a0f10',
  '--ink': '#f5f1e8',
  '--construction': '#8d9a9e',
  '--hairline': '#1a2326',
  '--grid-major': '#141c1e',
  '--grid-minor': '#0d1314',
  '--redline': '#e2553d',
  '--redline-ink': '#f47b32',
  '--prussian': '#68a9bc',
  '--sunrise': '#f08a4b',
  '--sunrise-strong': '#ffa36b',
  '--amber': '#e3a43a',
  '--stamp': '#10b981',
  '--boxwood': '#0d1416',
  '--boxwood-border': '#22302f',
  '--error': '#ff8f8f',
  '--backdrop': 'rgba(0,0,0,0.7)',
  '--focus-ring': '#f08a4b',
  '--drafting-pencil-face': '#10181a',
  '--drafting-pencil-shade': '#172124',
  '--drafting-clay-face': '#b8572a',
  '--drafting-clay-shade': '#8e3f1d',
  '--drafting-hatch': '#f5f1e8',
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
