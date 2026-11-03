/**
 * Point-to-point measurement on the displayed mesh.
 *
 * The number is the straight-line distance between two picked vertices of the
 * backend's display triangulation, in model millimetres. It is never called a
 * checked or tolerance-bounded dimension.
 */

import { EM_DASH, formatNumber } from '../lib/format';

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** A drag beyond this many CSS pixels is an orbit, not a pick (SPEC §5.5.1). */
export const PICK_DRAG_THRESHOLD_PX = 4;

export function distanceBetween(a: Point3, b: Point3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function midpoint(a: Point3, b: Point3): Point3 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}

/** `20.10 mm`, always 2 decimals like every other dimension. */
export function formatMeasurement(distance: number): string {
  if (!Number.isFinite(distance)) return EM_DASH;
  return `${formatNumber(distance)} mm`;
}

/** Whether a pointer gesture stayed inside the pick threshold. */
export function isPickGesture(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) <= PICK_DRAG_THRESHOLD_PX;
}
