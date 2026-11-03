/**
 * Client-side rasterisation of the 2D sheet for **Save PNG**.
 *
 * The browser has no backend drawing-image route, so the same SVG the user
 * sees is serialised with the resolved stylesheet tokens, drawn into an
 * offscreen canvas and saved through the transient-anchor download helper.
 */

import { downloadBytes } from '../lib/download';

const SVG_NS = 'http://www.w3.org/2000/svg';

const STYLE_CLASSES = `
.hlr-visible{fill:none;stroke:var(--hlr-visible);stroke-width:1.2;stroke-linejoin:round;stroke-linecap:round}
.hlr-hidden{fill:none;stroke:var(--hlr-hidden);stroke-width:0.9;stroke-dasharray:5 3;opacity:0.8}
.hlr-frame{fill:none;stroke:var(--border-quiet);stroke-width:0.5;stroke-dasharray:2 4;opacity:0.7}
.hlr-section{fill:none;stroke:var(--dimension-line);stroke-width:1.1;stroke-dasharray:7 4;opacity:0.95}
.hlr-dimension{fill:none;stroke:var(--dimension-line);stroke-width:0.9}
.hlr-dimension-label{fill:var(--dimension-text);font-family:var(--font-mono);font-size:9px}
.hlr-caption{fill:var(--text-primary);font-family:var(--font-ui);font-size:11px;font-weight:500}
.hlr-caption-muted{fill:var(--text-secondary);font-family:var(--font-mono);font-size:9px}
.hlr-note{fill:var(--text-secondary);font-family:var(--font-ui);font-size:10px}
`;

const TOKENS = [
  '--sheet',
  '--ink',
  '--construction',
  '--hairline',
  '--border-quiet',
  '--redline',
  '--redline-ink',
  '--dimension-line',
  '--dimension-text',
  '--drafting-hatch',
  '--hlr-visible',
  '--hlr-hidden',
  '--text-primary',
  '--text-secondary',
  '--font-ui',
  '--font-mono',
];

function resolvedTokens(svg: SVGSVGElement): string {
  if (typeof getComputedStyle !== 'function') return '';
  const computed = getComputedStyle(svg);
  return TOKENS.map((name) => `${name}:${computed.getPropertyValue(name).trim()};`).join('');
}

/** Serialise the live sheet into a standalone SVG document. */
export function buildStandaloneSvg(
  svg: SVGSVGElement,
  width: number,
  height: number,
): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.style.transform = '';
  clone.style.transformOrigin = '';

  if (typeof document !== 'undefined') {
    const style = document.createElementNS(SVG_NS, 'style');
    style.textContent = `${resolvedTokens(svg)}\n${STYLE_CLASSES}`;
    clone.insertBefore(style, clone.firstChild);
    const computed = typeof getComputedStyle === 'function' ? getComputedStyle(svg) : null;
    const background = computed?.getPropertyValue('--sheet').trim() ?? '';
    if (background.length > 0) {
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '0');
      rect.setAttribute('y', '0');
      rect.setAttribute('width', String(width));
      rect.setAttribute('height', String(height));
      rect.setAttribute('fill', background);
      clone.insertBefore(rect, clone.firstChild);
    }
  }

  return new XMLSerializer().serializeToString(clone);
}

/** Draw the sheet at 2× and save it as a PNG. */
export async function saveSvgAsPng(
  svg: SVGSVGElement,
  filename: string,
  width: number,
  height: number,
): Promise<void> {
  const markup = buildStandaloneSvg(svg, width, height);
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('the drawing could not be rasterised'));
      image.src = url;
    });
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('the browser did not provide a 2D canvas');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => {
        if (value) resolve(value);
        else reject(new Error('the PNG encoder returned no bytes'));
      }, 'image/png');
    });
    downloadBytes(new Uint8Array(await png.arrayBuffer()), filename, 'image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}
