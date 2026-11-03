import { describe, expect, it } from 'vitest';

import {
  MAX_PHI,
  MIN_PHI,
  boundsCenter,
  boundsDiagonal,
  cameraLimits,
  cameraPosition,
  clampRadius,
  fitRadius,
  orbit,
  standardAngles,
  zoom,
} from './camera';

describe('the spherical camera', () => {
  it('has stable standard directions in the Z-up model frame', () => {
    expect(standardAngles('front').theta).toBeCloseTo(-Math.PI / 2);
    expect(standardAngles('front').phi).toBeCloseTo(Math.PI / 2);
    expect(standardAngles('top').phi).toBeCloseTo(MIN_PHI);
    expect(standardAngles('right').theta).toBeCloseTo(0);
    expect(standardAngles('iso').phi).toBeCloseTo(Math.acos(1 / Math.sqrt(3)));
  });

  it('places the camera above and to the isometric side of the target', () => {
    const state = {
      ...standardAngles('iso'),
      radius: 100,
      target: { x: 0, y: 0, z: 0 },
    };
    const position = cameraPosition(state);
    expect(position.x).toBeGreaterThan(0);
    expect(position.y).toBeLessThan(0);
    expect(position.z).toBeGreaterThan(0);
  });

  it('clamps polar angles and radii without damping', () => {
    const state = { theta: 0, phi: 1, radius: 10, target: { x: 0, y: 0, z: 0 } };
    expect(orbit(state, 0, 10).phi).toBe(MAX_PHI);
    expect(orbit(state, 0, -10).phi).toBe(MIN_PHI);
    const limits = { minRadius: 2, maxRadius: 20 };
    expect(zoom(state, 0.01, limits).radius).toBe(20);
    expect(zoom(state, 100, limits).radius).toBe(2);
    expect(clampRadius(Number.NaN, limits)).toBe(20);
  });

  it('derives the centre, diagonal and limits from the backend bounds', () => {
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [60, 45, 40] as [number, number, number] };
    expect(boundsCenter(bounds)).toEqual({ x: 30, y: 22.5, z: 20 });
    expect(boundsDiagonal(bounds)).toBeCloseTo(Math.sqrt(60 * 60 + 45 * 45 + 40 * 40));
    const limits = cameraLimits(bounds);
    expect(limits.minRadius).toBeGreaterThan(0);
    expect(limits.maxRadius).toBeGreaterThan(limits.minRadius);
  });

  it('needs more distance for a narrow aspect and scales with the sphere', () => {
    const wide = fitRadius(10, 38, 2);
    const narrow = fitRadius(10, 38, 0.5);
    expect(narrow).toBeGreaterThan(wide);
    expect(fitRadius(20, 38, 1)).toBeGreaterThan(fitRadius(10, 38, 1));
  });
});
