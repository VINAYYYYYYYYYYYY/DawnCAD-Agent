import { expect, it } from 'vitest';

import { partAtTriangle, partRanges, selectedPartIndex } from './View3D';

const parts = { names: ['base', 'post'], runs: [[0, 4], [1, 2], [-1, 1], [0, 3]] as [number, number][] };

it('maps a part to its triangle ranges and a triangle to its part', () => {
  expect(partRanges(parts, 0)).toEqual([[0, 4], [7, 3]]);
  expect(partRanges(parts, 1)).toEqual([[4, 2]]);
  expect(partRanges(undefined, 0)).toBeNull();
  expect(partAtTriangle(parts, 5)).toBe(1);
  expect(partAtTriangle(parts, 6)).toBeNull();
  expect(partAtTriangle(parts, 8)).toBe(0);
  expect(partAtTriangle(parts, 99)).toBeNull();
});

it('reads the part of a selected part or feature for this design only', () => {
  expect(selectedPartIndex({ designId: 'd', id: 'component-1' }, 'd')).toBe(1);
  expect(selectedPartIndex({ designId: 'd', id: 'component-1/step-2' }, 'd')).toBe(1);
  expect(selectedPartIndex({ designId: 'other', id: 'component-1' }, 'd')).toBeNull();
  expect(selectedPartIndex(null, 'd')).toBeNull();
});
