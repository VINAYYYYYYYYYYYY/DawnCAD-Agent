import { describe, expect, it } from 'vitest';

import {
  PICK_DRAG_THRESHOLD_PX,
  distanceBetween,
  formatMeasurement,
  isPickGesture,
  midpoint,
} from './measure';

describe('point-to-point measurement', () => {
  it('measures the straight-line distance in model units', () => {
    expect(distanceBetween({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBeCloseTo(5);
    expect(distanceBetween({ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 2 })).toBeCloseTo(3);
  });

  it('reports the midpoint and a 2-decimal millimetre label', () => {
    expect(midpoint({ x: 0, y: 0, z: 0 }, { x: 10, y: 20, z: 30 })).toEqual({
      x: 5,
      y: 10,
      z: 15,
    });
    expect(formatMeasurement(20.1)).toBe('20.10 mm');
    expect(formatMeasurement(Number.NaN)).toBe('—');
  });

  it('treats a gesture at the threshold as a pick and beyond it as an orbit', () => {
    expect(isPickGesture(PICK_DRAG_THRESHOLD_PX, 0)).toBe(true);
    expect(isPickGesture(PICK_DRAG_THRESHOLD_PX + 0.01, 0)).toBe(false);
    expect(isPickGesture(3, 3)).toBe(false);
  });
});
