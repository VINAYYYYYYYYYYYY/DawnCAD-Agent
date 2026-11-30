import { describe, expect, it } from 'vitest';
import { calculateStack, compareDesigns } from './engineering';
import { makeDesign } from '../result/result-fixtures';

describe('worst-case linear stack', () => {
  it('handles reversed dimensions and asymmetric limits', () => {
    const result = calculateStack([
      { name: 'Housing', nominal: '20', minus: '0.1', plus: '0.2', direction: 1 },
      { name: 'Insert', nominal: '10', minus: '0.3', plus: '0.4', direction: -1 },
    ]);
    expect(result?.nominal).toBeCloseTo(10);
    expect(result?.minimum).toBeCloseTo(9.5);
    expect(result?.maximum).toBeCloseTo(10.5);
  });
  it('refuses incomplete and negative tolerance inputs', () => {
    expect(calculateStack([])).toBeNull();
    expect(calculateStack([{ name: '', nominal: '', minus: '0', plus: '0', direction: 1 }])).toBeNull();
    expect(calculateStack([{ name: '', nominal: '1', minus: '-1', plus: '0', direction: 1 }])).toBeNull();
    const huge = { name: '', nominal: '1e308', minus: '0', plus: '0', direction: 1 as const };
    expect(calculateStack([huge, huge])).toBeNull();
  });
});

describe('design comparison', () => {
  it('preserves missing measurements rather than inventing zero', () => {
    const design = makeDesign();
    const missing = { ...design, measured: { ...design.measured, volume_mm3: null } };
    const volume = compareDesigns(design, missing).find((row) => row.label === 'Volume');
    expect(volume?.before).toBe(design.measured.volume_mm3);
    expect(volume?.after).toBeNull();
  });
});
