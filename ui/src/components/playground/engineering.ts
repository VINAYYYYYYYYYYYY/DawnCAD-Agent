import type { DesignResult } from '../../api/types';

export interface StackTerm {
  name: string;
  nominal: string;
  minus: string;
  plus: string;
  direction: 1 | -1;
}

export interface StackResult {
  nominal: number;
  minimum: number;
  maximum: number;
}

/** One-dimensional, worst-case sum. Tolerances are magnitudes in millimetres. */
export function calculateStack(terms: readonly StackTerm[]): StackResult | null {
  if (terms.length === 0) return null;
  let nominal = 0;
  let minimum = 0;
  let maximum = 0;
  for (const term of terms) {
    if (![term.nominal, term.minus, term.plus].every((text) => text.trim() !== '')) return null;
    const n = Number(term.nominal);
    const minus = Number(term.minus);
    const plus = Number(term.plus);
    if (![n, minus, plus].every(Number.isFinite) || minus < 0 || plus < 0) return null;
    nominal += term.direction * n;
    minimum += term.direction === 1 ? n - minus : -(n + plus);
    maximum += term.direction === 1 ? n + plus : -(n - minus);
  }
  if (![nominal, minimum, maximum].every(Number.isFinite)) return null;
  return { nominal, minimum, maximum };
}

export interface ComparisonRow {
  label: string;
  unit: string;
  before: number | null;
  after: number | null;
}

/** Only compare measurements that both design records actually report. */
export function compareDesigns(before: DesignResult, after: DesignResult): ComparisonRow[] {
  const rows: ComparisonRow[] = ['X', 'Y', 'Z'].map((axis, index) => ({
    label: `Size ${axis}`, unit: 'mm',
    before: before.measured.size_mm?.[index] ?? null,
    after: after.measured.size_mm?.[index] ?? null,
  }));
  rows.push(
    { label: 'Volume', unit: 'mm³', before: before.measured.volume_mm3, after: after.measured.volume_mm3 },
    { label: 'Surface area', unit: 'mm²', before: before.measured.surface_area_mm2, after: after.measured.surface_area_mm2 },
    { label: 'Solids', unit: '', before: before.measured.solid_count, after: after.measured.solid_count },
  );
  return rows;
}
