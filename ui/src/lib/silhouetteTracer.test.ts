import { describe, expect, it } from 'vitest';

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
});
