import { describe, expect, it } from 'vitest';

import { buildStandaloneSvg } from './raster';

describe('the standalone 2D SVG', () => {
  it('clones the sheet with the export size and without the live pan/zoom transform', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 840 600');
    svg.style.transform = 'translate(10px, 20px) scale(2)';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'hlr-visible');
    path.setAttribute('d', 'M0 0L10 10');
    svg.appendChild(path);
    document.body.appendChild(svg);

    const markup = buildStandaloneSvg(svg, 840, 600);

    expect(markup).toContain('http://www.w3.org/2000/svg');
    expect(markup).toContain('width="840"');
    expect(markup).toContain('height="600"');
    expect(markup).toContain('hlr-visible');
    expect(markup).not.toContain('scale(2)');
    svg.remove();
  });
});
