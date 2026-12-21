import { describe, expect, it } from 'vitest';

import type { SilhouetteContext } from '../api/types';
import { rescaleSilhouette, traceRgbaSilhouette } from './silhouetteTracer';

const FOREGROUND_ERROR = 'Could not detect a clear foreground silhouette in this image.';

type Rgba = [number, number, number, number];

function makeBuffer(
  width: number,
  height: number,
  initial: Rgba,
  paint?: (x: number, y: number) => Rgba | null,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = paint?.(x, y) ?? initial;
      const offset = (y * width + x) * 4;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      data[offset + 3] = color[3];
    }
  }
  return data;
}

function polygonArea(points: [number, number][]): number {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [x0, y0] = points[index]!;
    const [x1, y1] = points[(index + 1) % points.length]!;
    twice += x0 * y1 - x1 * y0;
  }
  return twice / 2;
}

function bounds(points: [number, number][]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

function expectNoAdjacentDuplicates(points: [number, number][]): void {
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    expect(Math.hypot(current[0] - next[0], current[1] - next[1])).toBeGreaterThanOrEqual(
      0.05,
    );
  }
}

describe('traceRgbaSilhouette', () => {
  it('traces a solid rectangle on a white background with the right aspect ratio and area', () => {
    // Foreground rectangle: x 20..80 (60 px wide), y 10..60 (50 px tall).
    const width = 100;
    const height = 80;
    const buffer = makeBuffer(
      width,
      height,
      [255, 255, 255, 255],
      (x, y) =>
        x >= 20 && x < 80 && y >= 10 && y < 60 ? [0, 0, 0, 255] : null,
    );

    const traced = traceRgbaSilhouette(buffer, width, height);

    expect(traced.width_mm).toBe(100);
    expect(traced.height_mm).toBeCloseTo(100 * (50 / 60), 1);
    expect(traced.points.length).toBeGreaterThanOrEqual(3);
    expect(traced.points.length).toBeLessThanOrEqual(64);
    expectNoAdjacentDuplicates(traced.points);

    const box = bounds(traced.points);
    expect(box.maxX - box.minX).toBeCloseTo(100, 1);
    expect(box.maxY - box.minY).toBeCloseTo(traced.height_mm, 1);
    expect(box.minX).toBeCloseTo(0, 1);
    expect(box.minY).toBeCloseTo(0, 1);

    const area = Math.abs(polygonArea(traced.points));
    expect(area).toBeGreaterThan(0);
    expect(area).toBeCloseTo(traced.width_mm * traced.height_mm, 1);
    expect(polygonArea(traced.points)).toBeGreaterThan(0);
  });

  it('traces a non-convex L-shaped profile on a transparent alpha background', () => {
    const width = 100;
    const height = 100;
    // Union of a 30×80 upright arm and an 80×30 foot: 3900 px², 80×80 bbox.
    const inL = (x: number, y: number): boolean =>
      (x >= 10 && x < 40 && y >= 10 && y < 90) ||
      (x >= 10 && x < 90 && y >= 60 && y < 90);
    const buffer = makeBuffer(width, height, [0, 0, 0, 0], (x, y) =>
      inL(x, y) ? [20, 40, 200, 255] : null,
    );

    const traced = traceRgbaSilhouette(buffer, width, height);

    expect(traced.width_mm).toBe(100);
    expect(traced.height_mm).toBeCloseTo(100, 1);
    expect(traced.points.length).toBeGreaterThanOrEqual(6);
    expect(traced.points.length).toBeLessThanOrEqual(64);
    expectNoAdjacentDuplicates(traced.points);

    const expectedAreaMm2 = 3900 * (100 / 80) * (100 / 80);
    const area = Math.abs(polygonArea(traced.points));
    expect(Math.abs(area - expectedAreaMm2) / expectedAreaMm2).toBeLessThan(0.1);

    // The outline must remain non-convex: the L's inner corner is a reflex
    // vertex even after collinear midpoints are added (the contour has 8+).
    let hasReflex = false;
    for (let index = 0; index < traced.points.length; index += 1) {
      const previous = traced.points[(index - 1 + traced.points.length) % traced.points.length]!;
      const current = traced.points[index]!;
      const next = traced.points[(index + 1) % traced.points.length]!;
      const cross =
        (current[0] - previous[0]) * (next[1] - current[1]) -
        (current[1] - previous[1]) * (next[0] - current[0]);
      // Collinear midpoints have cross 0; the concave inner corner flips sign.
      if (Math.abs(cross) > 1e-6 && cross < 0) hasReflex = true;
    }
    expect(hasReflex).toBe(true);
  });

  it('ignores distant tiny noise speckles and respects maxVertices', () => {
    const width = 100;
    const height = 100;
    const buffer = makeBuffer(width, height, [255, 255, 255, 255], (x, y) => {
      const inRect = x >= 30 && x < 70 && y >= 30 && y < 70;
      const inSpeckle = x >= 2 && x < 4 && y >= 2 && y < 4;
      return inRect || inSpeckle ? [0, 0, 0, 255] : null;
    });

    const traced = traceRgbaSilhouette(buffer, width, height, { maxVertices: 12 });
    expect(traced.points.length).toBeGreaterThanOrEqual(3);
    expect(traced.points.length).toBeLessThanOrEqual(12);
    expect(traced.height_mm).toBeCloseTo(100, 1);
    // The large square wins over the 2×2 speckle: square area = 100 × 100 mm².
    expect(Math.abs(polygonArea(traced.points))).toBeCloseTo(10_000, 1);
  });

  it('rejects a blank uniform image with a clear error', () => {
    const blank = makeBuffer(64, 64, [255, 255, 255, 255]);
    expect(() => traceRgbaSilhouette(blank, 64, 64)).toThrow(FOREGROUND_ERROR);

    const transparent = makeBuffer(64, 64, [0, 0, 0, 0]);
    expect(() => traceRgbaSilhouette(transparent, 64, 64)).toThrow(FOREGROUND_ERROR);
  });

  it('scales every coordinate proportionally when rescaled and switches plane', () => {
    const buffer = makeBuffer(
      100,
      80,
      [255, 255, 255, 255],
      (x, y) => (x >= 20 && x < 80 && y >= 10 && y < 60 ? [0, 0, 0, 255] : null),
    );
    const traced = traceRgbaSilhouette(buffer, 100, 80, { targetWidthMm: 100 });
    const original = {
      filename: 'bracket.png',
      plane: 'XZ' as const,
      width_mm: traced.width_mm,
      height_mm: traced.height_mm,
      points: traced.points,
    };

    const rescaled = rescaleSilhouette(original, 250, 'XY');

    expect(rescaled.filename).toBe('bracket.png');
    expect(rescaled.plane).toBe('XY');
    expect(rescaled.width_mm).toBe(250);
    expect(rescaled.height_mm).toBeCloseTo(original.height_mm * 2.5, 1);
    expect(rescaled.points).toHaveLength(original.points.length);
    for (let index = 0; index < original.points.length; index += 1) {
      expect(rescaled.points[index]![0]).toBeCloseTo(original.points[index]![0] * 2.5, 1);
      expect(rescaled.points[index]![1]).toBeCloseTo(original.points[index]![1] * 2.5, 1);
    }

    const samePlane = rescaleSilhouette(original, 120);
    expect(samePlane.plane).toBe('XZ');
    expect(samePlane.width_mm).toBe(120);
  });

  it('preserves distinct vertices across repeated downscale/upscale edits and clamps to 0.1..=5000 mm', () => {
    // Non-convex L-shape with fine stepped detail.
    const width = 100;
    const height = 200;
    const buffer = makeBuffer(
      width,
      height,
      [255, 255, 255, 255],
      (x, y) =>
        (x >= 10 && x < 50 && y >= 10 && y < 190) ||
        (x >= 10 && x < 90 && y >= 150 && y < 190)
          ? [0, 0, 0, 255]
          : null,
    );
    const traced = traceRgbaSilhouette(buffer, width, height, { targetWidthMm: 100 });
    let current: SilhouetteContext = {
      filename: 'tall-l.png',
      plane: 'XZ',
      width_mm: traced.width_mm,
      height_mm: traced.height_mm,
      points: traced.points,
    };
    const originalCount = current.points.length;

    // Simulate user backspacing "100" -> "10" -> "1" -> typing "250".
    current = rescaleSilhouette(current, 10);
    current = rescaleSilhouette(current, 1);
    current = rescaleSilhouette(current, 250);
    expect(current.width_mm).toBe(250);
    expect(current.points.length).toBe(originalCount);
    expectNoAdjacentDuplicates(current.points);

    // Portrait silhouette (aspect ~2.25): requesting 3000 mm width must clamp so height <= 5000 mm.
    const clampedLarge = rescaleSilhouette(current, 3000);
    expect(clampedLarge.width_mm).toBeLessThanOrEqual(5000);
    expect(clampedLarge.height_mm).toBeLessThanOrEqual(5000);
    for (const [x, y] of clampedLarge.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(5000);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(5000);
    }

    // Requesting a tiny width clamps so both axes remain >= 0.1 mm.
    const clampedTiny = rescaleSilhouette(current, 0.01);
    expect(clampedTiny.width_mm).toBeGreaterThanOrEqual(0.1);
    expect(clampedTiny.height_mm).toBeGreaterThanOrEqual(0.1);
  });

  it('produces a simple non-self-touching polygon at diagonal checkerboard corners', () => {
    // Single 4-connected component where two blocks pinch diagonally at (20, 20)
    // and connect via a lower-left bridge, creating an interior hole touching
    // the exterior at the degree-4 vertex (20, 20).
    const width = 40;
    const height = 40;
    const buffer = makeBuffer(
      width,
      height,
      [255, 255, 255, 255],
      (x, y) => {
        const blockA = x >= 5 && x < 20 && y >= 5 && y < 20;
        const blockB = x >= 20 && x < 35 && y >= 20 && y < 35;
        const leftLeg = x >= 5 && x < 9 && y >= 20 && y < 35;
        const bottomLeg = x >= 5 && x < 20 && y >= 31 && y < 35;
        return blockA || blockB || leftLeg || bottomLeg ? [0, 0, 0, 255] : null;
      },
    );
    const traced = traceRgbaSilhouette(buffer, width, height);
    const seen = new Set(traced.points.map(([x, y]) => `${x},${y}`));
    expect(seen.size).toBe(traced.points.length);
    // Clean L-outer silhouette (6 corners), never entering the interior hole!
    expect(traced.points.length).toBe(6);
  });
});
