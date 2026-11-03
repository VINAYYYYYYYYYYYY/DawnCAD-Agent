/**
 * The section SVG sheet.
 *
 * Section coordinates are `(u, v)` millimetres in the plane's own basis
 * (`XY` = x,y; `XZ` = x,z; `YZ` = y,z), with v up. The sheet flips v once at
 * projection time. The hatch is a pattern fill, so it is clipped to the same
 * even-odd path as the boundary.
 */

import type { SectionLoop } from '../api/types';

export const SECTION_WIDTH = 300;
export const SECTION_HEIGHT = 190;
export const SECTION_PADDING = 14;
/** 45° hatch with a 7 px perpendicular pitch. */
export const SECTION_HATCH_PITCH = 7;
export const SECTION_HATCH_TILE = SECTION_HATCH_PITCH / Math.cos(Math.PI / 4);

export interface SectionLayout {
  width: number;
  height: number;
  /** One even-odd path containing every loop. */
  path: string;
  scale: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

interface SectionBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

function loopBounds(loops: readonly SectionLoop[]): SectionBounds | null {
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const loop of loops) {
    for (const point of loop.points) {
      const [u, v] = point;
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  if (!Number.isFinite(minU) || !Number.isFinite(maxU)) return null;
  return { minU, maxU, minV, maxV };
}

function numericText(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

/**
 * Fit every loop into the 300 × 190 sheet and return one even-odd path.
 * Returns null when there is no loop with at least three points.
 */
export function buildSectionLayout(
  loops: readonly SectionLoop[],
  width = SECTION_WIDTH,
  height = SECTION_HEIGHT,
  padding = SECTION_PADDING,
): SectionLayout | null {
  if (loops.length === 0) return null;
  const bounds = loopBounds(loops);
  if (!bounds) return null;
  const spanU = Math.max(bounds.maxU - bounds.minU, 1e-6);
  const spanV = Math.max(bounds.maxV - bounds.minV, 1e-6);
  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);
  const scale = Math.min(innerWidth / spanU, innerHeight / spanV);
  const centerU = (bounds.minU + bounds.maxU) / 2;
  const centerV = (bounds.minV + bounds.maxV) / 2;
  const project = (u: number, v: number): { x: number; y: number } => ({
    x: width / 2 + (u - centerU) * scale,
    y: height / 2 - (v - centerV) * scale,
  });

  const parts: string[] = [];
  for (const loop of loops) {
    if (loop.points.length < 3) continue;
    let subpath = '';
    for (let index = 0; index < loop.points.length; index += 1) {
      const point = loop.points[index];
      if (!point) continue;
      const projected = project(point[0], point[1]);
      subpath += `${index === 0 ? 'M' : 'L'}${numericText(projected.x)} ${numericText(projected.y)}`;
    }
    if (subpath.length > 0) parts.push(`${subpath}Z`);
  }
  if (parts.length === 0) return null;
  return {
    width,
    height,
    path: parts.join(''),
    scale,
    minU: bounds.minU,
    maxU: bounds.maxU,
    minV: bounds.minV,
    maxV: bounds.maxV,
  };
}

/** `Kernel area` when the backend measured the exact face, else `Polyline area`. */
export function areaCaption(exact: boolean): string {
  return exact ? 'Kernel area' : 'Polyline area';
}
