import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { makeDesign, DESIGN_ID_TWO } from '../result/result-fixtures';
import { EngineeringWorkbench } from './EngineeringWorkbench';
import { downloadText } from '../../lib/download';

vi.mock('../result/View3D', () => ({ View3D: () => <div>3D viewer</div> }));
vi.mock('../result/SectionView', () => ({ SectionView: () => <div>Section viewer</div> }));
vi.mock('../../lib/download', () => ({ downloadText: vi.fn() }));

const first = makeDesign();
const second = makeDesign({ design_id: DESIGN_ID_TWO, label: 'Second', measured: { ...first.measured, volume_mm3: 100 } });
function setup() { return render(<EngineeringWorkbench designs={[first, second]} onClose={vi.fn()} onOpenDesign={vi.fn()} />); }

describe('engineering workbench', () => {
  it('compares only reported scalar values', async () => {
    setup();
    expect(screen.getByText('FreeCAD 1.1.4')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    await userEvent.selectOptions(screen.getByLabelText('Baseline'), DESIGN_ID_TWO);
    const volume = screen.getByRole('row', { name: /Volume/ });
    expect(within(volume).getByText('100')).toBeInTheDocument();
    expect(within(volume).getByText('84120')).toBeInTheDocument();
    expect(screen.getByText(/run the solid comparison to show differences/)).toBeInTheDocument();
  });
  it('calculates a worst-case stack and exports its inputs', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Tolerance' }));
    const terms = screen.getAllByRole('group');
    for (const [index, values] of [['20', '0.1', '0.2'], ['10', '0.3', '0.4']].entries()) {
      fireEvent.change(within(terms[index]!).getByLabelText('Nominal'), { target: { value: values[0] } });
      fireEvent.change(within(terms[index]!).getByLabelText('Minus'), { target: { value: values[1] } });
      fireEvent.change(within(terms[index]!).getByLabelText('Plus'), { target: { value: values[2] } });
    }
    await userEvent.selectOptions(within(terms[1]!).getByLabelText('Direction'), '-1');
    expect(screen.getByText('9.5 mm')).toBeInTheDocument();
    expect(screen.getByText('10.5 mm')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Export review' }));
    const report = JSON.parse(vi.mocked(downloadText).mock.calls.at(-1)?.[0] ?? '{}');
    expect(report.linear_stack.result.minimum).toBeCloseTo(9.5);
    expect(report.design.id).toBe(first.design_id);
  });
  it('labels a density-based mass estimate and exports its assumption', async () => {
    setup();
    fireEvent.change(screen.getByLabelText('Estimate mass using density (g/cm³)'), { target: { value: '2.7' } });
    expect(screen.getByText(/Estimated mass: 227.124 g/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Export review' }));
    const report = JSON.parse(vi.mocked(downloadText).mock.calls.at(-1)?.[0] ?? '{}');
    expect(report.density_estimate.density_g_per_cm3).toBe(2.7);
    expect(report.density_estimate.mass_g).toBeCloseTo(227.124);
  });
  it('does not claim missing fit checks passed and clears notes when changing designs', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(screen.getByText('No fit results were reported for this design.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Manufacturing' }));
    fireEvent.change(screen.getByLabelText('Review notes'), { target: { value: 'Check fixture' } });
    await userEvent.selectOptions(screen.getByLabelText('Design'), DESIGN_ID_TWO);
    expect(screen.getByLabelText('Review notes')).toHaveValue('');
  });
});
