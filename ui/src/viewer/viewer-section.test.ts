import { describe, expect, it } from 'vitest';

import { makeSection } from '../components/result/result-fixtures';
import { SECTION_HEIGHT, SECTION_WIDTH, areaCaption, buildSectionLayout } from './section';

describe('the section sheet', () => {
  it('fits every loop into the 300 × 190 sheet as one even-odd path', () => {
    const layout = buildSectionLayout(makeSection().loops);
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(layout.width).toBe(SECTION_WIDTH);
    expect(layout.height).toBe(SECTION_HEIGHT);
    expect(layout.scale).toBeGreaterThan(0);
    expect(layout.path.match(/M/g)?.length).toBe(2);
    expect(layout.path.match(/Z/g)?.length).toBe(2);
  });

  it('centres negative coordinates rather than dropping them', () => {
    const loops = makeSection().loops.map((loop) => ({
      ...loop,
      points: loop.points.map(([u, v]) => [u - 200, v - 100] as [number, number]),
    }));
    const layout = buildSectionLayout(loops);
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(layout.minU).toBeLessThan(0);
    expect(layout.minV).toBeLessThan(0);
  });

  it('returns null for no loops or loops with fewer than three points', () => {
    expect(buildSectionLayout([])).toBeNull();
    const section = makeSection();
    expect(
      buildSectionLayout([
        { ...section.loops[0]!, points: [[0, 0], [1, 1]] },
      ]),
    ).toBeNull();
  });

  it('names the area by the backend measurement mode', () => {
    expect(areaCaption(true)).toBe('Kernel area');
    expect(areaCaption(false)).toBe('Polyline area');
  });
});
